import type { Vector3 } from "@minecraft/server";
import {
  buildSuspectMask,
  GlideSample,
  isValidGlideState,
  LagSummary,
  summarizeLag,
} from "./elytra-analysis";

/**
 * Java 版エリトラ（LivingEntity.travel）と同形の 1 tick 更新式と、実測サンプル列との残差評価。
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
  dragY: number;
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

export interface ElytraResidualRow {
  tick: number;
  pitch: number;
  ex: number;
  ey: number;
  ez: number;
  eNorm: number;
}

export interface ElytraFitReport {
  count: number;
  stalePairs: number;
  lag: LagSummary;
  maxErr: number;
  rmsErr: number;
  within001: number;
  maxAbsX: number;
  maxAbsY: number;
  maxAbsZ: number;
  meanErrX: number;
  meanErrY: number;
  meanErrZ: number;
  rows: ElytraResidualRow[];
}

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
  let vy = v.y + p.gravity * (-1 + p.liftGravityFactor * cosP2);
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
    x: vx * p.dragXZ,
    y: vy * p.dragY,
    z: vz * p.dragXZ,
  };
}

/**
 * 実測サンプル列に対して 1 tick ごとの予測残差（実測 - 予測）を評価します。
 */
export function evaluateElytraModel(
  samples: GlideSample[],
  overrides?: Partial<ElytraModelParams>,
): ElytraFitReport {
  const suspect = buildSuspectMask(samples);
  const rows: ElytraResidualRow[] = [];
  let stalePairs = 0;

  let sqSum = 0;
  let maxErr = 0;
  let within001 = 0;
  let maxAbsX = 0;
  let maxAbsY = 0;
  let maxAbsZ = 0;
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;

  for (let i = 0; i + 1 < samples.length; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    if (!isValidGlideState(s0) || !isValidGlideState(s1)) continue;
    if (s1.tick !== s0.tick + 1) continue;
    if (suspect[i] || suspect[i + 1]) {
      stalePairs++;
      continue;
    }

    const pred = predictElytraStep(s0.velocity, s0.pitch, s0.yaw, overrides);
    const ex = s1.velocity.x - pred.x;
    const ey = s1.velocity.y - pred.y;
    const ez = s1.velocity.z - pred.z;
    const eNorm = Math.hypot(ex, ey, ez);

    rows.push({ tick: s0.tick, pitch: s0.pitch, ex, ey, ez, eNorm });
    sqSum += eNorm * eNorm;
    if (eNorm > maxErr) maxErr = eNorm;
    if (eNorm <= 0.001) within001++;

    const ax = Math.abs(ex);
    const ay = Math.abs(ey);
    const az = Math.abs(ez);
    if (ax > maxAbsX) maxAbsX = ax;
    if (ay > maxAbsY) maxAbsY = ay;
    if (az > maxAbsZ) maxAbsZ = az;

    sumX += ex;
    sumY += ey;
    sumZ += ez;
  }

  const n = rows.length;
  return {
    count: n,
    stalePairs,
    lag: summarizeLag(samples),
    maxErr,
    rmsErr: n > 0 ? Math.sqrt(sqSum / n) : 0,
    within001,
    maxAbsX,
    maxAbsY,
    maxAbsZ,
    meanErrX: n > 0 ? sumX / n : 0,
    meanErrY: n > 0 ? sumY / n : 0,
    meanErrZ: n > 0 ? sumZ / n : 0,
    rows,
  };
}
