import { Vector3Utils } from "@minecraft/math";
import { BlockRaycastHit, Dimension, Player, Vector3 } from "@minecraft/server";
import {
  getDirectionVector,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "addon-utils";
import { HookshotContext } from "../../types";
import { REDSTONE_RAY_EPSILON } from "./config";
import {
  appendRedstoneDebugSegmentLog,
  saveRedstoneDebugSnapshot,
  updateRedstoneDebugWaypoints,
} from "./debug";
import {
  computeBlockAabbIntersection,
  reflectDirection,
} from "./math";
import {
  REDSTONE_HOOKSHOT_ID,
  RedstoneHookshotDefinition,
  RedstoneHookshotState,
} from "./type";

export interface RedstoneSegmentTraceResult {
  hitPos: Vector3;
  segmentLength: number;
  nextBounce?: {
    origin: Vector3;
    direction: Vector3;
  };
  didHitEndBlock: boolean;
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

/**
 * 長距離 getBlockFromRay がブロックを取りこぼした／未ロードチャンクに入った場合、
 * 0.5m刻みで検証し、衝突ブロックが見つかった場合は近距離レイで再捕捉（反射継続用）します。
 */
function scanAlongMissedRay(
  dimension: Dimension,
  rayOrigin: Vector3,
  dir: Vector3,
  maxDist: number,
): { safeDist: number; recoveredHit?: BlockRaycastHit } {
  const step = 0.5;
  let lastSafe = 0;

  for (let d = step; d <= maxDist; d += step) {
    const sample = Vector3Utils.add(rayOrigin, Vector3Utils.scale(dir, d));

    if (!isPositionLoaded(dimension, sample)) {
      let lo = lastSafe;
      let hi = d;
      for (let iter = 0; iter < 6; iter++) {
        const mid = (lo + hi) * 0.5;
        const midPos = Vector3Utils.add(
          rayOrigin,
          Vector3Utils.scale(dir, mid),
        );
        if (isPositionLoaded(dimension, midPos)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return { safeDist: lo };
    }

    if (!isPositionAirOrLiquid(dimension, sample)) {
      const retryDist = Math.max(0, d - 1.5);
      const retryOrigin = Vector3Utils.add(
        rayOrigin,
        Vector3Utils.scale(dir, retryDist),
      );
      try {
        const retryHit = dimension.getBlockFromRay(retryOrigin, dir, {
          maxDistance: 2.5,
          includeLiquidBlocks: false,
          includePassableBlocks: false,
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

  const endSample = Vector3Utils.add(
    rayOrigin,
    Vector3Utils.scale(dir, maxDist),
  );
  if (!isPositionLoaded(dimension, endSample)) {
    let lo = lastSafe;
    let hi = maxDist;
    for (let iter = 0; iter < 6; iter++) {
      const mid = (lo + hi) * 0.5;
      const midPos = Vector3Utils.add(rayOrigin, Vector3Utils.scale(dir, mid));
      if (isPositionLoaded(dimension, midPos)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return { safeDist: lo };
  }

  return { safeDist: maxDist };
}

/**
 * 1セグメント分（最大 maxSegmentDistance = 80m）のレイキャストを実行し、
 * 終点座標・区間長・次区間への反射情報（または3回目着弾判定）を返します。
 */
export function traceRedstoneSegment(
  player: Player,
  rayOrigin: Vector3,
  dir: Vector3,
  bounceIndex: number,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
): RedstoneSegmentTraceResult {
  let hit: BlockRaycastHit | undefined;
  try {
    hit = player.dimension.getBlockFromRay(rayOrigin, dir, {
      maxDistance: def.maxSegmentDistance,
      includeLiquidBlocks: false,
      includePassableBlocks: false,
    });
  } catch {
    hit = undefined;
  }

  let effectiveHit = hit;
  let aabbHit = effectiveHit
    ? computeBlockAabbIntersection(rayOrigin, dir, effectiveHit.block.location)
    : null;

  if (!effectiveHit || !aabbHit || aabbHit.distance > def.maxSegmentDistance) {
    const scan = scanAlongMissedRay(
      player.dimension,
      rayOrigin,
      dir,
      def.maxSegmentDistance,
    );
    if (scan.recoveredHit) {
      effectiveHit = scan.recoveredHit;
      aabbHit = computeBlockAabbIntersection(
        rayOrigin,
        dir,
        effectiveHit.block.location,
      );
      try {
        player.sendMessage(
          `§d[RedstoneDebug] seg${bounceIndex} 長距離レイ取りこぼしを再捕捉: ${effectiveHit.block.typeId} @(${effectiveHit.block.location.x},${effectiveHit.block.location.y},${effectiveHit.block.location.z}) dist≈${aabbHit.distance.toFixed(2)}m`,
        );
      } catch {
        // ignore
      }
    }

    if (
      !effectiveHit ||
      !aabbHit ||
      aabbHit.distance > def.maxSegmentDistance
    ) {
      appendRedstoneDebugSegmentLog(
        player.id,
        `seg${bounceIndex}: AIR (${scan.safeDist.toFixed(2)}m)`,
      );
      return {
        hitPos: Vector3Utils.add(
          rayOrigin,
          Vector3Utils.scale(dir, scan.safeDist),
        ),
        segmentLength: scan.safeDist,
        didHitEndBlock: false,
      };
    }
  }

  const segDist = Math.min(def.maxSegmentDistance, aabbHit.distance);
  const hitPos = Vector3Utils.add(rayOrigin, Vector3Utils.scale(dir, segDist));
  const hitNormal = aabbHit.normal ?? getDirectionVector(effectiveHit.face);
  appendRedstoneDebugSegmentLog(
    player.id,
    `seg${bounceIndex}: ${effectiveHit.block.typeId} @(${effectiveHit.block.location.x},${effectiveHit.block.location.y},${effectiveHit.block.location.z}) face=${effectiveHit.face} dist=${segDist.toFixed(2)} hit=(${hitPos.x.toFixed(2)},${hitPos.y.toFixed(2)},${hitPos.z.toFixed(2)})`,
  );

  if (bounceIndex < def.maxBounces) {
    const reflectedDir = reflectDirection(dir, hitNormal);
    const pushedStart = Vector3Utils.add(
      hitPos,
      Vector3Utils.scale(hitNormal, REDSTONE_RAY_EPSILON),
    );
    return {
      hitPos,
      segmentLength: segDist,
      nextBounce: {
        origin: pushedStart,
        direction: reflectedDir,
      },
      didHitEndBlock: false,
    };
  }

  return {
    hitPos,
    segmentLength: segDist,
    didHitEndBlock: true,
  };
}

/**
 * レッドストーン跳弾フックを発射し、1本目のレイキャストを実行して初期状態を生成します。
 */
export function shotRedstone(
  player: Player,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
  ctx: HookshotContext,
): boolean {
  if (!player.isValid) return false;

  try {
    if (player.getItemCooldown(def.cooldownCategory) > 0) {
      ctx.playSound(player, def.penaltySoundId);
      return false;
    }
  } catch {
    // クールダウン取得失敗時は続行
  }

  const originFoot = { ...player.location };
  const head = player.getHeadLocation();
  const eyeHeight = head.y - originFoot.y;
  const viewDir = player.getViewDirection();
  const dirLen = Vector3Utils.magnitude(viewDir);
  const initialDir =
    dirLen > 0.0001
      ? Vector3Utils.scale(viewDir, 1 / dirLen)
      : { x: 0, y: 0, z: 1 };

  saveRedstoneDebugSnapshot(player.id, {
    dimensionId: player.dimension.id,
    waypoints: [head],
    segmentLogs: [],
  });

  const seg0 = traceRedstoneSegment(player, head, initialDir, 0, def);

  let jumpConsumed = false;
  let sneakConsumed = false;
  try {
    jumpConsumed = isInputButtonPressed(player, "Jump") || player.isJumping;
    sneakConsumed = isSneakButtonPressed(player);
  } catch {
    jumpConsumed = false;
    sneakConsumed = false;
  }

  const state: RedstoneHookshotState = {
    hookshotId: REDSTONE_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor: {
      dimensionId: player.dimension.id,
      x: seg0.hitPos.x,
      y: seg0.hitPos.y,
      z: seg0.hitPos.z,
    },
    currentLength: seg0.segmentLength,
    jumpConsumed,
    sneakConsumed,
    phase: "flying",
    originFoot,
    eyeHeight,
    waypoints: [head, seg0.hitPos],
    pendingBounce: seg0.nextBounce,
    displayLength: 0,
    bounceDistances: [],
    didHitEndBlock: seg0.didHitEndBlock,
    bouncesUsed: 0,
    totalLength: seg0.segmentLength,
    conductionMode: "none",
    conductionDistance: 0,
    tetherConductionDistance: 0,
    tetherCompleted: false,
  };

  ctx.setActiveState(player, state);
  updateRedstoneDebugWaypoints(player.id, state.waypoints);
  ctx.playSound(player, def.shotSoundId);
  return true;
}
