import { Vector3Utils } from "@minecraft/math";
import {
  BlockRaycastHit,
  BlockRaycastOptions,
  Dimension,
  Player,
  Vector3,
} from "@minecraft/server";
import { getDirectionVector } from "../../lib/addon-utils";
import { computeBlockAabbIntersection } from "./aabb";
import {
  BlockRaycastResult,
  MissedRayScanResult,
  RaycastBlockOptions,
  SafeDistanceRaycastResult,
} from "./types";

const DEFAULT_MIN_RAY_DISTANCE = 1.2;
const DIRECTION_EPSILON = 1e-6;
const DISTANCE_EPSILON = 1e-4;
const MISSED_SCAN_STEP = 0.5;
const MISSED_RETRY_BACKOFF = 1.5;
const MISSED_RETRY_MAX_DISTANCE = 5;

function normalizeDir(dir: Vector3): Vector3 | null {
  const len = Vector3Utils.magnitude(dir);
  if (len <= DIRECTION_EPSILON) return null;
  return Vector3Utils.scale(dir, 1 / len);
}

function isPositionLoaded(dimension: Dimension, pos: Vector3): boolean {
  try {
    const { min, max } = dimension.heightRange;
    if (pos.y < min || pos.y >= max) return false;
    const block = dimension.getBlock({
      x: Math.floor(pos.x),
      y: Math.floor(pos.y),
      z: Math.floor(pos.z),
    });
    return block !== undefined;
  } catch {
    return false;
  }
}

function isPositionAirOrLiquid(dimension: Dimension, pos: Vector3): boolean {
  try {
    const block = dimension.getBlock({
      x: Math.floor(pos.x),
      y: Math.floor(pos.y),
      z: Math.floor(pos.z),
    });
    return block !== undefined && (block.isAir || block.isLiquid);
  } catch {
    return false;
  }
}

