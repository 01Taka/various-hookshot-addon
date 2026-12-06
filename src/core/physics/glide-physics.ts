import type { Vector3 } from "@minecraft/server";

/**
 * Java 版エリトラ（LivingEntity.travel）と同形の 1 tick 更新式。
 *
 * 1 tick の更新：
 *   1. cosP = cos(pitch), cosP2 = cosP^2
 *   2. vy1 = vy + gravity * (-1 + liftGravityFactor * cosP2)
 *   3. vy1 < 0 かつ cosP > 0 なら：
 *        d = vy1 * (-diveTransfer) * cosP2
 *        vy1 += d, vx += hx * d, vz += hz * d   (hx = -sin(yaw), hz = cos(yaw))
 *   4. pitch < 0（上向き）なら：
 *        d = vh * (-sin(pitch)) * climbTransfer
 *        vy1 += d * climbVerticalGain, vx -= hx * d, vz -= hz * d
 *   5. 視線アライン：
 *        vx += (hx * vh - vx) * alignFactor
 *        vz += (hz * vh - vz) * alignFactor
 *   6. 抗力：
 *        vx' = vx * dragXZ, vy' = vy1 * dragY, vz' = vz * dragXZ
 */

export interface ElytraModelParams {
  gravity: number;
  liftGravityFactor: number;
  diveTransfer: number;
  climbTransfer: number;
  climbVerticalGain: number;
  alignFactor: number;
  dragXZ: number;
  dragX?: number;
  dragZ?: number;
  dragY: number;
  /** 滑空中の浮遊レベル（0 ならなし。手順 1 で 0.8·vy + 0.01·L を適用） */
  levitationLevel?: number;
}

/** 滑空中の低速落下時の重力定数（上昇・下降を問わず一律 0.01） */
export const GLIDE_SLOW_FALLING_GRAVITY = 0.01;

/** PlayerMedium 相当の情報から滑空モデルのパラメータ上書きを作ります */
export function elytraOverridesForMedium(medium: {
  slowFalling?: boolean;
  systemSlowFalling?: boolean;
  levitation?: number;
  systemLevitation?: number;
}): Partial<ElytraModelParams> | undefined {
  const slow = !!(medium.slowFalling || medium.systemSlowFalling);
  const lev = Math.max(medium.levitation ?? 0, medium.systemLevitation ?? 0);
  if (!slow && lev <= 0) return undefined;
  const out: Partial<ElytraModelParams> = {};
  if (slow) out.gravity = GLIDE_SLOW_FALLING_GRAVITY;
  if (lev > 0) out.levitationLevel = lev;
  return out;
}

export const JAVA_ELYTRA_PARAMS: ElytraModelParams = {
  gravity: 0.08,
  liftGravityFactor: 0.75,
  diveTransfer: 0.1,
  climbTransfer: 0.04,
  climbVerticalGain: 3.2,
  alignFactor: 0.1,
  dragXZ: 0.99,
  dragY: 0.98,
};

/**
 * Java 版同形の更新式で次 tick の速度を予測します。
 */
export function predictElytraStep(
  v: Vector3,
  pitchDeg: number,
  yawDeg: number,
  overrides?: Partial<ElytraModelParams>,
): Vector3 {
  const p = overrides ? { ...JAVA_ELYTRA_PARAMS, ...overrides } : JAVA_ELYTRA_PARAMS;
  const pitchRad = (pitchDeg * Math.PI) / 180;
  const yawRad = (yawDeg * Math.PI) / 180;

  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  const cosP2 = cosP * cosP;

  // 水平視線単位ベクトル（yaw=0 -> +Z）
  const hx = -Math.sin(yawRad);
  const hz = Math.cos(yawRad);
  const vh = Math.hypot(v.x, v.z);

  let vx = v.x;
  let vy = v.y;
  if ((p.levitationLevel ?? 0) > 0) {
    vy = 0.8 * vy + 0.01 * p.levitationLevel!;
  }
  vy += p.gravity * (-1 + p.liftGravityFactor * cosP2);
  let vz = v.z;

  if (vy < 0 && cosP > 0) {
    const d = vy * -p.diveTransfer * cosP2;
    vy += d;
    vx += hx * d;
    vz += hz * d;
  }

  if (pitchRad < 0) {
    const d = vh * -sinP * p.climbTransfer;
    vy += d * p.climbVerticalGain;
    vx -= hx * d;
    vz -= hz * d;
  }

  if (cosP > 0) {
    vx += (hx * vh - vx) * p.alignFactor;
    vz += (hz * vh - vz) * p.alignFactor;
  }

  return {
    x: vx * (p.dragX ?? p.dragXZ),
    y: vy * p.dragY,
    z: vz * (p.dragZ ?? p.dragXZ),
  };
}

/**
 * インパルスを加えた上で次 tick の滑空速度を予測します（v' = G(v + I)）。
 */
export function predictElytraStepWithImpulse(
  v: Vector3,
  impulse: Vector3,
  pitchDeg: number,
  yawDeg: number,
  overrides?: Partial<ElytraModelParams>,
): Vector3 {
  return predictElytraStep(
    { x: v.x + impulse.x, y: v.y + impulse.y, z: v.z + impulse.z },
    pitchDeg,
    yawDeg,
    overrides,
  );
}
