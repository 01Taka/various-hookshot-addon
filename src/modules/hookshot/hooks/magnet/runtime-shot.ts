import { Player, Vector3 } from "@minecraft/server";
import { HookshotSystem } from "../../hookshot-system";
import { AnchorPosition, HookshotContext } from "../../types";
import { magnetHookshotConfig } from "./config";
import {
  MAGNET_HOOKSHOT_ID,
  MagnetHookshotDefinition,
  MagnetHookshotState,
} from "./type";

/**
 * 狙い先（ブロックの中心のアンカーとブロック座標）からマグネットフックの初期状態を生成します。
 */
export function createMagnetState(
  player: Player,
  anchor: AnchorPosition,
  blockPos: Vector3,
): MagnetHookshotState {
  return {
    hookshotId: MAGNET_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor,
    currentLength: 0,
    blockPos,
    activeMode: "none",
    canAutoDetachOnGround: false,
    isStuck: false,
  };
}

export function shotMagnet(
  player: Player,
  def: Omit<MagnetHookshotDefinition, "calculateImpulse">,
  ctx: HookshotContext,
  isAlreadyActive: boolean,
): boolean {
  if (!player.isValid) return false;

  const target = HookshotSystem.findShotTarget(player, def);
  if (!target || !target.valid) {
    if (isAlreadyActive) {
      // 接続中に何もない所へ再使用したら、プレイヤーによる手動解除として扱う
      ctx.unhook(player, { reason: "manual" });
    } else {
      ctx.playSound(player, def.missSoundId);
    }
    return false;
  }

  const newState = createMagnetState(player, target.anchor, target.blockPos);
  ctx.setActiveState(player, newState);
  ctx.playSound(player, def.shotSoundId);
  ctx.playSound(player, def.hitSoundId);
  ctx.consumeDurability(player, def.itemTypeId, newState.slotIndex);
  return true;
}

export function onMagnetShot(player: Player, ctx: HookshotContext): boolean {
  return shotMagnet(player, magnetHookshotConfig, ctx, false);
}

export function onMagnetToggleWhileActive(
  player: Player,
  ctx: HookshotContext,
): boolean {
  shotMagnet(player, magnetHookshotConfig, ctx, true);
  return true;
}
