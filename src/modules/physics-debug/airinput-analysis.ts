import type { Vector2, Vector3 } from "@minecraft/server";
import { fitLinear1D, isSameLocation, LagSummary, LinearFit1D, RangeStats } from "./elytra-analysis";

/**
 * 空中の WASD 移動入力による水平インパルスを解析するモジュール。
 *
 * 通常の空中水平抗力 0.91（player-axis-model.ts で計測済み）を基準に、
 * 毎 tick の入力インパルス I = v' - 0.91·v を X（左右）・Z（前後）・大きさ |I| で算出する。
 * あわせて 1 次近似 v' = a·v + b により、入力中に抗力 a が変化しないかも確認する。
 */

export type InputMedium = "air" | "ground" | "water" | "water_ground";

export const MEDIUM_HORIZONTAL_DRAG: Record<InputMedium, number> = {
  air: 0.91,
  ground: 0.546,
  water: 0.8,
  water_ground: 0.8,
};

const INPUT_DEADZONE = 0.2;

export interface AirInputSample {
  tick: number;
  location: Vector3;
  velocity: Vector3;
  input: Vector2;
  isOnGround: boolean;
  isInWater: boolean;
  isFlying: boolean;
  isGliding: boolean;
  isSprinting: boolean;
  isSneaking: boolean;
  lagLevel: number;
}

export interface ExpectedInputSign {
  /** getMovementVector().x の期待符号 (+1: A/左, -1: D/右, 0: なし) */
  x: -1 | 0 | 1;
  /** getMovementVector().y の期待符号 (+1: W/前, -1: S/後, 0: なし) */
  y: -1 | 0 | 1;
}

export interface AirInputReport {
  count: number;
  stalePairs: number;
  mismatchPairs: number;
  lag: LagSummary;
  inputMean: Vector2;
  /** v' - drag·v の統計 */
  ix: RangeStats | null;
  iy: RangeStats | null;
  iz: RangeStats | null;
  iNorm: RangeStats | null;
  /** 1 次近似 v' = a·v + b */
  fitX: LinearFit1D | null;
  fitY: LinearFit1D | null;
  fitZ: LinearFit1D | null;
  /** 計測末尾の速度 */
  endVel: Vector3;
  /** 水平移動量 |d_xz| / |v'_xz| */
  dxVelRatio: RangeStats | null;
  sprintTicks: number;
  sneakTicks: number;
}

export function matchesExpectedInput(input: Vector2, expected: ExpectedInputSign): boolean {
  const checkAxis = (val: number, sign: -1 | 0 | 1): boolean => {
    if (sign === 0) return Math.abs(val) < INPUT_DEADZONE;
    if (sign > 0) return val > INPUT_DEADZONE;
    return val < -INPUT_DEADZONE;
  };
  return checkAxis(input.x, expected.x) && checkAxis(input.y, expected.y);
}

function summarize(values: number[]): RangeStats | null {
  if (values.length === 0) return null;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { count: values.length, mean: sum / values.length, min, max };
}

function isValidMediumState(s: AirInputSample, medium: InputMedium): boolean {
  if (s.isFlying || s.isGliding) return false;
  switch (medium) {
    case "air":
      return !s.isOnGround && !s.isInWater;
    case "ground":
      return s.isOnGround && !s.isInWater;
    case "water":
      return s.isInWater && !s.isOnGround;
    case "water_ground":
      return s.isInWater && s.isOnGround;
  }
}

/**
 * 記録された移動サンプルから、媒質ごとの抗力を基準に入力インパルスと 1 次近似を解析します。
 */
