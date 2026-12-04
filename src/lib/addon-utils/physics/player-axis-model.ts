import type { Vector3 } from "@minecraft/server";
import { getPlayerStep, PlayerMedium } from "./player-physics";

/**
 * インパルスを「無重力部分」と「制御部分」に分けて計算するための、プレイヤーの軸ごとの 1 tick のモデル。
 *
 * 各軸 v' = drag·v + offset + efficiency·I を、点保持（hold.ts）で決めた値で表します。インパルスは
 *   I = 無重力部分 + 制御部分
 *   無重力部分 = −offset / efficiency（重力を全量打ち消す。抗力はそのまま残る）
 *   制御部分   = (次の速度 − drag·v) / efficiency（抗力で減る分も含めて、狙った次の速度にする）
 * の足し算です。無重力部分だけを毎 tick 加えると、プレイヤーは重力のない空間で抗力だけを受けて動きます
 * （v' = drag·v）。点保持も反重力のホバーも、同じ無重力部分を使います（重力の打ち消しの定数を一か所にする）。
 *
 * 空中（低速落下・浮遊なし。はしごも同じ）の縦の offset には gravityBias（−0.0032）を足します。
 * 毎 tick 続けて加えると約 0.003 失われる分で、止まっているときの打ち消しが 0.0816 になります
 * （hold.ts のコメント、note/docs/hold-control/physics.md）。
 */

export interface PlayerAxisModelConfig {
  /** インパルスに抗力が何回かかるとみなすか（0 か 1 か 2。縦と水中の水平。計測では 0） */
  impulseDragPasses: 0 | 1 | 2;
  /** 空中（低速落下なし）の縦の offset に足す量。止まっているときの重力の打ち消しを 0.0816 にする */
  holdGravityBias: number;
  /** 空中の水平方向の抗力 */
  horizontalDrag: number;
  /** 地面の水平方向の抗力（摩擦 0.6 × 0.91） */
  groundHorizontalDrag: number;
  /** 水平方向（水中以外）のインパルスの効き */
  horizontalImpulseEfficiency: number;
}

/**
 * 空中で、前の tick にも同じ水平の軸へインパルスを加えていると、インパルスがこれだけ弱くなる（向きと逆）。
 * motiontest 1-1 で +2.2・+2.3（×1000）。振り子（2-1）の実機の減り方 ×0.843 は、理想のエンジンにこの損失を入れると
 * ちょうど同じになる（入れないと ×0.893）。縦の 0.0032 は holdGravityBias（下向きの片寄り）で別に扱う。
 */
export const HORIZONTAL_CONSECUTIVE_LOSS = 0.0023;

export const DEFAULT_PLAYER_AXIS_MODEL_CONFIG: PlayerAxisModelConfig = {
  impulseDragPasses: 0,
  holdGravityBias: -0.0032,
  horizontalDrag: 0.91,
  groundHorizontalDrag: 0.546,
  horizontalImpulseEfficiency: 1,
};

/** 1 軸の 1 tick のモデル v' = drag·v + offset + efficiency·I（minVelocity は速度の下限） */
export interface PlayerAxisModel {
  drag: number;
  offset: number;
  efficiency: number;
  minVelocity?: number;
}

export interface PlayerAxisModels {
  x: PlayerAxisModel;
  y: PlayerAxisModel;
  z: PlayerAxisModel;
}

/** 普通の空中・地面か（水・はしご以外のブロック・浮遊・氷でない） */
function isPlain(medium: PlayerMedium): boolean {
  return !medium.inWater && !medium.surrounding && !(medium.levitation ?? 0) && !medium.floor;
}

/** 縦の 1 tick のモデル（抗力・重力・インパルスの効き・速度の下限） */
function verticalModel(medium: PlayerMedium, vy: number, c: PlayerAxisModelConfig): PlayerAxisModel {
  const v = getPlayerStep(medium, vy, false).vertical;
  // 毎 tick 続けて加えると約 0.003 失われる分（空中で、低速落下なし。はしごも空中と同じ）
  const biased = !medium.inWater && !medium.slowFalling && !(medium.levitation ?? 0) &&
    (!medium.surrounding || medium.surrounding === "ladder");
  return {
    drag: v.drag,
    offset: v.offset + (biased ? c.holdGravityBias : 0),
    efficiency: c.impulseDragPasses === 0 ? v.efficiency : v.drag ** c.impulseDragPasses,
    minVelocity: v.minVelocity,
  };
}

