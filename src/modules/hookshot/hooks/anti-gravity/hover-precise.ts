import type { Player, Vector3 } from "@minecraft/server";
// 計測なしで試せるよう、@minecraft/server を読み込まない物理の部分だけを直接使う
import { STALE_READING_MIN_SPEED as STALE_MIN_SPEED } from "../../../../lib/addon-utils/physics/correction.constants";
import { STALE_PREDICT_MAX_TICKS as PREDICT_MAX_TICKS } from "../../../../lib/addon-utils/physics/tuning.constants";
import type { PlayerMedium } from "../../../../lib/addon-utils/physics/player-physics";
import { calculateAxisModelImpulse, getPlayerAxisModels } from "../../../../lib/addon-utils/physics/player-axis-model";

/**
 * 反重力の体の重力の、計測した物理に合わせた計算（precise）。
 *
 * 今までの計算（legacy）との違い：
 * 1. 速度 → インパルスの変換を、点保持（HoldController）と同じ「無重力部分 + 制御部分」にする
 *    （lib の player-axis-model.ts。無重力部分は重力を全量打ち消し、空中の縦は 0.0816）。今までは古い
 *    calculateVelocityImpulse（I = 目標 / drag − v、いつも空中）で、水中などでは重力の打ち消しが大きく外れていた。
 *    目標の速度は体の重力・体の抗力で求めるので、制御部分は「バニラの抗力で減る分 + 体の重力 + 浮く力」になる。
 * 2. 毎 tick 続けて加えたときの損失（約 0.003）の分は、無重力部分の空中の縦にだけある（点保持と同じ）。
 *    v1.0.10048〜10049 では 0.04 より大きいどの軸にも足し、適応の補正もしていたが、壁で上っていく問題は
 *    直らなかったので外した（原因は zerog の計測で確かめる。note/docs/hold-control/design.md）。
 * 3. 浮く力を、ばね（spring・damping の加速度）ではなく、点保持と同じ速度の制御にする：
 *    床へ向かう速度の目標 v_des = clamp(positionGain · (d − h), ±maxSpeed) に、velocityGain の割合で近づける。
 *    重力の分は全部打ち消す（重力を除いた速度の変化だけを velocityGain で詰める）。浮く力は今までどおり
 *    床から離れる向きだけで、大きさは maxAccel（2g）まで。
 * 4. 古い読み取り（位置が前の tick とまったく同じ）の tick は、前の tick に目標にした速度と、その速度で
 *    動いたとした床までの距離を使う（HoldController と同じ。続けて PREDICT_MAX_TICKS まで）。
 *    同じ補正を 2 回かけて揺れるのを防ぐ。
 */

export type AntiGravityHoverMethod = "precise" | "legacy" | "system";
export type AntiGravityLagOverride = "auto" | "slow" | "effect" | "off";
export type AntiGravityHoverMode = "normal" | "slow" | "effect";
export type AntiGravitySlowVariant =
  | "base"
  | "skip"
  | "skip05"
  | "posvel"
  | "both"
  | "both05";

/** 浮く高さを保つ計算の方式（計測で比べるための切り替え。既定は precise） */
export const antiGravityHoverSettings: {
  method: AntiGravityHoverMethod;
  lagMode: AntiGravityLagOverride;
  slowVariant: AntiGravitySlowVariant;
} = {
  method: "precise",
  lagMode: "auto",
  slowVariant: "base",
};

/** 位置の誤差 1 ブロックあたり、何ブロック/tick の速度で戻すか */
const POSITION_GAIN = 0.2;
/** 目標速度との差を 1 tick で詰める割合 */
const VELOCITY_GAIN = 0.5;
/** 戻る速度の上限 (blocks/tick) */
const MAX_SPEED = 0.5;

interface PredictState {
  /** 前の tick の生の位置 */
  rawLocation: Vector3;
  /** 前の tick に使った床までの距離 */
  distance: number;
  /** 前の tick に目標にした速度 */
  target: Vector3;
  /** 前の tick の重力の向き */
  gravityDir: Vector3;
  /** 続けて予測を使った tick 数 */
  predictTicks: number;
}

