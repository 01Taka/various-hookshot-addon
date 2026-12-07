import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import {
  pushAlongNormal,
  raycastBlockWithSafeDistance,
} from "../../../../core";
import {
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../../lib/addon-utils";
import { HookshotContext } from "../../types";
import { REDSTONE_RAY_EPSILON } from "./config";
import { reflectDirection } from "./math";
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
  const { result, safeDistance, endPoint } = raycastBlockWithSafeDistance(
    player.dimension,
    rayOrigin,
    dir,
    {
      maxDistance: def.maxSegmentDistance,
      scanMissed: true,
    },
  );

  if (!result) {
    return {
      hitPos: endPoint,
      segmentLength: safeDistance,
      didHitEndBlock: false,
    };
  }

  const hitPos = result.point;
  const hitNormal = result.normal;
  const segDist = result.distance;

  if (bounceIndex < def.maxBounces) {
    const reflectedDir = reflectDirection(dir, hitNormal);
    const pushedStart = pushAlongNormal(
      hitPos,
      hitNormal,
      REDSTONE_RAY_EPSILON,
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

  // 中断ペナルティのクールダウン中かどうかはコアが撃つ前に確認する（cooldownCategory）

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
    hasBounce: seg0.nextBounce !== undefined,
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