function findLoadedBoundary(
  dimension: Dimension,
  rayOrigin: Vector3,
  dir: Vector3,
  loInit: number,
  hiInit: number,
): number {
  let lo = loInit;
  let hi = hiInit;
  for (let iter = 0; iter < 6; iter++) {
    const mid = (lo + hi) * 0.5;
    const midPos = Vector3Utils.add(rayOrigin, Vector3Utils.scale(dir, mid));
    if (isPositionLoaded(dimension, midPos)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * 長距離 getBlockFromRay がシミュレーション距離外等でブロックを取りこぼした／未ロードチャンクに入った場合、
 * 0.5m 刻みで検証し、衝突ブロックが見つかった場合は近距離レイで再捕捉します。
 */
export function scanAlongMissedRay(
  dimension: Dimension,
  rayOrigin: Vector3,
  dir: Vector3,
  maxDist: number,
  rayOptions: Pick<
    BlockRaycastOptions,
    "includeLiquidBlocks" | "includePassableBlocks"
  > = {},
): MissedRayScanResult {
  const includeLiquidBlocks = rayOptions.includeLiquidBlocks ?? false;
  const includePassableBlocks = rayOptions.includePassableBlocks ?? false;
  let lastSafe = 0;

  for (let d = MISSED_SCAN_STEP; d <= maxDist; d += MISSED_SCAN_STEP) {
    const sample = Vector3Utils.add(rayOrigin, Vector3Utils.scale(dir, d));

    if (!isPositionLoaded(dimension, sample)) {
      return { safeDist: findLoadedBoundary(dimension, rayOrigin, dir, lastSafe, d) };
    }

    if (!isPositionAirOrLiquid(dimension, sample)) {
      const retryDist = Math.max(0, d - MISSED_RETRY_BACKOFF);
      const retryOrigin = Vector3Utils.add(
        rayOrigin,
        Vector3Utils.scale(dir, retryDist),
      );
      try {
        const retryHit = dimension.getBlockFromRay(retryOrigin, dir, {
          maxDistance: MISSED_RETRY_MAX_DISTANCE,
          includeLiquidBlocks,
          includePassableBlocks,
        });
        if (retryHit) {
          return { safeDist: d, recoveredHit: retryHit };
        }
      } catch {
        // 無視して続行
      }
      // 草や花などの透過ブロック（includePassableBlocks: false で無視されるもの）は素通りさせる
      lastSafe = d;
      continue;
    }

    lastSafe = d;
  }

  const endSample = Vector3Utils.add(rayOrigin, Vector3Utils.scale(dir, maxDist));
  if (!isPositionLoaded(dimension, endSample)) {
    return {
      safeDist: findLoadedBoundary(dimension, rayOrigin, dir, lastSafe, maxDist),
    };
  }

  return { safeDist: maxDist };
}

function buildResultFromHit(
  origin: Vector3,
  start: Vector3,
  dir: Vector3,
  backOffset: number,
  maxDistance: number,
  hit: BlockRaycastHit,
): BlockRaycastResult | null {
  const aabbHit = computeBlockAabbIntersection(start, dir, hit.block.location);
  const actualDistance = Math.max(0, aabbHit.distance - backOffset);
  if (actualDistance > maxDistance + DISTANCE_EPSILON) {
    return null;
  }
  const clampedDistance = Math.min(maxDistance, actualDistance);
  const point = Vector3Utils.add(
    origin,
    Vector3Utils.scale(dir, clampedDistance),
  );
  const normal = aabbHit.normal ?? getDirectionVector(hit.face);
  return {
    hit,
    point,
    normal,
    distance: clampedDistance,
  };
}

/**
 * 共通レイキャスト（安全到達距離付き）。
 * Bedrock の getBlockFromRay の各種バグ（マンハッタン距離仕様、hit.faceLocation ズレ、
 * 密着トンネリング、短距離 DDA 不発、長距離取りこぼし・未ロードチャンク貫通）を吸収します。
 */
export function raycastBlockWithSafeDistance(
  dimension: Dimension,
  origin: Vector3,
  direction: Vector3,
  options: RaycastBlockOptions,
): SafeDistanceRaycastResult {
  const dir = normalizeDir(direction);
  if (!dir || options.maxDistance <= 0) {
    return { safeDistance: 0, endPoint: { ...origin } };
  }

  const backOffset = options.backOffset ?? 0;
  const minRayDistance = options.minRayDistance ?? DEFAULT_MIN_RAY_DISTANCE;
  const includeLiquidBlocks = options.includeLiquidBlocks ?? false;
  const includePassableBlocks = options.includePassableBlocks ?? false;

  const start =
    backOffset > 0
      ? Vector3Utils.subtract(origin, Vector3Utils.scale(dir, backOffset))
      : origin;

  // マンハッタン距離仕様により斜め方向で短く打ち切られないよう √3 倍（切り上げ）で照射する
  const engineMaxDistance = Math.ceil(
    Math.max(options.maxDistance + backOffset, minRayDistance) * Math.sqrt(3),
  );

  let hit: BlockRaycastHit | undefined;
  try {
    hit = dimension.getBlockFromRay(start, dir, {
      maxDistance: engineMaxDistance,
      includeLiquidBlocks,
      includePassableBlocks,
    });
  } catch {
    hit = undefined;
  }

  if (hit) {
    const result = buildResultFromHit(
      origin,
      start,
      dir,
      backOffset,
      options.maxDistance,
      hit,
    );
    if (result) {
      return {
        result,
        safeDistance: result.distance,
        endPoint: result.point,
      };
    }
  }

  if (options.scanMissed) {
    const scan = scanAlongMissedRay(dimension, origin, dir, options.maxDistance, {
      includeLiquidBlocks,
      includePassableBlocks,
    });
    if (scan.recoveredHit) {
      const recoveredResult = buildResultFromHit(
        origin,
        origin,
        dir,
        0,
        options.maxDistance,
        scan.recoveredHit,
      );
      if (recoveredResult) {
        return {
          result: recoveredResult,
          safeDistance: recoveredResult.distance,
          endPoint: recoveredResult.point,
        };
      }
    }
    return {
      safeDistance: scan.safeDist,
      endPoint: Vector3Utils.add(origin, Vector3Utils.scale(dir, scan.safeDist)),
    };
  }

  return {
    safeDistance: options.maxDistance,
    endPoint: Vector3Utils.add(
      origin,
      Vector3Utils.scale(dir, options.maxDistance),
    ),
  };
}

/**
 * 共通ブロックレイキャスト。ヒットしなかった場合は null を返します。
 */
export function raycastBlock(
  dimension: Dimension,
  origin: Vector3,
  direction: Vector3,
  options: RaycastBlockOptions,
): BlockRaycastResult | null {
  return raycastBlockWithSafeDistance(dimension, origin, direction, options).result ?? null;
}

/**
 * プレイヤーの目線（getHeadLocation）から視線方向へブロックレイキャストを実行します。
 */
export function raycastBlockFromView(
  player: Player,
  options: RaycastBlockOptions,
): BlockRaycastResult | null {
  try {
    return raycastBlock(
      player.dimension,
      player.getHeadLocation(),
      player.getViewDirection(),
      options,
    );
  } catch {
    return null;
  }
}

/**
 * 座標を法線方向へ微小距離押し出します（跳弾始点のめり込み防止用）。
 */
export function pushAlongNormal(
  point: Vector3,
  normal: Vector3,
  epsilon: number,
): Vector3 {
  return Vector3Utils.add(point, Vector3Utils.scale(normal, epsilon));
}
