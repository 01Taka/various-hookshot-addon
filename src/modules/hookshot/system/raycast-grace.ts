import { BlockRaycastHit, Player } from "@minecraft/server";
import {
  PlayerStateManager,
} from "../../../core";
import { HookshotDefinition, HookshotId } from "../types";
import { playSoundSafe } from "./active-state";
import { hasSwitchedItem } from "./durability";

const PENDING_RAYCAST_KEY = "hookshotPendingRaycast";

export interface PendingRaycastState {
  hookshotId: HookshotId;
  slotIndex?: number;
  remainingTicks: number;
  dimensionId: string;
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
 * 発射時にブロックへ当たらなかったときの猶予探索を開始します。
 * 定義に raycastGraceTicks がなければ何もせず false を返します。
 */
export function startPendingRaycast(
  player: Player,
  def: HookshotDefinition,
): boolean {
  const graceTicks = def.raycastGraceTicks ?? 0;
  if (graceTicks <= 0) return false;
  PlayerStateManager.set(player.id, PENDING_RAYCAST_KEY, {
    hookshotId: def.id,
    slotIndex: player.selectedSlotIndex,
    remainingTicks: graceTicks,
    dimensionId: player.dimension.id,
  } satisfies PendingRaycastState);
  return true;
}

/**
 * 発射後の猶予Tick中の視線レイキャスト探索を処理します。
 * 探索中または今Tickで着弾した場合は true を返します。
 */
export function processPendingRaycast(
  player: Player,
  getDefinition: (id: HookshotId) => HookshotDefinition | undefined,
  attachFromHit: (
    player: Player,
    def: HookshotDefinition,
    hit: BlockRaycastHit,
  ) => void,
): boolean {
  const pending = getPendingRaycast(player);
  if (!pending) return false;

  const def = getDefinition(pending.hookshotId);
  if (!def || player.dimension.id !== pending.dimensionId) {
    clearPendingRaycast(player);
    return false;
  }

  const expectedItemTypeIds = def.extraItemTypeIds?.length
    ? [def.itemTypeId, ...def.extraItemTypeIds]
    : def.itemTypeId;
  if (hasSwitchedItem(player, expectedItemTypeIds, pending.slotIndex)) {
    clearPendingRaycast(player);
    return false;
  }

  const hit = player.getBlockFromViewDirection({
    maxDistance: def.maxDistance,
    includeLiquidBlocks: false,
    includePassableBlocks: false,
  });
  if (hit) {
    attachFromHit(player, def, hit);
    return true;
  }

  const remainingTicks = pending.remainingTicks - 1;
  if (remainingTicks <= 0) {
    clearPendingRaycast(player);
    playSoundSafe(player, def.missSoundId);
    return false;
  }

  PlayerStateManager.set(player.id, PENDING_RAYCAST_KEY, {
    ...pending,
    remainingTicks,
  });

  return true;
}