const predictions = new Map<string, PredictState>();

function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function sameLocation(a: Vector3, b: Vector3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

function sameDir(a: Vector3, b: Vector3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

export interface HoverReading {
  velocity: Vector3;
  distance: number;
  /** 古い読み取りとみなし、予測を使ったか */
  predicted: boolean;
}

/**
 * この tick の速度と床までの距離を返します。古い読み取りなら、前の tick の目標の速度と、
 * それで動いたとした距離（予測）を返します。
 */
export function readHoverState(
  player: Player,
  rawLocation: Vector3,
  rawVelocity: Vector3,
  rawDistance: number,
  gravityDir: Vector3,
): HoverReading {
  const last = predictions.get(player.id);
  const speed = Math.hypot(rawVelocity.x, rawVelocity.y, rawVelocity.z);
  if (
    last &&
    sameDir(last.gravityDir, gravityDir) &&
    sameLocation(last.rawLocation, rawLocation) &&
    speed > STALE_MIN_SPEED &&
    last.predictTicks < PREDICT_MAX_TICKS
  ) {
    return {
      velocity: last.target,
      distance: last.distance - dot(last.target, gravityDir),
      predicted: true,
    };
  }
  return { velocity: rawVelocity, distance: rawDistance, predicted: false };
}

/** この tick に使った距離と目標の速度を覚えます（次の tick の予測に使う） */
export function rememberHoverTarget(
  player: Player,
  rawLocation: Vector3,
  reading: HoverReading,
  target: Vector3,
  gravityDir: Vector3,
): void {
  const last = predictions.get(player.id);
  predictions.set(player.id, {
    rawLocation: { x: rawLocation.x, y: rawLocation.y, z: rawLocation.z },
    distance: reading.distance,
    target: { x: target.x, y: target.y, z: target.z },
    gravityDir,
    predictTicks: reading.predicted ? (last?.predictTicks ?? 0) + 1 : 0,
  });
}

/** 予測をやめます（接地中・反発・他のフックショットに接続中など、precise の計算を使わない tick） */
export function resetHoverPrediction(player: Player): void {
  predictions.delete(player.id);
}

export interface PreciseNormalParams {
  /** 床の面へ向かう速度 v_N（正で近づいている） */
  normalSpeed: number;
  /** 床の面までの距離 d（なければ Infinity） */
  distance: number;
  hoverHeight: number;
  /** 体の重力の強さ s */
  strength: number;
  /** 体の重力の、床へ向かう成分（1 tick の加速度） */
  gravityN: number;
  /** 体の重力の、床の向きの抗力 */
  dragN: number;
  /** 浮く力の上限（加速度） */
  maxAccel: number;
  /** 浮かせる距離の余裕（d が h + probeExtra より遠ければ浮かせない） */
  probeExtra: number;
}

/**
 * 次の tick の、床へ向かう速度の目標を返します。
 * 浮かせない（床が遠い）ときは、体の重力で落ちるだけ：(v_N + g_N)·drag_N。
 */
export function calculatePreciseNormalTarget(p: PreciseNormalParams): number {
  const falling = (p.normalSpeed + p.gravityN) * p.dragN;
  if (p.hoverHeight <= 0 || p.strength <= 0) return falling;
  if (!(p.distance <= p.hoverHeight + p.probeExtra)) return falling;
  const free = p.dragN * p.normalSpeed;
  const desired = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, POSITION_GAIN * (p.distance - p.hoverHeight)));
  const controlled = free + VELOCITY_GAIN * (desired - free);
  // 浮く力は床から離れる向きだけ、maxAccel まで
  const clamped = Math.max(falling - p.maxAccel, Math.min(falling, controlled));
  return falling + p.strength * (clamped - falling);
}

/**
 * 目標の速度にするインパルスを、無重力部分 + 制御部分で返します（点保持と同じモデル）。
 */
export function convertPreciseTargetToImpulse(
  target: Vector3,
  velocity: Vector3,
  medium: PlayerMedium,
  onGround: boolean,
): Vector3 {
  return calculateAxisModelImpulse(getPlayerAxisModels(medium, velocity.y, onGround), velocity, target);
}
