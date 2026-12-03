import { Player, Vector3 } from "@minecraft/server";
import {
  MAGNET_SETTLE_LOCK_DISTANCE,
  MAGNET_SETTLE_LOCK_TICKS,
  MAGNET_SETTLE_MAX_TICKS,
} from "./config";
import { calculateMagnetFixedStickLocation } from "./math";

/**
 * マグネットの吸着で、くっついてから固定されるまで（目標の近くに来てから止まるまでのブレ）の計測。
 * どの方式（hold・center・legacy）でも、くっついた tick から同じ基準で測る。
 *
 * 基準の点は今までの固定位置（面に触れる位置。くっついた tick の接触面で計算）。
 * - set：基準から MAGNET_SETTLE_LOCK_DISTANCE（10 cm）以内に初めて入った tick
 * - lock：MAGNET_SETTLE_LOCK_TICKS（10）tick 続けて 10 cm 以内にいた区間の、最初の tick（固定された tick）
 *   （ラグによる縦の揺れ ±7 cm 前後があるので、5 cm・20 tick ではほとんど固定と判定できなかった）
 * lock が決まったとき（または吸着が終わったとき）に、1 行チャットに出す。
 */

export const magnetSettleSettings = { report: false };

const TAG = "MagSettle";

/** 速度の向きの変化として数える、各軸の速さの下限 (blocks/tick) */
const FLIP_MIN_SPEED = 0.01;

interface SettleSession {
  modeLetter: string;
  label: string;
  contactDir: Vector3;
  target: Vector3;
  /** くっついた tick の目標との差（基準 − 位置） */
  e0: Vector3 | null;
  d0: number;
  v0: Vector3;
  tick: number;
  setTick: number | null;
  /** 10 cm 以内に続けている tick 数と、その始まりの tick */
  insideRun: number;
  insideStart: number;
  /** set の後、10 cm の外へ出た回数 */
  exits: number;
  wasInside: boolean;
  /** set の後の最大の距離 */
  overAfterSet: number;
  /** 軸ごとの行きすぎ（基準を最初の差と反対側へ越えた最大の量） */
  overshoot: Vector3;
  /** 軸ごとの、速度の向きが変わった回数 */
  flips: { x: number; y: number; z: number };
  lastSign: { x: number; y: number; z: number };
  path: number;
  lastPos: Vector3 | null;
  done: boolean;
}

const sessions = new Map<string, SettleSession>();

function label(contactDir: Vector3): string {
  if (contactDir.x !== 0) return contactDir.x > 0 ? "wall+x" : "wall-x";
  if (contactDir.z !== 0) return contactDir.z > 0 ? "wall+z" : "wall-z";
  return contactDir.y > 0 ? "ceiling" : "floor";
}

/** くっついた tick に呼ぶ */
export function startMagnetSettle(
  player: Player,
  modeLetter: string,
  anchor: Vector3,
  contactDir: Vector3,
): void {
  if (!magnetSettleSettings.report) {
    sessions.delete(player.id);
    return;
  }
  const v = player.getVelocity();
  sessions.set(player.id, {
    modeLetter,
    label: label(contactDir),
    contactDir,
    target: calculateMagnetFixedStickLocation(anchor, contactDir),
    e0: null,
    d0: 0,
    v0: { x: v.x, y: v.y, z: v.z },
    tick: 0,
    setTick: null,
    insideRun: 0,
    insideStart: 0,
    exits: 0,
    wasInside: false,
    overAfterSet: 0,
    overshoot: { x: 0, y: 0, z: 0 },
    flips: { x: 0, y: 0, z: 0 },
    lastSign: { x: 0, y: 0, z: 0 },
    path: 0,
    lastPos: null,
    done: false,
  });
}

/** 吸着中に毎 tick 呼ぶ（くっついた tick を含む） */
export function recordMagnetSettle(player: Player): void {
  const s = sessions.get(player.id);
  if (!s || s.done) return;
  const p = player.location;
  const v = player.getVelocity();
  const e = { x: s.target.x - p.x, y: s.target.y - p.y, z: s.target.z - p.z };
  const dist = Math.hypot(e.x, e.y, e.z);
  if (!s.e0) {
    s.e0 = e;
    s.d0 = dist;
  }
  const e0 = s.e0;
  for (const axis of ["x", "y", "z"] as const) {
    // 最初の差と反対の符号になった分が行きすぎ（最初から 1 cm 未満の軸は、離れた量）
    const over =
      Math.abs(e0[axis]) < 0.01 ? Math.abs(e[axis]) : -Math.sign(e0[axis]) * e[axis];
    if (over > s.overshoot[axis]) s.overshoot[axis] = over;
    if (Math.abs(v[axis]) > FLIP_MIN_SPEED) {
      const sign = Math.sign(v[axis]);
      if (s.lastSign[axis] !== 0 && sign !== s.lastSign[axis]) s.flips[axis]++;
      s.lastSign[axis] = sign;
    }
  }
  if (s.lastPos) {
    s.path += Math.hypot(p.x - s.lastPos.x, p.y - s.lastPos.y, p.z - s.lastPos.z);
  }
  s.lastPos = { x: p.x, y: p.y, z: p.z };

  const inside = dist < MAGNET_SETTLE_LOCK_DISTANCE;
  if (inside && s.setTick === null) s.setTick = s.tick;
  if (s.setTick !== null) {
    if (!inside && s.wasInside) s.exits++;
    if (dist > s.overAfterSet) s.overAfterSet = dist;
  }
  if (inside) {
    if (s.insideRun === 0) s.insideStart = s.tick;
    s.insideRun++;
  } else {
    s.insideRun = 0;
  }
  s.wasInside = inside;
  s.tick++;

  if (s.insideRun >= MAGNET_SETTLE_LOCK_TICKS) {
    report(player, s, `lock t${s.insideStart}`, "");
  } else if (s.tick >= MAGNET_SETTLE_MAX_TICKS) {
    report(player, s, "lock -", "timeout");
  }
}

/** 吸着が終わったときに呼ぶ（固定される前に終わったら、その時点までを出す） */
export function endMagnetSettle(player: Player, reason: string): void {
  const s = sessions.get(player.id);
  sessions.delete(player.id);
  if (!s || s.done || s.tick === 0) return;
  report(player, s, "lock -", reason);
}

function cm(n: number): string {
  return (n * 100).toFixed(1);
}

function report(player: Player, s: SettleSession, lock: string, reason: string): void {
  s.done = true;
  const n = s.contactDir;
  const vn = s.v0.x * n.x + s.v0.y * n.y + s.v0.z * n.z;
  const vt = Math.hypot(s.v0.x - vn * n.x, s.v0.y - vn * n.y, s.v0.z - vn * n.z);
  const parts = [
    s.label,
    `d0 ${cm(s.d0)}`,
    `vn ${vn.toFixed(2)}`,
    `vt ${vt.toFixed(2)}`,
    s.setTick === null ? "set -" : `set t${s.setTick}`,
    lock,
    `rx${s.exits}`,
    `ov ${cm(s.overAfterSet)}`,
    `os x${cm(s.overshoot.x)} y${cm(s.overshoot.y)} z${cm(s.overshoot.z)}`,
    `fl x${s.flips.x} y${s.flips.y} z${s.flips.z}`,
    `path ${cm(s.path)}`,
  ];
  if (reason) parts.push(reason);
  try {
    player.sendMessage(`§e[${TAG}] ${s.modeLetter}§f, ${parts.join(", ")}`);
  } catch {
    // プレイヤーが退出した場合などは無視する
  }
}