export function analyzeAirInputSamples(
  samples: AirInputSample[],
  expected: ExpectedInputSign,
  medium: InputMedium = "air",
): AirInputReport {
  const expectedDrag = MEDIUM_HORIZONTAL_DRAG[medium];
  const n = samples.length;
  const stale = samples.map((s, k) => k > 0 && isSameLocation(samples[k - 1].location, s.location));
  const suspect = samples.map(
    (_, k) => stale[k] || (k > 0 && stale[k - 1]) || (k + 1 < n && stale[k + 1]),
  );

  let lagMin = Infinity;
  let lagMax = -Infinity;
  let lagNonZero = 0;
  let sprintTicks = 0;
  let sneakTicks = 0;
  for (const s of samples) {
    if (s.lagLevel < lagMin) lagMin = s.lagLevel;
    if (s.lagLevel > lagMax) lagMax = s.lagLevel;
    if (s.lagLevel > 0) lagNonZero++;
    if (s.isSprinting) sprintTicks++;
    if (s.isSneaking) sneakTicks++;
  }
  const lag: LagSummary =
    lagMin === Infinity ? { min: 0, max: 0, nonZero: 0 } : { min: lagMin, max: lagMax, nonZero: lagNonZero };

  const ixs: number[] = [];
  const iys: number[] = [];
  const izs: number[] = [];
  const iNorms: number[] = [];
  const xs0: number[] = [];
  const xs1: number[] = [];
  const ys0: number[] = [];
  const ys1: number[] = [];
  const zs0: number[] = [];
  const zs1: number[] = [];
  const dxRatios: number[] = [];

  let inXSum = 0;
  let inYSum = 0;
  let stalePairs = 0;
  let mismatchPairs = 0;

  for (let i = 0; i + 1 < n; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    if (!isValidMediumState(s0, medium) || !isValidMediumState(s1, medium) || s1.tick !== s0.tick + 1) continue;
    if (suspect[i] || suspect[i + 1]) {
      stalePairs++;
      continue;
    }
    if (!matchesExpectedInput(s0.input, expected) || !matchesExpectedInput(s1.input, expected)) {
      mismatchPairs++;
      continue;
    }

    const ix = s1.velocity.x - expectedDrag * s0.velocity.x;
    const iy = s1.velocity.y - expectedDrag * s0.velocity.y;
    const iz = s1.velocity.z - expectedDrag * s0.velocity.z;
    ixs.push(ix);
    iys.push(iy);
    izs.push(iz);
    iNorms.push(Math.hypot(ix, iz));

    xs0.push(s0.velocity.x);
    xs1.push(s1.velocity.x);
    ys0.push(s0.velocity.y);
    ys1.push(s1.velocity.y);
    zs0.push(s0.velocity.z);
    zs1.push(s1.velocity.z);

    inXSum += s0.input.x;
    inYSum += s0.input.y;

    const vh1 = Math.hypot(s1.velocity.x, s1.velocity.z);
    if (vh1 >= 0.02) {
      const dh = Math.hypot(s1.location.x - s0.location.x, s1.location.z - s0.location.z);
      dxRatios.push(dh / vh1);
    }
  }

  const count = ixs.length;
  const lastVel = n > 0 ? samples[n - 1].velocity : { x: 0, y: 0, z: 0 };
  return {
    count,
    stalePairs,
    mismatchPairs,
    lag,
    inputMean: {
      x: count > 0 ? inXSum / count : 0,
      y: count > 0 ? inYSum / count : 0,
    },
    ix: summarize(ixs),
    iy: summarize(iys),
    iz: summarize(izs),
    iNorm: summarize(iNorms),
    fitX: fitLinear1D(xs0, xs1),
    fitY: fitLinear1D(ys0, ys1),
    fitZ: fitLinear1D(zs0, zs1),
    endVel: lastVel,
    dxVelRatio: summarize(dxRatios),
    sprintTicks,
    sneakTicks,
  };
}

/**
 * 速度が釣り合った（定常状態に達した）かを判定します（最低 20 tick 以降、直近 10 tick の変化が 0.001 未満）。
 */
export function hasAirInputReachedEquilibrium(samples: AirInputSample[]): boolean {
  if (samples.length < 20) return false;
  const tail = samples.slice(samples.length - 10);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let validSteps = 0;

  for (let i = 0; i < tail.length; i++) {
    const v = tail[i].velocity;
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.z > maxZ) maxZ = v.z;
    if (i > 0 && !isSameLocation(tail[i - 1].location, tail[i].location)) {
      const prev = tail[i - 1].velocity;
      const dv = Math.hypot(v.x - prev.x, v.y - prev.y, v.z - prev.z);
      if (dv >= 0.001) return false;
      validSteps++;
    }
  }
  return (
    validSteps >= 8 &&
    maxX - minX < 0.004 &&
    maxY - minY < 0.004 &&
    maxZ - minZ < 0.004
  );
}