/** 水平の 1 tick のモデル（抗力とインパルスの効き。offset は 0） */
function horizontalModel(
  medium: PlayerMedium,
  onGround: boolean,
  verticalDrag: number,
  c: PlayerAxisModelConfig,
): PlayerAxisModel {
  if (medium.inWater && !medium.surrounding && !(medium.levitation ?? 0)) {
    return { drag: verticalDrag, offset: 0, efficiency: verticalDrag ** c.impulseDragPasses };
  }
  if (!isPlain(medium) && (medium.surrounding !== "ladder" || medium.floor)) {
    const h = getPlayerStep(medium, 0, onGround).horizontal;
    return { drag: h.drag, offset: 0, efficiency: h.efficiency };
  }
  return {
    drag: onGround ? c.groundHorizontalDrag : c.horizontalDrag,
    offset: 0,
    efficiency: c.horizontalImpulseEfficiency,
  };
}

/**
 * プレイヤーの軸ごとの 1 tick のモデルを返します。
 * @param vy tick の開始時の縦の速度（低速落下が効くかの判定に使う）
 */
export function getPlayerAxisModels(
  medium: PlayerMedium,
  vy: number,
  onGround = false,
  config?: Partial<PlayerAxisModelConfig>,
): PlayerAxisModels {
  const c = { ...DEFAULT_PLAYER_AXIS_MODEL_CONFIG, ...config };
  const y = verticalModel(medium, vy, c);
  const h = horizontalModel(medium, onGround, y.drag, c);
  return { x: h, y, z: { ...h } };
}

/**
 * 無重力部分：重力を全量打ち消すインパルス（−offset / efficiency）を返します。
 * これだけを毎 tick 加えると、次の速度は drag·v（抗力だけ）になります。
 */
export function calculateZeroGravityImpulse(models: PlayerAxisModels): Vector3 {
  const axis = (m: PlayerAxisModel) => (m.offset === 0 ? 0 : -m.offset / m.efficiency);
  return { x: axis(models.x), y: axis(models.y), z: axis(models.z) };
}

/**
 * 制御部分：重力のない状態で、次の速度を next にするインパルスを返します（抗力で減る分も含む）。
 * 速度が毎 tick 0 に戻り、効きが 1 より小さい状態（クモの巣など、drag 0）は、効きで割りません
 * （判定を外したときに、何十倍ものインパルスで飛ばさないため。amplifyResistance で割る）。
 */
export function calculateDragControlImpulse(
  models: PlayerAxisModels,
  velocity: Vector3,
  next: Vector3,
  amplifyResistance = false,
): Vector3 {
  const axis = (m: PlayerAxisModel, v: number, target: number) => {
    const change = target - m.drag * v;
    if (amplifyResistance || m.efficiency >= 1 || m.drag !== 0) return change / m.efficiency;
    return change;
  };
  return {
    x: axis(models.x, velocity.x, next.x),
    y: axis(models.y, velocity.y, next.y),
    z: axis(models.z, velocity.z, next.z),
  };
}

/**
 * 無重力部分 + 制御部分：次の速度を next にするインパルスを返します。
 */
export function calculateAxisModelImpulse(
  models: PlayerAxisModels,
  velocity: Vector3,
  next: Vector3,
  amplifyResistance = false,
): Vector3 {
  const g = calculateZeroGravityImpulse(models);
  const c = calculateDragControlImpulse(models, velocity, next, amplifyResistance);
  return { x: g.x + c.x, y: g.y + c.y, z: g.z + c.z };
}

/**
 * モデルで、インパルス impulse を加えた次の tick の速度を予測します。
 */
export function predictAxisModelVelocity(
  models: PlayerAxisModels,
  velocity: Vector3,
  impulse: Vector3,
): Vector3 {
  const axis = (m: PlayerAxisModel, v: number, i: number) =>
    Math.max(m.minVelocity ?? -Infinity, m.drag * v + m.offset + m.efficiency * i);
  return {
    x: axis(models.x, velocity.x, impulse.x),
    y: axis(models.y, velocity.y, impulse.y),
    z: axis(models.z, velocity.z, impulse.z),
  };
}
