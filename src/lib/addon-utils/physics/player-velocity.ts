import type { Player, Vector3 } from "@minecraft/server";
import { getPlayerStep, PlayerMedium } from "./player-physics";

/**
 * 計測したプレイヤーの物理（player-physics.ts）で、次の tick の速度を目標の速度にするインパルスを返します。
 *
 * calculateVelocityImpulse（physics.utils.ts）の直した版です。あちらは I = 目標 / drag − v（縦は + 重力）で、
 * インパルスに抗力がかかる前提のため、実際の次の速度は 水平で 目標 / drag − (1 − drag)·v になり、
 * 地面（drag 0.546）では目標の 1.26 倍前後で増えたり減ったりしていました（マグネットの吸引で 7.7 blocks/tick）。
 * こちらは各軸 v' = drag·v + offset + efficiency·I を解き、I = (目標 − drag·v − offset) / efficiency にします。
 * 媒質（水中・低速落下）と接地で、抗力・重力・効きを切り替えます。
 */

export interface PlayerVelocityImpulseParams {
  /** 次の tick にしたい速度 */
  targetVelocity: Vector3;
  /** 今 tick 読んだ速度 */
  velocity: Vector3;
  medium: PlayerMedium;
  /** 地面の摩擦で計算するか（省略時 false） */
  onGround?: boolean;
  /** インパルスの大きさの上限（省略時は制限しない） */
  maxImpulse?: number;
}

export function calculatePlayerVelocityImpulse({
  targetVelocity,
  velocity,
  medium,
  onGround = false,
  maxImpulse,
}: PlayerVelocityImpulseParams): Vector3 {
  const { horizontal: h, vertical: v } = getPlayerStep(medium, velocity.y, onGround);
  const solve = (target: number, current: number, step: typeof h) =>
    (target - step.drag * current - step.offset) / step.efficiency;
  let impulse = {
    x: solve(targetVelocity.x, velocity.x, h),
    y: solve(targetVelocity.y, velocity.y, v),
    z: solve(targetVelocity.z, velocity.z, h),
  };
  if (maxImpulse !== undefined && maxImpulse > 0) {
    const length = Math.hypot(impulse.x, impulse.y, impulse.z);
    if (length > maxImpulse) {
      const k = maxImpulse / length;
      impulse = { x: impulse.x * k, y: impulse.y * k, z: impulse.z * k };
    }
  }
  return impulse;
}

/** プレイヤーのいる媒質（水中・低速落下）を読み取ります。読めないものは無いものとして扱います。 */
export function readPlayerMedium(player: Player): PlayerMedium {
  let slowFalling = false;
  try {
    slowFalling = player.getEffect("slow_falling") !== undefined;
  } catch {
    // 効果を取得できない場合は無いものとして扱う
  }
  let inWater = false;
  try {
    inWater = player.isInWater;
  } catch {}
  return { inWater, slowFalling };
}
