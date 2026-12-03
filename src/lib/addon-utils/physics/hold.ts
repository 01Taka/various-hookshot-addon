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
  /** 水平方向の抗力（未計測のため、呼び出し側が指定する） */
  horizontalDrag: number;
}

export const DEFAULT_HOLD_CONFIG: HoldConfig = {
  positionGain: 0.2,
  velocityGain: 0.5,
  maxSpeed: 0.5,
  impulseDragPasses: 2,
  horizontalDrag: 0.91,
};

/**
 * 軸ごとの押し付け：指定した軸は、位置で戻る速度がこの速さより小さいとき、この速度で押す
 * （正なら +向き、負なら −向き）。天井や壁に押し付けて、行きすぎを面で止めるときに使う。
 */
export type HoldPress = Partial<Record<"x" | "y" | "z", number>>;

export interface HoldAtPointParams {
  position: Vector3;
  velocity: Vector3;
  target: Vector3;
  medium: PlayerMedium;
  config?: Partial<HoldConfig>;
  /** 押し付ける軸と速さ（省略時はどの軸も押し付けない） */
  press?: HoldPress;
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
  passes: 1 | 2,
): number {
  const efficiency = passes === 2 ? drag * drag : drag;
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
): Vector3 {
  const c = { ...DEFAULT_HOLD_CONFIG, ...config };
  const vertical = getPlayerVerticalStep(medium, velocity.y);
  const hDrag = medium.inWater ? vertical.drag : c.horizontalDrag;
  const eff = (drag: number) =>
    c.impulseDragPasses === 2 ? drag * drag : drag;
  return {
    x: hDrag * velocity.x + eff(hDrag) * impulse.x,
    y: vertical.drag * velocity.y + vertical.offset + eff(vertical.drag) * impulse.y,
    z: hDrag * velocity.z + eff(hDrag) * impulse.z,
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
 * 押し付ける軸の目標速度を、押し付けの速さ以上（押す向きに）にします。
 * 面から離れて位置の誤差が大きいときは、位置で戻る速度のほうを使います。
 */
export function applyHoldPress(desired: Vector3, press?: HoldPress): Vector3 {
  if (!press) return desired;
  const axis = (v: number, p: number | undefined) =>
    p === undefined ? v : p >= 0 ? Math.max(p, v) : Math.min(p, v);
  return {
    x: axis(desired.x, press.x),
    y: axis(desired.y, press.y),
    z: axis(desired.z, press.z),
  };
}

/**
 * 目標座標に留めるために、今 tick 加えるインパルスを返します。
 */
export function calculateHoldImpulse({
  position,
  velocity,
  target,
  medium,
  config,
  press,
}: HoldAtPointParams): Vector3 {
  const c = { ...DEFAULT_HOLD_CONFIG, ...config };
  const desired = applyHoldPress(
    calculateHoldVelocity(position, target, c.positionGain, c.maxSpeed),
    press,
  );
  const vertical = getPlayerVerticalStep(medium, velocity.y);
  const hDrag = medium.inWater ? vertical.drag : c.horizontalDrag;

  return {
    x: axisImpulse(velocity.x, desired.x, hDrag, 0, c.velocityGain, c.impulseDragPasses),
    y: axisImpulse(
      velocity.y,
      desired.y,
      vertical.drag,
      vertical.offset,
      c.velocityGain,
      c.impulseDragPasses,
    ),
    z: axisImpulse(velocity.z, desired.z, hDrag, 0, c.velocityGain, c.impulseDragPasses),
  };
}
