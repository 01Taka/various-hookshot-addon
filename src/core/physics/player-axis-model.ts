import type { Vector3 } from "@minecraft/server";
import { VERTICAL_CONSECUTIVE_LOSS } from "./correction.constants";
import {
  type ElytraModelParams,
  elytraOverridesForMedium,
  GLIDE_SLOW_FALLING_GRAVITY,
  JAVA_ELYTRA_PARAMS,
  predictElytraStep,
  predictElytraStepWithImpulse,
} from "./glide-physics";
import { type ConsecutiveLoss, getPlayerStep, type PlayerMedium } from "./player-physics";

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

export const DEFAULT_PLAYER_AXIS_MODEL_CONFIG: PlayerAxisModelConfig = {
  impulseDragPasses: 0,
  holdGravityBias: -VERTICAL_CONSECUTIVE_LOSS,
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
  /** 続けて加えたときのずれ（getPlayerStep のものをそのまま渡す。solver が補正し、シミュレーターが起こす） */
  consecutiveLoss?: ConsecutiveLoss;
}

export interface PlayerAxisModels {
  x: PlayerAxisModel;
  y: PlayerAxisModel;
  z: PlayerAxisModel;
}

/** 浮遊が付いているか（付けた主は問わない。PlayerMedium の levitation はエンジンが受けている効果） */
export function hasLevitation(medium: PlayerMedium): boolean {
  return (medium.levitation ?? 0) > 0;
}

/**
 * 縦に続けて加えたときの損失（前の tick の向きに逆らう 0.0032）が起きる媒質か。
 * 条件は player-physics.ts の getPlayerStep（consecutiveLossFor）にだけ書き、ここはそれを読むだけ。
 */
export function hasVerticalConsecutiveLoss(medium: PlayerMedium): boolean {
  return getPlayerStep(medium, 0, false).vertical.consecutiveLoss?.kind === "opposePrevious";
}

/** 縦の 1 tick のモデル（抗力・重力・インパルスの効き・速度の下限） */
function verticalModel(medium: PlayerMedium, vy: number, onGround: boolean, c: PlayerAxisModelConfig): PlayerAxisModel {
  // 縦の抗力・重力は接地で変わらない。続けて加えたときのずれ（水中は接地中に起きない）だけが onGround で変わる
  const v = getPlayerStep(medium, vy, onGround).vertical;
  // 毎 tick 続けて加えると約 0.003 失われる分（前の tick の向きに逆らう損失がある媒質だけ）
  const biased = v.consecutiveLoss?.kind === "opposePrevious";
  return {
    drag: v.drag,
    offset: v.offset + (biased ? c.holdGravityBias : 0),
    efficiency: c.impulseDragPasses === 0 ? v.efficiency : v.drag ** c.impulseDragPasses,
    minVelocity: v.minVelocity,
    consecutiveLoss: v.consecutiveLoss,
  };
}

/**
 * 水平の 1 tick のモデル（抗力とインパルスの効き。offset は 0）。値は getPlayerStep から取る。
 * config の horizontalDrag・groundHorizontalDrag・horizontalImpulseEfficiency は、普通の空中・地面・はしご（氷でない）だけで上書きに使い
 * （既定の値は計測値と同じ）、impulseDragPasses は水中の効きにだけ使う。
 */
