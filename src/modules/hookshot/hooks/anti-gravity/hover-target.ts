/**
 * 反重力のホバー目標速度（床へ向かう成分）の純粋計算。
 * オフライン検証（verify-motion-system.ts）からも読み込めるよう、@minecraft/server・@minecraft/math には依存しません。
 */

const HOVER_POSITION_GAIN = 0.2;
const HOVER_VELOCITY_GAIN = 0.5;
const HOVER_MAX_SPEED = 0.5;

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
  const desired = Math.max(
    -HOVER_MAX_SPEED,
    Math.min(HOVER_MAX_SPEED, HOVER_POSITION_GAIN * (p.distance - p.hoverHeight)),
  );
  const controlled = free + HOVER_VELOCITY_GAIN * (desired - free);
  // 浮く力は床から離れる向きだけ、maxAccel まで
  const clamped = Math.max(falling - p.maxAccel, Math.min(falling, controlled));
  return falling + p.strength * (clamped - falling);
}
