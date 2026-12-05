import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import { readPlayerMedium } from "../../lib/addon-utils";
import { calculatePlayerVelocityImpulse } from "../../lib/addon-utils/physics-legacy";
import {
  calculateMagnetFixedStickLocation,
  MagnetStickStrategy,
  magnetStickProbe,
  resolveMagnetContactAxis,
} from "../hookshot/hooks/magnet";

/**
 * マグネットの今までの吸着（legacy）。center と比べるためだけに、計測の側に残している。
 * magstick の mode legacy で、マグネットの吸着を差し替える（stick-strategy.ts の setMagnetStickStrategy）。
 *
 * 3 段階：
 * - damping：速度 0 を目標にして止める。速さが DAMPING_SPEED_THRESHOLD 以下になったら、そのときの接触面で
 *   今までの固定位置（面に触れる位置）を決めて aligning へ
 * - aligning：固定位置へ（誤差 × ALIGN_GAIN、ALIGN_MAX_SPEED まで）。LOCK_RADIUS 以内か ALIGN_TIMEOUT_TICKS で locked へ
 * - locked：接触面へ LOCK_PRESS_SPEED で押し付ける。固定位置から LOCK_RADIUS より離れ、くっつく条件も外れたらやめる
 */

const DAMPING_SPEED_THRESHOLD = 0.25;
const ALIGN_GAIN = 0.8;
const ALIGN_MAX_SPEED = 0.7;
const ALIGN_TIMEOUT_TICKS = 12;
const LOCK_RADIUS = 0.2;
const LOCK_PRESS_SPEED = 0.04;

type Phase = "damping" | "aligning" | "locked";

interface LegacySession {
  anchor: Vector3;
  phase: Phase;
  alignTicks: number;
  location: Vector3 | null;
  contactDir: Vector3;
}

const sessions = new Map<string, LegacySession>();

/** 計測へ、面寄せ・押し付けの tick を流す（magstick の誤差の記録に使う） */
function emitSample(player: Player): void {
  if (!magnetStickProbe.active) return;
  const p = player.location;
  const v = player.getVelocity();
  magnetStickProbe.emit({
    kind: "sample",
    player,
    location: { x: p.x, y: p.y, z: p.z },
    velocity: { x: v.x, y: v.y, z: v.z },
    onGround: player.isOnGround,
  });
}

export const magnetLegacyStick: MagnetStickStrategy = {
  name: "legacy",
  start(player, anchor, contactDir) {
    sessions.set(player.id, {
      anchor: { x: anchor.x, y: anchor.y, z: anchor.z },
      phase: "damping",
      alignTicks: 0,
      location: null,
      contactDir: { ...contactDir },
    });
  },
  tick(player, context) {
    const s = sessions.get(player.id);
    if (!s) return null;
    if (s.phase === "damping") {
      if (Vector3Utils.magnitude(player.getVelocity()) <= DAMPING_SPEED_THRESHOLD) {
        const { dir } = resolveMagnetContactAxis(context.chestPos, s.anchor);
        s.phase = "aligning";
        s.alignTicks = 0;
        s.contactDir = dir;
        s.location = calculateMagnetFixedStickLocation(s.anchor, dir);
      }
      return null;
    }
    const dist = s.location ? Vector3Utils.distance(player.location, s.location) : 0;
    emitSample(player);
    if (s.phase === "aligning") {
      s.alignTicks++;
      if (dist <= LOCK_RADIUS || s.alignTicks >= ALIGN_TIMEOUT_TICKS) s.phase = "locked";
      return null;
    }
    // locked：固定位置から離れ、くっつく条件も外れたら通常の吸引へ戻す
    if (dist > LOCK_RADIUS && !context.canStick()) return "away";
    return null;
  },
  impulse(player) {
    const s = sessions.get(player.id);
    let target: Vector3 = { x: 0, y: 0, z: 0 };
    if (s?.phase === "aligning" && s.location) {
      const raw = Vector3Utils.scale(Vector3Utils.subtract(s.location, player.location), ALIGN_GAIN);
      const speed = Vector3Utils.magnitude(raw);
      target = speed > ALIGN_MAX_SPEED ? Vector3Utils.scale(raw, ALIGN_MAX_SPEED / speed) : raw;
    } else if (s?.phase === "locked") {
      target = Vector3Utils.scale(s.contactDir, LOCK_PRESS_SPEED);
    }
    return calculatePlayerVelocityImpulse({
      targetVelocity: target,
      velocity: player.getVelocity(),
      medium: readPlayerMedium(player),
      onGround: player.isOnGround,
    });
  },
  end(player) {
    sessions.delete(player.id);
  },
};