function horizontalModel(
  medium: PlayerMedium,
  onGround: boolean,
  c: PlayerAxisModelConfig,
): PlayerAxisModel {
  const h = getPlayerStep(medium, 0, onGround).horizontal;
  const plain = !medium.inWater && (!medium.surrounding || medium.surrounding === "ladder") && !medium.floor;
  if (plain) {
    return {
      drag: onGround ? c.groundHorizontalDrag : c.horizontalDrag,
      offset: 0,
      efficiency: c.horizontalImpulseEfficiency,
      consecutiveLoss: h.consecutiveLoss,
    };
  }
  const waterOnly = medium.inWater && !medium.surrounding;
  return {
    drag: h.drag,
    offset: 0,
    efficiency: waterOnly ? h.drag ** c.impulseDragPasses : h.efficiency,
    consecutiveLoss: h.consecutiveLoss,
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
  if (medium.gliding && !medium.inWater && !medium.surrounding) {
    const cosP = Math.cos((medium.gliding.pitch * Math.PI) / 180);
    const effSlow = medium.slowFalling;
    const effLev = medium.levitation ?? 0;
    const baseG = effSlow ? GLIDE_SLOW_FALLING_GRAVITY : JAVA_ELYTRA_PARAMS.gravity;
    const yDrag = effLev > 0 ? JAVA_ELYTRA_PARAMS.dragY * 0.8 : JAVA_ELYTRA_PARAMS.dragY;
    const yOffset =
      JAVA_ELYTRA_PARAMS.dragY *
      (0.01 * effLev + baseG * (-1 + JAVA_ELYTRA_PARAMS.liftGravityFactor * cosP * cosP));
    return {
      x: { drag: JAVA_ELYTRA_PARAMS.dragXZ, offset: 0, efficiency: 1 },
      y: { drag: yDrag, offset: yOffset, efficiency: 1 },
      z: { drag: JAVA_ELYTRA_PARAMS.dragXZ, offset: 0, efficiency: 1 },
    };
  }
  const c = { ...DEFAULT_PLAYER_AXIS_MODEL_CONFIG, ...config };
  const y = verticalModel(medium, vy, onGround, c);
  const h = horizontalModel(medium, onGround, c);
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

/**
 * エンジンの 1 tick モデル（軸ごとのモデルと滑空モデルを共通に扱うインターフェース）。
 */
export interface PlayerEngineModel {
  /** インパルス impulse を加えた次の tick の速度 */
  predict(v: Vector3, impulse: Vector3): Vector3;
  /** インパルスなしの次の tick の速度 */
  freeStep(v: Vector3): Vector3;
  /** 次の tick の速度を next にするためのインパルスを逆算 */
  impulseFor(v: Vector3, next: Vector3): Vector3;
}

/** 軸ごとのモデルを PlayerEngineModel として包みます */
export function createAxisEngineModel(models: PlayerAxisModels): PlayerEngineModel {
  return {
    predict: (v, impulse) => predictAxisModelVelocity(models, v, impulse),
    freeStep: (v) => predictAxisModelVelocity(models, v, { x: 0, y: 0, z: 0 }),
    impulseFor: (v, next) => calculateAxisModelImpulse(models, v, next),
  };
}

/** 3×3 線形方程式 A·x = b を部分ピボット選択付きガウスの消去法で解きます */
function solveLinear3x3(a: number[][], b: number[]): Vector3 | null {
  const m = [
    [a[0][0], a[0][1], a[0][2], b[0]],
    [a[1][0], a[1][1], a[1][2], b[1]],
    [a[2][0], a[2][1], a[2][2], b[2]],
  ];
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    }
    if (Math.abs(m[pivot][col]) < 1e-12) return null;
    if (pivot !== col) [m[col], m[pivot]] = [m[pivot], m[col]];
    const inv = 1 / m[col][col];
    for (let row = col + 1; row < 3; row++) {
      const f = m[row][col] * inv;
      for (let k = col; k < 4; k++) m[row][k] -= f * m[col][k];
    }
  }
  const x = [0, 0, 0];
  for (let row = 2; row >= 0; row--) {
    let s = m[row][3];
    for (let k = row + 1; k < 3; k++) s -= m[row][k] * x[k];
    x[row] = s / m[row][row];
  }
  return { x: x[0], y: x[1], z: x[2] };
}

const GLIDE_JACOBIAN_EPS = 1e-5;
const GLIDE_NEWTON_MAX_ITER = 4;
const GLIDE_NEWTON_TOL_SQ = 1e-22;

/**
 * 滑空中の PlayerEngineModel を作ります。
 * 逆算（impulseFor）は 3×3 数値ヤコビアンを使ったニュートン法で解きます。
 */
export function createGlidingEngineModel(
  pitchDeg: number,
  yawDeg: number,
  overrides?: Partial<ElytraModelParams>,
): PlayerEngineModel {
  const predict = (v: Vector3, impulse: Vector3) =>
    predictElytraStepWithImpulse(v, impulse, pitchDeg, yawDeg, overrides);
  const freeStep = (v: Vector3) => predictElytraStep(v, pitchDeg, yawDeg, overrides);

  const impulseFor = (v: Vector3, next: Vector3): Vector3 => {
    const f0 = freeStep(v);
    let imp: Vector3 = {
      x: next.x - f0.x,
      y: next.y - f0.y,
      z: next.z - f0.z,
    };
    const h = GLIDE_JACOBIAN_EPS;
    for (let iter = 0; iter < GLIDE_NEWTON_MAX_ITER; iter++) {
      const g = predict(v, imp);
      const rx = g.x - next.x;
      const ry = g.y - next.y;
      const rz = g.z - next.z;
      if (rx * rx + ry * ry + rz * rz <= GLIDE_NEWTON_TOL_SQ) break;

      const gx = predict(v, { x: imp.x + h, y: imp.y, z: imp.z });
      const gy = predict(v, { x: imp.x, y: imp.y + h, z: imp.z });
      const gz = predict(v, { x: imp.x, y: imp.y, z: imp.z + h });
      const jac = [
        [(gx.x - g.x) / h, (gy.x - g.x) / h, (gz.x - g.x) / h],
        [(gx.y - g.y) / h, (gy.y - g.y) / h, (gz.y - g.y) / h],
        [(gx.z - g.z) / h, (gy.z - g.z) / h, (gz.z - g.z) / h],
      ];
      const delta = solveLinear3x3(jac, [-rx, -ry, -rz]);
      if (!delta) break;
      imp = { x: imp.x + delta.x, y: imp.y + delta.y, z: imp.z + delta.z };
    }
    return imp;
  };

  return { predict, freeStep, impulseFor };
}

/**
 * プレイヤーの媒質・滑空状態に応じた PlayerEngineModel を返します。
 */
export function getPlayerEngineModel(
  medium: PlayerMedium,
  vy: number,
  onGround = false,
  config?: Partial<PlayerAxisModelConfig>,
): PlayerEngineModel {
  if (medium.gliding && !medium.inWater && !medium.surrounding) {
    return createGlidingEngineModel(
      medium.gliding.pitch,
      medium.gliding.yaw,
      elytraOverridesForMedium(medium),
    );
  }
  return createAxisEngineModel(getPlayerAxisModels(medium, vy, onGround, config));
}
