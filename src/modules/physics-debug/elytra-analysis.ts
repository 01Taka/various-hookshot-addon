import type { Vector3 } from "@minecraft/server";

/**
 * エリトラ滑空中（player.isGliding === true）の空気抵抗・速度変化を解析するモジュール。
 *
 * 通常の空中落下（水平 0.91、縦 0.98·(v − 0.08)）と異なり、滑空時は視点のピッチ角
 * （Minecraft では上向きが負、下向きが正）に応じて揚力・誘導抗力・空気抵抗が変化する。
 * ここでは連続する有効な滑空 tick の組 (s0, s1) から以下を算出する：
 * - speedRatio = |v'| / |v|（3D 速さの保持率）
 * - vhRatio    = vh' / vh（水平速さの保持率）
 * - dragPar    = 1 + dot(v' - v, v̂) / |v|（速度方向成分の保持率）
 * - dragNoG    = 1 + dot(v' - v + (0, g, 0), v̂) / |v|（重力 g=0.08 を除いた速度方向の抵抗率）
 * - aPerp      = |dv - aPar·v̂|（速度に垂直な加速度の大きさ：揚力＋重力の法線成分）
 */

const MIN_SPEED = 0.05;
const MIN_HORIZ_SPEED = 0.03;
const VANILLA_GRAVITY = 0.08;

export type AxisName = "x" | "y" | "z";

export interface GlideImpulse {
  /** インパルス方向の単位ベクトル */
  dir: Vector3;
  amount: number;
  /** 表示用ラベル（x, y, z, fwd, upv など） */
  label?: string;
}

export interface GlideSample {
  tick: number;
  location: Vector3;
  velocity: Vector3;
  /** 視点のピッチ角（度）。Minecraft 仕様：上向きが負、下向きが正 */
  pitch: number;
  yaw: number;
  isGliding: boolean;
  isOnGround: boolean;
  isInWater: boolean;
  isFlying: boolean;
  /** この tick の記録後に加えたインパルス（なければ null / undefined） */
  impulse?: GlideImpulse | null;
  /** motionSystem.getLagLevel(player) で取得したラグ段階 (0〜4) */
  lagLevel?: number;
}

export interface LagSummary {
  min: number;
  max: number;
  /** lagLevel > 0 だったサンプル数 */
  nonZero: number;
}

export interface GlidePair {
  tick: number;
  pitchMid: number;
  speed0: number;
  speed1: number;
  vh0: number;
  vh1: number;
  speedRatio: number;
  vhRatio: number | null;
  vyDelta: number;
  dragPar: number;
  dragNoG: number;
  aPerp: number;
}

export interface RangeStats {
  count: number;
  mean: number;
  min: number;
  max: number;
}

export interface GlideBucketStats {
  label: string;
  count: number;
  avgPitch: number;
  avgSpeed: number;
  speedRatio: RangeStats;
  vhRatio: RangeStats | null;
  dragPar: RangeStats;
  dragNoG: RangeStats;
  avgVyDelta: number;
  avgAPerp: number;
}

export interface GlideReport {
  totalSamples: number;
  validPairs: number;
  stalePairs: number;
  skippedNonGlide: number;
  skippedLowSpeed: number;
  lag: LagSummary;
  /** 移動量 |loc' - loc| と 速度 |v'| の比（getVelocity() の信頼性確認用） */
  dxVelRatio: RangeStats | null;
  overall: GlideBucketStats | null;
  buckets: GlideBucketStats[];
  pairs: GlidePair[];
}

interface PitchBucketDef {
  label: string;
  match: (pitch: number) => boolean;
}

const PITCH_BUCKETS: PitchBucketDef[] = [
  { label: "急上昇(<-30°)", match: (p) => p < -30 },
  { label: "緩上昇(-30~-5°)", match: (p) => p >= -30 && p < -5 },
  { label: "水平(-5~+5°)", match: (p) => p >= -5 && p <= 5 },
  { label: "緩降下(+5~+30°)", match: (p) => p > 5 && p <= 30 },
  { label: "急降下(>+30°)", match: (p) => p > 30 },
];

