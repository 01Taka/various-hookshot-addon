import { HOLD_MAX_SPEED, HOLD_POSITION_GAIN, HOLD_VELOCITY_GAIN } from "../../../core/physics/tuning.constants";
import type { Vector3 } from "@minecraft/server";
import {
  calculateAxisModelImpulse,
  DEFAULT_PLAYER_AXIS_MODEL_CONFIG,
  getPlayerAxisModels,
  PlayerAxisModelConfig,
  predictAxisModelVelocity,
} from "../../../core/physics/player-axis-model";
import { PlayerMedium } from "../../../core/physics/player-physics";

/**
 * 点保持：指定した座標にプレイヤーを留めるインパルスを計算します（純粋関数）。
 *
 * 計測（note/docs/hold-control/physics.md・design.md）で決めた方針：
 * - 重力の打ち消しは、媒質ごとの計測値で毎 tick 全量行う（フィードフォワード）。
 * - 速度の誤差は全部は打ち消さない（velocityGain 0.3〜0.5）。1 で全部打ち消すと、
 *   一度入った乱れが同じ大きさで揺れ続ける。
 * - 位置で補正する。クライアントの tick が飛ぶと、重力の打ち消し 1 回分（約 0.08）上に飛ぶことがあり、
 *   速度だけの制御では戻せない。
 *
 * 1 tick の更新を v' = drag·v + offset + efficiency·I とみなします。
 * efficiency（インパルスの効き）は、physscan で空中・低速落下・水中のどれでも、縦・水平とも 1 だった
 * （各 77〜105 回のキックで 1.000 ±0.001）。比べるために impulseDragPasses で drag・drag² にもできる
 * （縦と水中の水平。以前の既定は drag² だった）。
 *
 * 止まっているときの重力の打ち消し：rholdscan では、efficiency 1 だと空中で bias が毎回約 −0.003 になり、
 * 0.0816（= 0.0784 / 0.98²）で打ち消すと止まる位置がずれなかった。一方 physscan の下向きのキックでは
 * efficiency は 1 だった。原因は分かっていないので、空中（低速落下なし）の縦の offset に holdGravityBias
 * （−0.0032）を足し、止まっているときの打ち消しを今までどおり 0.0816 にしておく。
 *
 * 水平（水中以外）の drag は地面で 0.546（0.6·0.91）、空中で 0.91（physscan・MagTrace）。どちらの drag に
 * なるかは、動いた後に地面にいるかで決まるらしく、インパルスを計算する時点の isOnGround では、
 * 地面と空中が入れ替わる tick だけ外れる。水中の水平は 0.8（physscan）。
 *
 * 溶岩・クモの巣・粉雪・はしご・浮遊・氷（medium の surrounding・levitation・floor）は、getPlayerStep の
 * 計測値を使う（config の horizontalDrag・groundHorizontalDrag・horizontalImpulseEfficiency は、普通の空中と地面だけ）。
 *
 * インパルスは player-axis-model.ts の「無重力部分（重力を全量打ち消す）+ 制御部分（次の速度にする）」の
 * 足し算で求める。反重力のホバーも同じ無重力部分を使う。
 */

export interface HoldConfig extends PlayerAxisModelConfig {
  /** 位置の誤差 1 ブロックあたり、何ブロック/tick の速度で戻すか (0〜1) */
  positionGain: number;
  /** 目標速度との差を 1 tick で詰める割合 (0〜1] */
  velocityGain: number;
  /** 戻る速度の上限 (blocks/tick) */
  maxSpeed: number;
}

export const DEFAULT_HOLD_CONFIG: HoldConfig = {
  positionGain: HOLD_POSITION_GAIN,
  velocityGain: HOLD_VELOCITY_GAIN,
  maxSpeed: HOLD_MAX_SPEED,
  ...DEFAULT_PLAYER_AXIS_MODEL_CONFIG,
};

export interface HoldAtPointParams {
  position: Vector3;
  velocity: Vector3;
  target: Vector3;
  medium: PlayerMedium;
  /** 水平の抗力を地面のもの（groundHorizontalDrag）にするか（省略時 false） */
  onGround?: boolean;
  config?: Partial<HoldConfig>;
}

/**
 * calculateHoldImpulse と同じ 1 tick のモデル v' = drag·v + offset + efficiency·I で、
 * インパルス impulse を加えた次 tick の速度を予測します（純粋関数）。
 * 状態を持つ HoldController が、古い読み取りを予測で置き換えるときに使います。
 */
export function predictHoldVelocity(
  velocity: Vector3,
  impulse: Vector3,
  medium: PlayerMedium,
  config?: Partial<HoldConfig>,
  onGround = false,
): Vector3 {
  const c = { ...DEFAULT_HOLD_CONFIG, ...config };
  return predictAxisModelVelocity(getPlayerAxisModels(medium, velocity.y, onGround, c), velocity, impulse);
}

/**
 * 目標座標へ戻る速度（位置の誤差 × positionGain、大きさは maxSpeed まで）を返します。
 */
export function calculateHoldVelocity(
  position: Vector3,
  target: Vector3,
  positionGain: number,
  maxSpeed: number,
): Vector3 {
  const v = {
    x: (target.x - position.x) * positionGain,
    y: (target.y - position.y) * positionGain,
    z: (target.z - position.z) * positionGain,
  };
  const speed = Math.hypot(v.x, v.y, v.z);
  if (speed <= maxSpeed || speed === 0) return v;
  const k = maxSpeed / speed;
  return { x: v.x * k, y: v.y * k, z: v.z * k };
}

/**
 * 目標座標に留めるために、今 tick 加えるインパルスを返します。
 */
export function calculateHoldImpulse({
  position,
  velocity,
  target,
  medium,
  onGround = false,
  config,
}: HoldAtPointParams): Vector3 {
  const c = { ...DEFAULT_HOLD_CONFIG, ...config };
  const desired = calculateHoldVelocity(
    position,
    target,
    c.positionGain,
    c.maxSpeed,
  );
  const models = getPlayerAxisModels(medium, velocity.y, onGround, c);
  // 次の速度 = drag·v + velocityGain·(v_des − drag·v)（重力は無重力部分で全量打ち消し、
  // 抗力による減速と目標速度との差だけを velocityGain で詰める）
  const next = (axis: "x" | "y" | "z") => {
    const free = models[axis].drag * velocity[axis];
    return free + c.velocityGain * (desired[axis] - free);
  };
  return calculateAxisModelImpulse(models, velocity, { x: next("x"), y: next("y"), z: next("z") });
}
