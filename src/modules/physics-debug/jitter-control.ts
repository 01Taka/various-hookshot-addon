import type { Vector3 } from "@minecraft/server";

/**
 * 1 tick の物理演算で、重力と抗力をどの順番でかけると想定するか。
 * - java: v' = (v + I - g) · drag   … 今の calculateVelocityImpulse の前提
 * - bedrock: v' = (v + I) · drag - g … 計測で疑わしくなった順番
 */
export type PhysicsOrder = "java" | "bedrock";

export interface ZeroVelocityImpulseParams {
  velocity: Vector3;
  /** 速度の誤差を 1 tick で打ち消す割合 (0〜1]。1 で今のフックと同じ */
  gain: number;
  order: PhysicsOrder;
  gravity: number;
  dragY: number;
}

/**
 * 目標速度 0 へ向かうインパルスを返します（純粋関数）。
 * 重力の打ち消し（フィードフォワード）は常に全量、速度の誤差（フィードバック）だけに gain を掛けます。
 * gain = 1・order = "java" のとき、convertTargetVelocityToImpulse(player, {0,0,0}) と同じ値になります。
 */
export function calculateZeroVelocityImpulse({
  velocity,
  gain,
  order,
  gravity,
  dragY,
}: ZeroVelocityImpulseParams): Vector3 {
  // 目標速度 0 で次 tick に重力ぶんだけ落ちないためのインパルス
  const gravityFeedForward = order === "java" ? gravity : gravity / dragY;
  return {
    x: -gain * velocity.x,
    y: gravityFeedForward - gain * velocity.y,
    z: -gain * velocity.z,
  };
}