function hypot2(x: number, z: number): number {
  return Math.hypot(x, z);
}

function hypot3(v: Vector3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function isSameLocation(a: Vector3, b: Vector3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

/**
 * gravity-pairs.ts と同じく、位置更新が届かなかった tick とその前後 1 tick を疑わしい組として除外する。
 */
export function buildSuspectMask(samples: GlideSample[]): boolean[] {
  const n = samples.length;
  const stale = samples.map(
    (s, k) => k > 0 && isSameLocation(samples[k - 1].location, s.location),
  );
  return samples.map(
    (_, k) => stale[k] || (k > 0 && stale[k - 1]) || (k + 1 < n && stale[k + 1]),
  );
}

export function countStaleTicks(samples: GlideSample[]): number {
  let n = 0;
  for (let k = 1; k < samples.length; k++) {
    if (isSameLocation(samples[k - 1].location, samples[k].location)) n++;
  }
  return n;
}

export function summarizeLag(samples: GlideSample[]): LagSummary {
  let min = Infinity;
  let max = -Infinity;
  let nonZero = 0;
  for (const s of samples) {
    if (s.lagLevel === undefined) continue;
    if (s.lagLevel < min) min = s.lagLevel;
    if (s.lagLevel > max) max = s.lagLevel;
    if (s.lagLevel > 0) nonZero++;
  }
  if (min === Infinity) return { min: 0, max: 0, nonZero: 0 };
  return { min, max, nonZero };
}

export function isValidGlideState(s: GlideSample): boolean {
  return s.isGliding && !s.isOnGround && !s.isInWater && !s.isFlying;
}

function summarizeRange(values: number[]): RangeStats | null {
  if (values.length === 0) return null;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return {
    count: values.length,
    mean: sum / values.length,
    min,
    max,
  };
}

function summarizeBucket(label: string, pairs: GlidePair[]): GlideBucketStats | null {
  if (pairs.length === 0) return null;
  const count = pairs.length;
  let pitchSum = 0;
  let speedSum = 0;
  let vyDeltaSum = 0;
  let aPerpSum = 0;
  const speedRatios: number[] = [];
  const vhRatios: number[] = [];
  const dragPars: number[] = [];
  const dragNoGs: number[] = [];

  for (const p of pairs) {
    pitchSum += p.pitchMid;
    speedSum += p.speed0;
    vyDeltaSum += p.vyDelta;
    aPerpSum += p.aPerp;
    speedRatios.push(p.speedRatio);
    if (p.vhRatio !== null) vhRatios.push(p.vhRatio);
    dragPars.push(p.dragPar);
    dragNoGs.push(p.dragNoG);
  }

  return {
    label,
    count,
    avgPitch: pitchSum / count,
    avgSpeed: speedSum / count,
    speedRatio: summarizeRange(speedRatios)!,
    vhRatio: summarizeRange(vhRatios),
    dragPar: summarizeRange(dragPars)!,
    dragNoG: summarizeRange(dragNoGs)!,
    avgVyDelta: vyDeltaSum / count,
    avgAPerp: aPerpSum / count,
  };
}

/**
 * 記録した滑空サンプル列から、空気抵抗・速度保持率の統計を計算します。
 */
export function analyzeGlideSamples(samples: GlideSample[]): GlideReport {
  const pairs: GlidePair[] = [];
  const dxVelRatios: number[] = [];
  const suspect = buildSuspectMask(samples);
  let stalePairs = 0;
  let skippedNonGlide = 0;
  let skippedLowSpeed = 0;

  for (let i = 0; i + 1 < samples.length; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];

    if (!isValidGlideState(s0) || !isValidGlideState(s1)) {
      skippedNonGlide++;
      continue;
    }
    if (s0.impulse) {
      continue;
    }
    if (s1.tick !== s0.tick + 1) {
      skippedNonGlide++;
      continue;
    }

    const speed0 = hypot3(s0.velocity);
    if (speed0 < MIN_SPEED) {
      skippedLowSpeed++;
      continue;
    }

    if (suspect[i] || suspect[i + 1]) {
      stalePairs++;
      continue;
    }

    const speed1 = hypot3(s1.velocity);
    if (speed1 >= MIN_SPEED) {
      const dx = Math.hypot(
        s1.location.x - s0.location.x,
        s1.location.y - s0.location.y,
        s1.location.z - s0.location.z,
      );
      dxVelRatios.push(dx / speed1);
    }
    const vh0 = hypot2(s0.velocity.x, s0.velocity.z);
    const vh1 = hypot2(s1.velocity.x, s1.velocity.z);

    const vHat: Vector3 = {
      x: s0.velocity.x / speed0,
      y: s0.velocity.y / speed0,
      z: s0.velocity.z / speed0,
    };
    const dv: Vector3 = {
      x: s1.velocity.x - s0.velocity.x,
      y: s1.velocity.y - s0.velocity.y,
      z: s1.velocity.z - s0.velocity.z,
    };

    const aPar = dot(dv, vHat);
    const perpVec: Vector3 = {
      x: dv.x - aPar * vHat.x,
      y: dv.y - aPar * vHat.y,
      z: dv.z - aPar * vHat.z,
    };
    const aPerp = hypot3(perpVec);

    const dvNoG: Vector3 = {
      x: dv.x,
      y: dv.y + VANILLA_GRAVITY,
      z: dv.z,
    };
    const aParNoG = dot(dvNoG, vHat);

    pairs.push({
      tick: s0.tick,
      pitchMid: (s0.pitch + s1.pitch) * 0.5,
      speed0,
      speed1,
      vh0,
      vh1,
      speedRatio: speed1 / speed0,
      vhRatio: vh0 >= MIN_HORIZ_SPEED ? vh1 / vh0 : null,
      vyDelta: dv.y,
      dragPar: 1 + aPar / speed0,
      dragNoG: 1 + aParNoG / speed0,
      aPerp,
    });
  }

  const overall = summarizeBucket("全体", pairs);
  const buckets: GlideBucketStats[] = [];
  for (const def of PITCH_BUCKETS) {
    const matched = pairs.filter((p) => def.match(p.pitchMid));
    const stats = summarizeBucket(def.label, matched);
    if (stats) buckets.push(stats);
  }

  return {
    totalSamples: samples.length,
    validPairs: pairs.length,
    stalePairs,
    skippedNonGlide,
    skippedLowSpeed,
    lag: summarizeLag(samples),
    dxVelRatio: summarizeRange(dxVelRatios),
    overall,
    buckets,
    pairs,
  };
}

const MIN_AXIS_SPEED = 0.02;

export interface LinearFit1D {
  count: number;
  /** v' = a·v + b の傾き a（純粋な抗力） */
  a: number;
  /** v' = a·v + b の切片 b（重力＋揚力など定数項） */
  b: number;
  /** 残差の二乗平均平方根 */
  rms: number;
  /** 最大残差の絶対値 */
  maxErr: number;
}

export interface AxisKickReport {
  dir: Vector3;
  lag: LagSummary;
  /** インパルスなしの tick から求めた対象方向成分の保持率 v'/v */
  axisDrag: RangeStats | null;
  /** インパルスなしの tick の 1 次近似 v' = a·v + b */
  linearFit: LinearFit1D | null;
  /** 次 tick の速度変化 (v' - v) / I（抗力補正なし） */
  nextRawEff: RangeStats | null;
  /** 次 tick の (v' - axisDrag·v) / I（単純比の抗力補正） */
  nextAdjustedEff: RangeStats | null;
  /** 次 tick の (v' - (a·v + b)) / I（1 次近似によるオフセット除去後の効き） */
  nextLinearEff: RangeStats | null;
  /** キック 2 tick 後の残差 (v2 - (a·v1 + b)) / I（2 tick 遅れの有無確認用） */
  next2LinearEff: RangeStats | null;
  kickCount: number;
  staleKicks: number;
}

export function fitLinear1D(xs: number[], ys: number[]): LinearFit1D | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;

  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
  }
  const mx = sx / n;
  const my = sy / n;

  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    sxx += dx * dx;
    sxy += dx * (ys[i] - my);
  }
  if (sxx < 1e-10) return null;

  const a = sxy / sxx;
  const b = my - a * mx;
  let sqErr = 0;
  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    const err = Math.abs(ys[i] - (a * xs[i] + b));
    sqErr += err * err;
    if (err > maxErr) maxErr = err;
  }

  return {
    count: n,
    a,
    b,
    rms: Math.sqrt(sqErr / n),
    maxErr,
  };
}

