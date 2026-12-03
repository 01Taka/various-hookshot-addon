import type { Vector3 } from "@minecraft/server";

/**
 * 1 tick 分の計測サンプル。
 * velocity はインパルスを加える直前に読んだ速度（= 前 tick の制御結果）。
 */
export interface JitterSample {
  tick: number;
  location: Vector3;
  velocity: Vector3;
  impulse: Vector3;
  isOnGround: boolean;
  isInWater: boolean;
}

export interface AxisStats {
  mean: number;
  /** 標準偏差 */
  std: number;
  /** 振れ幅（最大 - 最小） */
  peakToPeak: number;
  /** 平均まわりで符号が反転した回数（振動の指標） */
  signFlips: number;
  /** signFlips から推定した振動周期 (tick)。反転が2回未満なら null */
  periodTicks: number | null;
}

export interface JitterReport {
  sampleCount: number;
  velocity: { x: AxisStats; y: AxisStats; z: AxisStats };
  /** |v| の平均と最大 */
  speedMean: number;
  speedMax: number;
  /** 位置の振れ幅（最大 - 最小） */
  positionPeakToPeak: Vector3;
  /** 最初と最後の位置の差（ゆっくりしたずれ） */
  positionDrift: Vector3;
  /**
   * 読み取った速度から予想される移動量（2 サンプル目以降の速度の合計）。
   * positionDrift と大きく違えば、getVelocity() が実際の移動を表していない。
   */
  velocityIntegral: Vector3;
  /** 加えたインパルスの大きさの平均 */
  impulseMean: number;
  groundTicks: number;
  waterTicks: number;
}

export function axisStats(values: number[]): AxisStats {
  const n = values.length;
  if (n === 0) {
    return { mean: 0, std: 0, peakToPeak: 0, signFlips: 0, periodTicks: null };
  }
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / n;
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }

  // ごく小さい揺れでの反転は数えない（数値ノイズ対策）
  const threshold = 1e-4;
  let signFlips = 0;
  let prevSign = 0;
  for (const v of values) {
    const d = v - mean;
    if (Math.abs(d) < threshold) continue;
    const sign = d > 0 ? 1 : -1;
    if (prevSign !== 0 && sign !== prevSign) signFlips++;
    prevSign = sign;
  }

  return {
    mean,
    std: Math.sqrt(variance),
    peakToPeak: max - min,
    signFlips,
    // 1 周期で符号反転は 2 回
    periodTicks: signFlips >= 2 ? (2 * n) / signFlips : null,
  };
}

function range(values: number[]): number {
  return values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);
}

/**
 * 計測サンプル列からジッターの統計を計算します（純粋関数）。
 */
export function computeJitterReport(samples: JitterSample[]): JitterReport {
  const vx = samples.map((s) => s.velocity.x);
  const vy = samples.map((s) => s.velocity.y);
  const vz = samples.map((s) => s.velocity.z);
  const speeds = samples.map((s) =>
    Math.hypot(s.velocity.x, s.velocity.y, s.velocity.z),
  );
  const impulses = samples.map((s) =>
    Math.hypot(s.impulse.x, s.impulse.y, s.impulse.z),
  );
  const first = samples[0]?.location ?? { x: 0, y: 0, z: 0 };
  const last = samples[samples.length - 1]?.location ?? first;
  const n = Math.max(1, samples.length);

  return {
    sampleCount: samples.length,
    velocity: { x: axisStats(vx), y: axisStats(vy), z: axisStats(vz) },
    speedMean: speeds.reduce((a, b) => a + b, 0) / n,
    speedMax: speeds.length ? Math.max(...speeds) : 0,
    positionPeakToPeak: {
      x: range(samples.map((s) => s.location.x)),
      y: range(samples.map((s) => s.location.y)),
      z: range(samples.map((s) => s.location.z)),
    },
    positionDrift: {
      x: last.x - first.x,
      y: last.y - first.y,
      z: last.z - first.z,
    },
    // サンプル k の位置は、サンプル k の速度で動いた結果（読み取りは移動後）とみなす
    velocityIntegral: samples.slice(1).reduce(
      (a, s) => ({
        x: a.x + s.velocity.x,
        y: a.y + s.velocity.y,
        z: a.z + s.velocity.z,
      }),
      { x: 0, y: 0, z: 0 },
    ),
    impulseMean: impulses.reduce((a, b) => a + b, 0) / n,
    groundTicks: samples.filter((s) => s.isOnGround).length,
    waterTicks: samples.filter((s) => s.isInWater).length,
  };
}
