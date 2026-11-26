import { Vector3Utils } from "@minecraft/math";
import { BlockRaycastHit, Player, Vector3 } from "@minecraft/server";
import {
  getDirectionVector,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "addon-utils";
import { HookshotContext } from "../../types";
import {
  REDSTONE_RAY_BACK_OFFSET,
  REDSTONE_RAY_EPSILON,
} from "./config";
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

/**
 * 1セグメント分（最大 maxSegmentDistance = 60m）のレイキャストを実行し、
 * 終点座標・区間長・次区間への反射情報（または3回目地面着弾時の埋まり対策）を返します。
 */
export function traceRedstoneSegment(
  player: Player,
  rayOrigin: Vector3,
  dir: Vector3,
  bounceIndex: number,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
): RedstoneSegmentTraceResult {
  const candidateStart = Vector3Utils.subtract(
    rayOrigin,
    Vector3Utils.scale(dir, REDSTONE_RAY_BACK_OFFSET),
  );
  let useBackOffset = true;
  try {
    const backBlock = player.dimension.getBlock({
      x: Math.floor(candidateStart.x),
      y: Math.floor(candidateStart.y),
      z: Math.floor(candidateStart.z),
    });
    if (backBlock && !backBlock.isAir && !backBlock.isLiquid) {
      useBackOffset = false;
    }
  } catch {
    useBackOffset = false;
  }

  const rayStartPos = useBackOffset ? candidateStart : rayOrigin;
  const queryDistance =
    def.maxSegmentDistance + (useBackOffset ? REDSTONE_RAY_BACK_OFFSET : 0);

  let hit: BlockRaycastHit | undefined;
  try {
    hit = player.dimension.getBlockFromRay(rayStartPos, dir, {
      maxDistance: queryDistance,
      includeLiquidBlocks: false,
      includePassableBlocks: false,
    });
  } catch {
    hit = undefined;
  }

  const aabbHit = hit
    ? computeBlockAabbIntersection(rayOrigin, dir, hit.block.location)
    : null;

  if (!hit || !aabbHit || aabbHit.distance > def.maxSegmentDistance) {
    return {
      hitPos: Vector3Utils.add(
        rayOrigin,
        Vector3Utils.scale(dir, def.maxSegmentDistance),
      ),
      segmentLength: def.maxSegmentDistance,
      didHitEndBlock: false,
    };
  }

  const segDist = Math.min(def.maxSegmentDistance, aabbHit.distance);
  const hitPos = Vector3Utils.add(rayOrigin, Vector3Utils.scale(dir, segDist));
  const hitNormal = aabbHit.normal ?? getDirectionVector(hit.face);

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
  ctx.playSound(player, def.shotSoundId);
  return true;
}