/**
 * インパルスを加えた滑空サンプル列から、指定方向ベクトル（単位ベクトル）成分の抗力 (v'/v, 1次近似) とインパルスの効きを解析します。
 */
export function analyzeDirectionalKick(samples: GlideSample[], dir: Vector3): AxisKickReport {
  const suspect = buildSuspectMask(samples);
  const dragRatios: number[] = [];
  const xs: number[] = [];
  const ys: number[] = [];

  for (let i = 0; i + 1 < samples.length; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    // キック直後の tick だけでなく、2 tick 遅れの影響を避けるためキック翌 tick の組も除外する
    if (s0.impulse || (i > 0 && samples[i - 1].impulse)) continue;
    if (!isValidGlideState(s0) || !isValidGlideState(s1)) continue;
    if (s1.tick !== s0.tick + 1) continue;
    if (suspect[i] || suspect[i + 1]) continue;

    const v0 = dot(s0.velocity, dir);
    const v1 = dot(s1.velocity, dir);
    xs.push(v0);
    ys.push(v1);
    if (Math.abs(v0) >= MIN_AXIS_SPEED) {
      dragRatios.push(v1 / v0);
    }
  }

  const axisDrag = summarizeRange(dragRatios);
  const linearFit = fitLinear1D(xs, ys);
  const nextRawEffs: number[] = [];
  const nextAdjustedEffs: number[] = [];
  const nextLinearEffs: number[] = [];
  const next2LinearEffs: number[] = [];
  let kickCount = 0;
  let staleKicks = 0;

  for (let i = 0; i + 1 < samples.length; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    if (!s0.impulse) continue;
    if (!isValidGlideState(s0) || !isValidGlideState(s1)) continue;
    if (s1.tick !== s0.tick + 1) continue;

    kickCount++;
    const imp = s0.impulse;

    if (suspect[i] || suspect[i + 1]) {
      staleKicks++;
      continue;
    }

    const v0 = dot(s0.velocity, dir);
    const v1 = dot(s1.velocity, dir);
    nextRawEffs.push((v1 - v0) / imp.amount);
    if (axisDrag) {
      nextAdjustedEffs.push((v1 - axisDrag.mean * v0) / imp.amount);
    }
    if (linearFit) {
      nextLinearEffs.push((v1 - (linearFit.a * v0 + linearFit.b)) / imp.amount);
      if (i + 2 < samples.length) {
        const s2 = samples[i + 2];
        if (
          isValidGlideState(s2) &&
          s2.tick === s1.tick + 1 &&
          !s1.impulse &&
          !suspect[i + 2]
        ) {
          const v2 = dot(s2.velocity, dir);
          next2LinearEffs.push((v2 - (linearFit.a * v1 + linearFit.b)) / imp.amount);
        }
      }
    }
  }

  return {
    dir,
    lag: summarizeLag(samples),
    axisDrag,
    linearFit,
    nextRawEff: summarizeRange(nextRawEffs),
    nextAdjustedEff: summarizeRange(nextAdjustedEffs),
    nextLinearEff: summarizeRange(nextLinearEffs),
    next2LinearEff: summarizeRange(next2LinearEffs),
    kickCount,
    staleKicks,
  };
}

