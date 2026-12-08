import { Player, system } from "@minecraft/server";
import { PlayerStateManager } from "../../../core";
import { HookshotDefinition, HookshotId } from "../types";
import { playSoundSafe } from "./active-state";
import { hasSwitchedItem } from "./durability";
import { canUseHookshot } from "./usage-gate";

const PENDING_RAYCAST_KEY = "hookshotPendingRaycast";

export interface PendingRaycastState {
  hookshotId: HookshotId;
  slotIndex?: number;
  dimensionId: string;
  startTick: number;
}

export function getPendingRaycast(player: Player): PendingRaycastState | null {
  return PlayerStateManager.get<PendingRaycastState | null>(
    player.id,
    PENDING_RAYCAST_KEY,
    null,
  );
}

export function clearPendingRaycast(player: Player): void {
  if (getPendingRaycast(player)) {
    PlayerStateManager.delete(player.id, PENDING_RAYCAST_KEY);
  }
}

/**
 * 発射時にブロックへ当たらなかったときの長押し視線探索を開始します。
 * 定義に holdRaycast がなければ何もせず false を返します。
 */
export function startPendingRaycast(
  player: Player,
  def: HookshotDefinition,
): boolean {
  if (!def.holdRaycast) return false;
  PlayerStateManager.set(player.id, PENDING_RAYCAST_KEY, {
    hookshotId: def.id,
    slotIndex: player.selectedSlotIndex,
    dimensionId: player.dimension.id,
    startTick: system.currentTick,
  } satisfies PendingRaycastState);
  return true;
}

/**
 * 長押し探索中の視線レイキャスト探索を処理します。
 * 探索中または今Tickで着弾した場合は true を返します。
 */
export function processPendingRaycast(
  player: Player,
  getDefinition: (id: HookshotId) => HookshotDefinition | undefined,
  tryAttach: (player: Player, def: HookshotDefinition) => boolean,
): boolean {
  const pending = getPendingRaycast(player);
  if (!pending) return false;

  const def = getDefinition(pending.hookshotId);
  if (
    !def ||
    player.dimension.id !== pending.dimensionId ||
    hasSwitchedItem(player, def.itemTypeId, pending.slotIndex) ||
    !canUseHookshot(player, def)
  ) {
    clearPendingRaycast(player);
    return false;
  }

  if (tryAttach(player, def)) {
    clearPendingRaycast(player);
    return true;
  }

  return true;
}

/**
 * 長押しを離した／最大時間に達したときに未着弾のままなら探索を終了し、ミス音を鳴らします。
 * すでに着弾済み（探索状態がクリア済み）の場合は何もしません。
 */
export function finishPendingRaycastOnRelease(
  player: Player,
  getDefinition: (id: HookshotId) => HookshotDefinition | undefined,
): void {
  const pending = getPendingRaycast(player);
  if (!pending) return;

  const def = getDefinition(pending.hookshotId);
  clearPendingRaycast(player);

  if (!def || !player.isValid) return;
  if (
    player.dimension.id !== pending.dimensionId ||
    hasSwitchedItem(player, def.itemTypeId, pending.slotIndex)
  ) {
    return;
  }

  playSoundSafe(player, def.missSoundId);
}
