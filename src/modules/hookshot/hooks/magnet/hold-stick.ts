import { Player, Vector3 } from "@minecraft/server";
import {
  HoldController,
  HoldPress,
  PlayerMedium,
} from "../../../../lib/addon-utils";
import { AxisStats, axisStats } from "../../../physics-debug/jitter-stats";
import {
  MAGNET_HOLD_SETTLE_DISTANCE,
  MAGNET_HOLD_SETTLE_MARGIN_TICKS,
  MAGNET_HOLD_WALL_GAP,
  MAGNET_STICK_LOCK_PRESS_SPEED,
} from "./config";
import { calculateMagnetFixedStickLocation } from "./math";

/**
 * マグネットの吸着を、点保持（HoldController）で行う処理と、吸着中の誤差の計測。
 *
 * - hold（既定）：くっついた tick に 1 回だけ速度を 0 にし（brake）、その後は HoldController で
 *   目標の点に留める。壁には押し付けない。目標は、横の壁では壁から MAGNET_HOLD_WALL_GAP 離した点、
 *   天井では今の固定位置（頭と天井の間が約 2 cm 空く）。床はブロックの上に立つだけなので、今までどおり。
 *   天井では、ceilingPress が true なら縦の軸だけ天井へ押し付ける（MAGNET_STICK_LOCK_PRESS_SPEED）。
 *   上への行きすぎが天井で止まるので、縦の揺れが小さくなる（ゲーム内で、押し付ける今までの吸着のほうが
 *   天井では揺れが小さかった）。
 * - legacy：今までの 3 段階（減速 → 面寄せ → 壁へ押し付け）。比べるために残す。
 *
 * 計測（report が true のとき）：吸着が終わったときに、目標からの誤差を 1 行チャットに出す。
 * 目標は hold では保持の目標、legacy では今までの固定位置（くっついた tick の接触面で計算）。
 */

export type MagnetStickMode = "hold" | "legacy";

export const magnetStickSettings: {
  mode: MagnetStickMode;
  report: boolean;
  /** hold のとき、天井では縦の軸を天井へ押し付ける */
  ceilingPress: boolean;
} = {
  mode: "hold",
  report: false,
  ceilingPress: true,
};

const REPORT_TAG = "MagStick";
/** 計測で記録する最大 tick 数（約 5 分） */
const MAX_SAMPLES = 6000;
/** これより短い吸着は報告しない */
const MIN_REPORT_TICKS = 20;

interface MagnetStickSession {
  mode: MagnetStickMode;
  contactLabel: string;
  target: Vector3;
  controller: HoldController | null;
  /** 押し付ける軸と速さ（hold で天井のときだけ） */
  press: HoldPress | undefined;
  /** 次の update で brake を使うか（くっついた最初の tick） */
  brakeNext: boolean;
  /** 目標 − 位置（blocks） */
  errors: Vector3[];
  ticks: number;
  staleTicks: number;
  predictedTicks: number;
  guardedTicks: number;
  lastRawPosition: Vector3 | null;
}

const sessions = new Map<string, MagnetStickSession>();

function contactLabel(contactDir: Vector3): string {
  if (contactDir.x !== 0) return contactDir.x > 0 ? "wall+x" : "wall-x";
  if (contactDir.z !== 0) return contactDir.z > 0 ? "wall+z" : "wall-z";
  return contactDir.y > 0 ? "ceiling" : "floor";
}

/** 床（下向きの接触）は保持せず、今までどおりの処理にする */
export function canUseHoldForContact(contactDir: Vector3): boolean {
  return contactDir.y >= 0;
}

/**
 * 点保持の目標：今の固定位置から、横の壁では壁と反対向きに MAGNET_HOLD_WALL_GAP ずらした点。
 */
export function calculateMagnetHoldTarget(
  anchor: Vector3,
  contactDir: Vector3,
): Vector3 {
  const base = calculateMagnetFixedStickLocation(anchor, contactDir);
  return {
    x: base.x - contactDir.x * MAGNET_HOLD_WALL_GAP,
    y: base.y,
    z: base.z - contactDir.z * MAGNET_HOLD_WALL_GAP,
  };
}

function readMedium(player: Player): PlayerMedium {
  let slowFalling = false;
  try {
    slowFalling = player.getEffect("slow_falling") !== undefined;
  } catch {
    // 効果を取得できない場合は無いものとして扱う
  }
  return { inWater: player.isInWater, slowFalling };
}

/**
 * 吸着を始めます（くっついた tick に呼ぶ）。hold のときは保持の目標を返します。
 */