export interface ContinuousAxisReport {
  axis: AxisName;
  amount: number;
  lag: LagSummary;
  linearFit: LinearFit1D | null;
  endV: number;
  count: number;
}

/**
 * 毎 tick 連続で一定インパルスを加えたサンプル列から、1 次近似 v' = a·v + b を求めます。
 */
export function analyzeContinuousAxis(
  samples: GlideSample[],
  axis: AxisName,
  amount: number,
): ContinuousAxisReport {
  const suspect = buildSuspectMask(samples);
  const xs: number[] = [];
  const ys: number[] = [];
  let lastV = 0;

  for (let i = 0; i + 1 < samples.length; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    if (!s0.impulse) continue;
    if (!isValidGlideState(s0) || !isValidGlideState(s1)) continue;
    if (s1.tick !== s0.tick + 1) continue;
    if (suspect[i] || suspect[i + 1]) continue;

    xs.push(s0.velocity[axis]);
    ys.push(s1.velocity[axis]);
    lastV = s1.velocity[axis];
  }

  return {
    axis,
    amount,
    lag: summarizeLag(samples),
    linearFit: fitLinear1D(xs, ys),
    endV: lastV,
    count: xs.length,
  };
}

export interface ProbeTransitionReport {
  count: number;
  lag: LagSummary;
  startVh: number;
  endVh: number;
  startVy: number;
  endVy: number;
  avgDvh: number;
  avgDvy: number;
  dxVelRatio: RangeStats | null;
}

