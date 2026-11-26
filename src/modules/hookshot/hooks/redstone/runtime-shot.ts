import { Vector3Utils } from "@minecraft/math";
import { Player } from "@minecraft/server";
import { isInputButtonPressed, isSneakButtonPressed } from "addon-utils";
import { HookshotContext } from "../../types";
import {
  REDSTONE_HOOKSHOT_ID,
  RedstoneHookshotDefinition,
  RedstoneHookshotState,
} from "./type";

/**
 * レッドストーン跳弾フックを発射し、初期状態を生成します。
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
  const currentDirection =
    dirLen > 0.0001
      ? Vector3Utils.scale(viewDir, 1 / dirLen)
      : { x: 0, y: 0, z: 1 };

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
      x: head.x,
      y: head.y,
      z: head.z,
    },
    currentLength: 0,
    jumpConsumed,
    sneakConsumed,
    phase: "flying",
    originFoot,
    eyeHeight,
    waypoints: [head, head],
    currentDirection,
    bouncesUsed: 0,
    segmentLength: 0,
    totalLength: 0,
    conductionMode: "none",
    conductionDistance: 0,
  };

  ctx.setActiveState(player, state);
  ctx.playSound(player, def.shotSoundId);
  return true;
}