export function startMagnetStick(
  player: Player,
  mode: MagnetStickMode,
  anchor: Vector3,
  contactDir: Vector3,
): Vector3 {
  const target =
    mode === "hold"
      ? calculateMagnetHoldTarget(anchor, contactDir)
      : calculateMagnetFixedStickLocation(anchor, contactDir);
  const press: HoldPress | undefined =
    mode === "hold" && contactDir.y > 0 && magnetStickSettings.ceilingPress
      ? { y: MAGNET_STICK_LOCK_PRESS_SPEED }
      : undefined;
  sessions.set(player.id, {
    mode,
    contactLabel: contactLabel(contactDir) + (press ? "+press" : ""),
    target,
    controller: mode === "hold" ? new HoldController() : null,
    press,
    brakeNext: true,
    errors: [],
    ticks: 0,
    staleTicks: 0,
    predictedTicks: 0,
    guardedTicks: 0,
    lastRawPosition: null,
  });
  return target;
}

function recordSample(session: MagnetStickSession, player: Player): void {
  const p = player.location;
  session.ticks++;
  if (
    session.lastRawPosition &&
    p.x === session.lastRawPosition.x &&
    p.y === session.lastRawPosition.y &&
    p.z === session.lastRawPosition.z
  ) {
    session.staleTicks++;
  }
  session.lastRawPosition = { x: p.x, y: p.y, z: p.z };
  if (session.errors.length < MAX_SAMPLES) {
    session.errors.push({
      x: session.target.x - p.x,
      y: session.target.y - p.y,
      z: session.target.z - p.z,
    });
  }
}

/**
 * legacy の吸着中に毎 tick 呼び、誤差を記録します（インパルスは今までどおり別に計算する）。
 */
export function recordLegacyMagnetStick(player: Player): void {
  const session = sessions.get(player.id);
  if (!session || session.mode !== "legacy") return;
  recordSample(session, player);
}

/**
 * hold の吸着中に毎 tick 呼び、加えるインパルスを返します。
 */
export function updateMagnetHold(player: Player): Vector3 {
  const session = sessions.get(player.id);
  if (!session?.controller) return { x: 0, y: 0, z: 0 };
  recordSample(session, player);
  const result = session.controller.update({
    position: player.location,
    velocity: player.getVelocity(),
    target: session.target,
    medium: readMedium(player),
    onGround: player.isOnGround,
    brake: session.brakeNext,
    press: session.press,
  });
  session.brakeNext = false;
  if (result.predicted) session.predictedTicks++;
  if (result.guarded) session.guardedTicks++;
  return result.impulse;
}

function cm(n: number): string {
  return (n * 100).toFixed(1);
}

function signedCm(n: number): string {
  const v = n * 100;
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
}

function axisPart(name: string, a: AxisStats, maxAbs: number): string {
  return `${name} m${signedCm(a.mean)} s${cm(a.std)} pp${cm(a.peakToPeak)} mx${cm(maxAbs)}`;
}

function formatReport(session: MagnetStickSession, reason: string): string {
  const errs = session.errors;
  const dist = (e: Vector3) => Math.hypot(e.x, e.y, e.z);
  const settleIndex = errs.findIndex(
    (e) => dist(e) < MAGNET_HOLD_SETTLE_DISTANCE,
  );
  const from =
    settleIndex >= 0 && settleIndex + MAGNET_HOLD_SETTLE_MARGIN_TICKS < errs.length
      ? settleIndex + MAGNET_HOLD_SETTLE_MARGIN_TICKS
      : Math.floor(errs.length / 2);
  const used = errs.slice(from);
  const maxAbs = (values: number[]) =>
    values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const ex = used.map((e) => e.x);
  const ey = used.map((e) => e.y);
  const ez = used.map((e) => e.z);
  const all = errs.reduce((m, e) => Math.max(m, dist(e)), 0);
  const head = [
    `[${REPORT_TAG}] ${session.mode === "hold" ? "P" : "L"}`,
    session.contactLabel,
    `${session.ticks}t`,
    `st${session.staleTicks}`,
  ];
  if (session.mode === "hold") {
    head.push(`pr${session.predictedTicks}`, `gd${session.guardedTicks}`);
  }
  head.push(
    settleIndex >= 0 ? `set t${settleIndex}` : "set -",
    axisPart("x", axisStats(ex), maxAbs(ex)),
    axisPart("y", axisStats(ey), maxAbs(ey)),
    axisPart("z", axisStats(ez), maxAbs(ez)),
    `all${cm(all)}`,
    reason,
  );
  return `§e${head[0]}§f, ${head.slice(1).join(", ")}`;
}

/**
 * 吸着を終えます。report が true で十分長く吸着していたら、誤差をチャットに 1 行出します。
 */
export function endMagnetStick(player: Player, reason: string): void {
  const session = sessions.get(player.id);
  if (!session) return;
  sessions.delete(player.id);
  if (!magnetStickSettings.report || session.ticks < MIN_REPORT_TICKS) return;
  try {
    player.sendMessage(formatReport(session, reason));
  } catch {
    // プレイヤーが退出した場合などは無視する
  }
}

export function hasMagnetStickSession(player: Player): boolean {
  return sessions.has(player.id);
}