/**
 * 初期 (vh, vy) 振りプローブ用：1 tick あたりの平均 dvh・dvy と始終の速度をまとめます。
 */
export function analyzeProbeTransitions(samples: GlideSample[]): ProbeTransitionReport {
  const suspect = buildSuspectMask(samples);
  let dvhSum = 0;
  let dvySum = 0;
  let count = 0;
  const dxVelRatios: number[] = [];
  let firstValid: GlideSample | null = null;
  let lastValid: GlideSample | null = null;

  for (let i = 0; i + 1 < samples.length; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    if (!isValidGlideState(s0) || !isValidGlideState(s1)) continue;
    if (s1.tick !== s0.tick + 1) continue;
    if (suspect[i] || suspect[i + 1]) continue;

    if (!firstValid) firstValid = s0;
    lastValid = s1;

    const vh0 = hypot2(s0.velocity.x, s0.velocity.z);
    const vh1 = hypot2(s1.velocity.x, s1.velocity.z);
    dvhSum += vh1 - vh0;
    dvySum += s1.velocity.y - s0.velocity.y;
    count++;

    const spd1 = hypot3(s1.velocity);
    if (spd1 >= MIN_SPEED) {
      const dx = Math.hypot(
        s1.location.x - s0.location.x,
        s1.location.y - s0.location.y,
        s1.location.z - s0.location.z,
      );
      dxVelRatios.push(dx / spd1);
    }
  }

  return {
    count,
    lag: summarizeLag(samples),
    startVh: firstValid ? hypot2(firstValid.velocity.x, firstValid.velocity.z) : 0,
    endVh: lastValid ? hypot2(lastValid.velocity.x, lastValid.velocity.z) : 0,
    startVy: firstValid ? firstValid.velocity.y : 0,
    endVy: lastValid ? lastValid.velocity.y : 0,
    avgDvh: count > 0 ? dvhSum / count : 0,
    avgDvy: count > 0 ? dvySum / count : 0,
    dxVelRatio: summarizeRange(dxVelRatios),
  };
}

