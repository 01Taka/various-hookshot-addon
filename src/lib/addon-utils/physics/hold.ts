import type { Vector3 } from "@minecraft/server";
import { getPlayerVerticalStep, PlayerMedium } from "./player-physics";

/**
 * 点保持：指定した座標にプレイヤーを留めるインパルスを計算します（純粋関数）。
 *
 * 計測（note/docs/hold-control/README.md）で決めた方針：
 * - 重力の打ち消しは、媒質ごとの計測値で毎 tick 全量行う（フィードフォワード）。
 * - 速度の誤差は全部は打ち消さない（velocityGain 0.3〜0.5）。1 で全部打ち消すと、
 *   一度入った乱れが同じ大きさで揺れ続ける。
 * - 位置で補正する。クライアントの tick が飛ぶと、重力の打ち消し 1 回分（約 0.08）上に飛ぶことがあり、
 *   速度だけの制御では戻せない。
 *
 * 1 tick の更新を v' = drag·v + offset + efficiency·I とみなします。
 * efficiency（インパルスの効き）はまだ確定していないので、impulseDragPasses で切り替えます。
 * - 1: efficiency = drag（インパルスに抗力が 1 回かかる）
 * - 2: efficiency = drag²（2 回かかる。空中で重力の打ち消しが 0.0816 のときに偏りが消えたことと合う）
 * これは縦の軸（と水中）だけに使う。
 *
 * 水平（水中以外）は、ゲーム内の計測（マグネットの吸着の MagTrace）で v' = drag·v + I（インパルスはそのまま効く）
 * と合った。drag は地面で 0.546（0.6·0.91）、空中で 0.91。地面のほうは十数組の値が 1 cm/tick 以内で合い、
 * 空中のほうはまだ 2 組だけ。どちらの drag になるかは、動いた後に地面にいるかで決まるらしく、
 * インパルスを計算する時点の isOnGround では、地面と空中が入れ替わる tick だけ外れる。
 */

export interface HoldConfig {
  /** 位置の誤差 1 ブロックあたり、何ブロック/tick の速度で戻すか (0〜1) */
  positionGain: number;
  /** 目標速度との差を 1 tick で詰める割合 (0〜1] */
  velocityGain: number;
  /** 戻る速度の上限 (blocks/tick) */
  maxSpeed: number;
  /** インパルスに抗力が何回かかるとみなすか（1 か 2） */
  impulseDragPasses: 1 | 2;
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
  impulseDragPasses: 2,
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

/** 水平の 1 tick のモデル（抗力とインパルスの効き） */
function horizontalStep(
  medium: PlayerMedium,
  onGround: boolean,
  verticalDrag: number,
  c: HoldConfig,
): { drag: number; efficiency: number } {
  if (medium.inWater) {
    return {
      drag: verticalDrag,
      efficiency: c.impulseDragPasses === 2 ? verticalDrag * verticalDrag : verticalDrag,
    };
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
  return (next - free - offset) / efficiency;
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
  const vertical = getPlayerVerticalStep(medium, velocity.y);
  const vEff =
    c.impulseDragPasses === 2 ? vertical.drag * vertical.drag : vertical.drag;
  const h = horizontalStep(medium, onGround, vertical.drag, c);
  return {
    x: h.drag * velocity.x + h.efficiency * impulse.x,
    y: vertical.drag * velocity.y + vertical.offset + vEff * impulse.y,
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
  const vertical = getPlayerVerticalStep(medium, velocity.y);
  const vEff =
    c.impulseDragPasses === 2 ? vertical.drag * vertical.drag : vertical.drag;
  const h = horizontalStep(medium, onGround, vertical.drag, c);

  return {
    x: axisImpulse(velocity.x, desired.x, h.drag, 0, c.velocityGain, h.efficiency),
    y: axisImpulse(
      velocity.y,
      desired.y,
      vertical.drag,
      vertical.offset,
      c.velocityGain,
      vEff,
    ),
    z: axisImpulse(velocity.z, desired.z, h.drag, 0, c.velocityGain, h.efficiency),
  };
}
