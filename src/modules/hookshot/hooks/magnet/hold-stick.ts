import { Player, Vector3 } from "@minecraft/server";
import {
  DEFAULT_TEMPORARY_LEVITATION_TICKS,
  keepToward,
  MotionOutput,
  MotionSnapshot,
  proportional,
  TemporaryLevitationManager,
} from "../../../../lib/addon-utils";
import { PLAYER_CHEST_HEIGHT_OFFSET } from "../../constants";
import { calculateMagnetFixedStickLocation } from "./math";
import { copyVector, magnetStickProbe } from "./stick-probe";

/**
 * マグネットの吸着を、MotionSystem（keepToward + proportional）で行う処理。
 *
 * - center（既定）：胸の高さ（足元 + PLAYER_CHEST_HEIGHT_OFFSET）をブロックの中心に合わせる点を目標にして、
 *   最初の tick に速度 0、以降 keepToward(contactDir, proportional(controlTarget)) で保持する。
 * - levitation が有効かつ空中（!onGround）の間は、TemporaryLevitationManager で浮遊 I を付与し、
 *   毎 tick の重力打ち消しインパルスを小さく抑えてラグ耐性を高める。
 * - 計測（magstick・magsettle・MagTrace）は physics-debug にあり、stick-probe.ts の magnetStickProbe で
 *   値を受け取る。ここは計測のことを知らない。
 */

export interface MagnetStickOptions {
  /** 吸着中に浮遊 I（amplifier 0）を付与するか（既定 false。接地中は付与しない） */
  levitation?: boolean;
  /** 浮遊 I の持続時間（tick、既定 6） */
  levitationTicks?: number;
}

interface MagnetStickSession {
  /** MotionSystem に渡す目標（ブロックの中） */
  controlTarget: Vector3;
  /** 次の tick で速度を 0 に落とすか（くっついた最初の tick） */
  brakeNext: boolean;
  /** 減速しない向き（くっついた面の向き） */
  keepToward: Vector3;
  levitation: boolean;
  levitationTicks: number;
}

const sessions = new Map<string, MagnetStickSession>();
const stickLevitation = new TemporaryLevitationManager();

/**
 * center の目標：胸の高さをブロックの中心に合わせる点（ブロックの中にあり、届かない）。
 */
export function calculateMagnetCenterTarget(anchor: Vector3): Vector3 {
  return {
    x: anchor.x,
    y: anchor.y - PLAYER_CHEST_HEIGHT_OFFSET,
    z: anchor.z,
  };
}

/**
 * center の吸着を始めます（くっついた tick に呼ぶ）。今までの固定位置（面に触れる位置）を返します
 * （吸着をやめる判定に使う）。
 */
export function startMagnetStick(
  player: Player,
  anchor: Vector3,
  contactDir: Vector3,
  options: MagnetStickOptions = {},
): Vector3 {
  sessions.set(player.id, {
    controlTarget: calculateMagnetCenterTarget(anchor),
    brakeNext: true,
    keepToward: { ...contactDir },
    levitation: options.levitation ?? false,
    levitationTicks: options.levitationTicks ?? DEFAULT_TEMPORARY_LEVITATION_TICKS,
  });
  return calculateMagnetFixedStickLocation(anchor, contactDir);
}

/**
 * center の吸着中に MotionSystem の contribute から呼びます。
 * 計測用の情報を返す（magnetStickProbe.active のとき）。
 */
export function contributeMagnetStick(
  player: Player,
  snapshot: MotionSnapshot,
  out: MotionOutput,
): { location: Vector3; velocity: Vector3; onGround: boolean; predicted: boolean } | null {
  const session = sessions.get(player.id);
  if (!session) return null;

  if (session.levitation && !snapshot.onGround) {
    stickLevitation.apply(player, { durationTicks: session.levitationTicks });
  } else {
    stickLevitation.clear(player);
  }

  if (session.brakeNext) {
    session.brakeNext = false;
    out.target({
      axes: "xyz",
      approach: () => ({ x: 0, y: 0, z: 0 }),
    });
  } else {
    out.target({
      axes: "xyz",
      approach: keepToward(session.keepToward, proportional(session.controlTarget)),
    });
  }

  if (!magnetStickProbe.active) return null;
  return {
    location: copyVector(snapshot.position),
    velocity: copyVector(snapshot.velocity),
    onGround: snapshot.onGround,
    predicted: snapshot.predicted,
  };
}

/** 吸着を終えます（center の保持をやめる） */
export function endMagnetStick(player: Player): void {
  stickLevitation.clear(player);
  sessions.delete(player.id);
}