export interface EquilibriumSummary {
  reached: boolean;
  ticks: number;
  /** 計測開始時の 3D 速さ */
  startSpeed: number;
  /** 終端（直近区間の平均）水平速さ・縦速度・3D 速さ */
  endVh: number;
  endVy: number;
  endSpeed: number;
  /** 直近区間の 1 tick あたりの平均速度変化の大きさ */
  endDelta: number;
}

const EQ_MIN_SAMPLES = 30;
const EQ_WINDOW = 10;
const EQ_STEP_EPS = 0.002;
const EQ_SPAN_EPS = 0.015;

interface WindowMetrics {
  meanVh: number;
  meanVy: number;
  meanSpeed: number;
  meanDelta: number;
  stable: boolean;
}

function evaluateWindow(windowSamples: GlideSample[]): WindowMetrics {
  let vhSum = 0;
  let vySum = 0;
  let spdSum = 0;
  for (const s of windowSamples) {
    vhSum += hypot2(s.velocity.x, s.velocity.z);
    vySum += s.velocity.y;
    spdSum += hypot3(s.velocity);
  }

  let deltaSum = 0;
  let maxStepDelta = 0;
  let stepCount = 0;
  for (let i = 1; i < windowSamples.length; i++) {
    const a = windowSamples[i - 1];
    const b = windowSamples[i];
    if (isSameLocation(a.location, b.location)) continue;
    const d = Math.hypot(
      b.velocity.x - a.velocity.x,
      b.velocity.y - a.velocity.y,
      b.velocity.z - a.velocity.z,
    );
    deltaSum += d;
    if (d > maxStepDelta) maxStepDelta = d;
    stepCount++;
  }

  const n = windowSamples.length;
  const firstV = windowSamples[0].velocity;
  const lastV = windowSamples[n - 1].velocity;
  const spanSpeed = Math.abs(hypot3(lastV) - hypot3(firstV));
  const spanVh = Math.abs(hypot2(lastV.x, lastV.z) - hypot2(firstV.x, firstV.z));
  const spanVy = Math.abs(lastV.y - firstV.y);

  const stable =
    stepCount >= EQ_WINDOW - 2 &&
    maxStepDelta < EQ_STEP_EPS &&
    spanSpeed < EQ_SPAN_EPS &&
    spanVh < EQ_SPAN_EPS &&
    spanVy < EQ_SPAN_EPS;

  return {
    meanVh: vhSum / n,
    meanVy: vySum / n,
    meanSpeed: spdSum / n,
    meanDelta: stepCount > 0 ? deltaSum / stepCount : 0,
    stable,
  };
}

/**
 * 滑空サンプル列の末尾で、連続する 2 つの 10-tick 窓がともに安定かつ平均差が小さい場合に釣り合いと判定します。
 */
export function checkEquilibrium(samples: GlideSample[]): EquilibriumSummary | null {
  const valid = samples.filter((s) => isValidGlideState(s));
  if (valid.length < 2) return null;

  const startSpeed = hypot3(valid[0].velocity);
  const tail = evaluateWindow(valid.slice(Math.max(0, valid.length - EQ_WINDOW)));

  let reached = false;
  if (valid.length >= EQ_MIN_SAMPLES && tail.stable) {
    const prevTail = evaluateWindow(
      valid.slice(valid.length - EQ_WINDOW * 2, valid.length - EQ_WINDOW),
    );
    if (
      prevTail.stable &&
      Math.abs(tail.meanSpeed - prevTail.meanSpeed) < EQ_SPAN_EPS &&
      Math.abs(tail.meanVh - prevTail.meanVh) < EQ_SPAN_EPS &&
      Math.abs(tail.meanVy - prevTail.meanVy) < EQ_SPAN_EPS
    ) {
      reached = true;
    }
  }

  return {
    reached,
    ticks: valid.length,
    startSpeed,
    endVh: tail.meanVh,
    endVy: tail.meanVy,
    endSpeed: tail.meanSpeed,
    endDelta: tail.meanDelta,
  };
}
