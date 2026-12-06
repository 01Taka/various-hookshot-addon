import type { Vector3 } from "@minecraft/server";
import {
  type ElytraModelParams,
  JAVA_ELYTRA_PARAMS,
  predictElytraStep,
} from "../../core/physics/glide-physics";
import {
  buildSuspectMask,
  GlideSample,
  isValidGlideState,
  LagSummary,
  summarizeLag,
} from "./elytra-analysis";

export { type ElytraModelParams, JAVA_ELYTRA_PARAMS, predictElytraStep };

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
