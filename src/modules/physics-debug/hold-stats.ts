import type { Vector3 } from "@minecraft/server";
import { AxisStats, axisStats } from "./jitter-stats";

/** 点保持の計測の 1 tick 分 */
export interface HoldSample {
  tick: number;
  location: Vector3;
  velocity: Vector3;
  impulse: Vector3;
  isOnGround: boolean;
  isInWater: boolean;
}

export interface HoldReport {
  /** 目標との距離が SETTLE_DISTANCE 未満になった最初の tick。届かなければ null */
  settleTick: number | null;
  /** 統計を取り始めた tick（settleTick + SETTLE_MARGIN_TICKS。届かなければ後半の最初） */
  statsFromTick: number;
  /** 統計に使った tick 数 */
  sampleCount: number;
  /** 位置の誤差（目標 − 位置）。mean が止まった位置のずれ（正 = 目標より下） */
  error: { x: AxisStats; y: AxisStats; z: AxisStats };
  /** 誤差の y の絶対値の最大 */
  maxAbsErrorY: number;
  /** 速度の y */
  velocityY: AxisStats;
  /** 加えたインパルスの y の平均（止まっているときの重力の打ち消し量の実測） */
  impulseYMean: number;
  /**
   * 速度の読み取りと実際の移動が GHOST_DIFF 以上食い違った tick の数。
   * 位置の更新の欠けや、クライアントの tick が飛んだときの飛びを数える。
   */
  mismatchTicks: number;
  groundTicks: number;
  waterTicks: number;
}

/** 目標に届いたとみなす距離 (blocks) */
export const SETTLE_DISTANCE = 0.05;
/** 目標に届いてから、近づく動きが収まるまで統計から外す tick 数 */
export const SETTLE_MARGIN_TICKS = 20;
/** 速度の読み取りと実際の移動の食い違いとみなす差 (blocks/tick) */
const GHOST_DIFF = 0.01;

/**
 * 点保持の計測サンプル列から統計を計算します（純粋関数）。
 */
export function computeHoldReport(
  samples: HoldSample[],
  target: Vector3,
): HoldReport {
  const dist = (s: HoldSample) =>
    Math.hypot(
      target.x - s.location.x,
      target.y - s.location.y,
      target.z - s.location.z,
    );
  const settleIndex = samples.findIndex((s) => dist(s) < SETTLE_DISTANCE);
  const from =
    settleIndex >= 0 && settleIndex + SETTLE_MARGIN_TICKS < samples.length
      ? settleIndex + SETTLE_MARGIN_TICKS
      : Math.floor(samples.length / 2);
  const used = samples.slice(from);

  const ex = used.map((s) => target.x - s.location.x);
  const ey = used.map((s) => target.y - s.location.y);
  const ez = used.map((s) => target.z - s.location.z);

  let mismatchTicks = 0;
  for (let k = Math.max(1, from); k < samples.length; k++) {
    const dy = samples[k].location.y - samples[k - 1].location.y;
    if (Math.abs(dy - samples[k].velocity.y) >= GHOST_DIFF) mismatchTicks++;
  }

  const n = Math.max(1, used.length);
  return {
    settleTick: settleIndex >= 0 ? samples[settleIndex].tick : null,
    statsFromTick: samples[from]?.tick ?? 0,
    sampleCount: used.length,
    error: { x: axisStats(ex), y: axisStats(ey), z: axisStats(ez) },
    maxAbsErrorY: ey.length ? Math.max(...ey.map(Math.abs)) : 0,
    velocityY: axisStats(used.map((s) => s.velocity.y)),
    impulseYMean: used.reduce((a, s) => a + s.impulse.y, 0) / n,
    mismatchTicks,
    groundTicks: used.filter((s) => s.isOnGround).length,
    waterTicks: used.filter((s) => s.isInWater).length,
  };
}
