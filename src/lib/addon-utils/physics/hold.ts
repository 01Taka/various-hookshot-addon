import type { Vector3 } from "@minecraft/server";
import { getPlayerStep, PlayerMedium } from "./player-physics";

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
 */

export interface HoldConfig {
  /** 位置の誤差 1 ブロックあたり、何ブロック/tick の速度で戻すか (0〜1) */
  positionGain: number;
  /** 目標速度との差を 1 tick で詰める割合 (0〜1] */
  velocityGain: number;
  /** 戻る速度の上限 (blocks/tick) */
  maxSpeed: number;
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

export const DEFAULT_HOLD_CONFIG: HoldConfig = {
  positionGain: 0.2,
  velocityGain: 0.5,
  maxSpeed: 0.5,
  impulseDragPasses: 0,
  holdGravityBias: -0.0032,
  horizontalDrag: 0.91,
  groundHorizontalDrag: 0.546,
  horizontalImpulseEfficiency: 1,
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

/** 普通の空中・地面か（水・はしご以外のブロック・浮遊・氷でない） */
function isPlain(medium: PlayerMedium): boolean {
  return !medium.inWater && !medium.surrounding && !(medium.levitation ?? 0) && !medium.floor;
}

/** 縦の 1 tick のモデル（抗力・重力・インパルスの効き・速度の下限） */
function holdVerticalStep(
  medium: PlayerMedium,
  vy: number,
  c: HoldConfig,
): { drag: number; offset: number; efficiency: number; minVelocity?: number } {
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

/** 水平の 1 tick のモデル（抗力とインパルスの効き） */
function horizontalStep(
  medium: PlayerMedium,
  onGround: boolean,
  verticalDrag: number,
  c: HoldConfig,
): { drag: number; efficiency: number } {
  if (medium.inWater && !medium.surrounding && !(medium.levitation ?? 0)) {
    return { drag: verticalDrag, efficiency: verticalDrag ** c.impulseDragPasses };
  }
  if (!isPlain(medium) && (medium.surrounding !== "ladder" || medium.floor)) {
    const h = getPlayerStep(medium, 0, onGround).horizontal;
    return { drag: h.drag, efficiency: h.efficiency };
  }
  return {
    drag: onGround ? c.groundHorizontalDrag : c.horizontalDrag,
    efficiency: c.horizontalImpulseEfficiency,
  };
}

/**
 * 1 軸ぶんのインパルス。次 tick の速度を
 *   v_next = drag·v + velocityGain·(v_des − drag·v)
 * にします（重力は全量打ち消し、抗力による減速と目標速度との差だけを velocityGain で詰める）。
 */
function axisImpulse(
  velocity: number,
  desired: number,
  drag: number,
  offset: number,
  gain: number,
  efficiency: number,
): number {
  const free = drag * velocity;
  const next = free + gain * (desired - free);
  if (efficiency >= 1 || drag !== 0) return (next - free - offset) / efficiency;
  // 速度が 0 に戻り、効きが 1 より小さい状態（クモの巣）：重力の分だけ効きで割り、位置・速度の補正は割らない
  // （判定を外したときに、何十倍ものインパルスで飛ばさないため。クモの巣の中では戻りがゆっくりになる）
  return -offset / efficiency + (next - free);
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
  const vertical = holdVerticalStep(medium, velocity.y, c);
  const h = horizontalStep(medium, onGround, vertical.drag, c);
  return {
    x: h.drag * velocity.x + h.efficiency * impulse.x,
    y: Math.max(
      vertical.minVelocity ?? -Infinity,
      vertical.drag * velocity.y + vertical.offset + vertical.efficiency * impulse.y,
    ),
    z: h.drag * velocity.z + h.efficiency * impulse.z,
  };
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
  const vertical = holdVerticalStep(medium, velocity.y, c);
  const h = horizontalStep(medium, onGround, vertical.drag, c);

  return {
    x: axisImpulse(velocity.x, desired.x, h.drag, 0, c.velocityGain, h.efficiency),
    y: axisImpulse(
      velocity.y,
      desired.y,
      vertical.drag,
      vertical.offset,
      c.velocityGain,
      vertical.efficiency,
    ),
    z: axisImpulse(velocity.z, desired.z, h.drag, 0, c.velocityGain, h.efficiency),
  };
}
