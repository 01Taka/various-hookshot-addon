import type { Vector3 } from "@minecraft/server";
import { STALE_READING_MIN_SPEED, STALE_READING_MODEL } from "../correction.constants";
import { STALE_PREDICT_MAX_TICKS } from "../tuning.constants";
import { add, length } from "./vec";

/**
 * 古い読み取りの予測（純粋関数）。HoldController・hover-precise と同じ考え方を、システムで 1 回だけやる。
 *
 * サーバーがクライアントの位置を受け取れなかった tick は、位置がまったく変わらず、速度も前と同じ値が読める。
 * そのまま補正すると同じ補正を 2 回かけて揺れるので、前の tick に狙った速度を今の速度、それで動いたとした位置を
 * 今の位置とみなす（続けて maxTicks まで）。接地中は縦を予測しない（サーバーが接地中も縦の速度を 0 以外で
 * 報告することがあるため。HoldController と同じ）。
 */

export interface MotionPredictState {
  /** 前の tick の生の位置 */
  rawLocation: Vector3;
  /** 前の tick に使った位置（予測込み） */
  position: Vector3;
  /** 前の tick に狙った次の速度（介入しなかった tick は null） */
  nextVelocity: Vector3 | null;
  /** 続けて予測を使った tick 数 */
  predictTicks: number;
}

export interface RawReading {
  location: Vector3;
  velocity: Vector3;
  onGround: boolean;
}

export interface PredictedReading {
  position: Vector3;
  velocity: Vector3;
  predicted: boolean;
}

function sameLocation(a: Vector3, b: Vector3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

/**
 * model が "skip" のとき：古い読み取りなら、位置・速度は読んだまま（クライアントが進めていない）で predicted だけ立てる。
 * まだ効いていないインパルスは MotionCore が覚えていて、solver が引く（snapshot.pendingImpulse）。
 */
export function predictReading(
  raw: RawReading,
  last: MotionPredictState | null,
  maxTicks = STALE_PREDICT_MAX_TICKS,
  model: "skip" | "show" = STALE_READING_MODEL,
): PredictedReading {
  if (
    model === "skip" &&
    last &&
    sameLocation(last.rawLocation, raw.location) &&
    length(raw.velocity) > STALE_READING_MIN_SPEED &&
    last.predictTicks < maxTicks
  ) {
    return { position: { ...raw.location }, velocity: { ...raw.velocity }, predicted: true };
  }
  if (
    model === "show" &&
    last &&
    last.nextVelocity &&
    sameLocation(last.rawLocation, raw.location) &&
    length(raw.velocity) > STALE_READING_MIN_SPEED &&
    last.predictTicks < maxTicks
  ) {
    const v = last.nextVelocity;
    const velocity = raw.onGround ? { x: v.x, y: raw.velocity.y, z: v.z } : { ...v };
    const moved = add(last.position, v);
    const position = raw.onGround ? { x: moved.x, y: raw.location.y, z: moved.z } : moved;
    return { position, velocity, predicted: true };
  }
  return { position: { ...raw.location }, velocity: { ...raw.velocity }, predicted: false };
}

/** この tick の結果から、次の tick の予測の状態を作る */
export function nextPredictState(
  raw: RawReading,
  reading: PredictedReading,
  nextVelocity: Vector3 | null,
  last: MotionPredictState | null,
): MotionPredictState {
  return {
    rawLocation: { ...raw.location },
    position: { ...reading.position },
    nextVelocity: nextVelocity ? { ...nextVelocity } : null,
    predictTicks: reading.predicted ? (last?.predictTicks ?? 0) + 1 : 0,
  };
}
