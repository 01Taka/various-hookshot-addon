import { Player, system } from "@minecraft/server";
import { PlayerStateManager } from "../../../core";
import { HookshotDefinition, HookshotId } from "../types";
import { playSoundSafe } from "./active-state";
import { hasSwitchedItem } from "./durability";
import { canUseHookshot } from "./usage-gate";
import { logUseDebug } from "./use-debug";

const PENDING_RAYCAST_KEY = "hookshotPendingRaycast";
const HOLD_BLOCK_KEY = "hookshotHoldRightClickBlock";
/**
 * 押しっぱなしで itemCompleteUse を迎えたとき、次の itemStartUse が来るまでの最大遅延（Tick）。
 * 実機では 1〜2 Tick 後に来るため、これより遅い itemStartUse は離してからの新しい押下とみなします。
 * （note/docs/system/bedrock-item-hold-use-events.md の 1-2 節の実測値）
 * itemCompleteUse 直後に離すと itemReleaseUse は来ないため、押し直しを区別できるのはこの間隔だけです。
 */
const HOLD_RESTART_MAX_DELAY_TICKS = 2;
/** itemCompleteUse 後に itemStartUse が来なければ、離したとみなしてブロックを解除するまでの Tick 数 */
const HOLD_COMPLETE_RELEASE_TIMEOUT_TICKS = 5;

interface HoldRightClickBlockState {
  hookshotId: HookshotId;
  slotIndex?: number;
  dimensionId: string;
  blocked: boolean;
  isUseActive: boolean;
  blockedTick: number;
  lastCompleteUseTick: number | null;
}

function getHoldBlock(player: Player): HoldRightClickBlockState | null {
  return PlayerStateManager.get<HoldRightClickBlockState | null>(
    player.id,
    HOLD_BLOCK_KEY,
    null,
  );
}

export function clearHoldRightClickBlock(
  player: Player,
  reason?: string,
): void {
  if (getHoldBlock(player)) {
    PlayerStateManager.delete(player.id, HOLD_BLOCK_KEY);
    if (reason) {
      logUseDebug(player, "clearHoldBlock", `reason=${reason}`);
    }
  }
}

/**
 * 長押しアイテムの使用開始（itemStartUse）を記録します。
 */
export function onHoldItemStartUse(player: Player): void {
  const block = getHoldBlock(player);
  if (
    block?.blocked &&
    !block.isUseActive &&
    block.lastCompleteUseTick !== null &&
    system.currentTick - block.lastCompleteUseTick >
      HOLD_RESTART_MAX_DELAY_TICKS
  ) {
    // itemCompleteUse の直後に離した場合、itemReleaseUse は来ずブロックが残る。
    // 押しっぱなしの再開より遅れて来た itemStartUse は、離してからの新しい押下とみなす。
    logUseDebug(
      player,
      "holdStart.newPress",
      `sinceComplete=${system.currentTick - block.lastCompleteUseTick}`,
    );
    clearHoldRightClickBlock(player, "itemStartUse_afterComplete");
    PlayerStateManager.set(player.id, HOLD_BLOCK_KEY, {
      hookshotId: "",
      dimensionId: player.dimension.id,
      blocked: false,
      isUseActive: true,
      blockedTick: system.currentTick,
      lastCompleteUseTick: null,
    } satisfies HoldRightClickBlockState);
    return;
  }
  if (block) {
    PlayerStateManager.set(player.id, HOLD_BLOCK_KEY, {
      ...block,
      isUseActive: true,
      lastCompleteUseTick: null,
    } satisfies HoldRightClickBlockState);
    return;
  }
  PlayerStateManager.set(player.id, HOLD_BLOCK_KEY, {
    hookshotId: "",
    dimensionId: player.dimension.id,
    blocked: false,
    isUseActive: true,
    blockedTick: system.currentTick,
    lastCompleteUseTick: null,
  } satisfies HoldRightClickBlockState);
}

/**
 * 長押しアイテムの離し（itemReleaseUse）で右クリックブロックを解除します。
 */
export function onHoldItemReleaseUse(player: Player): void {
  clearHoldRightClickBlock(player, "itemReleaseUse");
}

/**
 * 長押しアイテムの最大時間到達（itemCompleteUse）を記録します。
 * 押しっぱなしの場合は直後に次の itemStartUse が来るため、ここでは即解除しません。
 */
export function onHoldItemCompleteUse(player: Player): void {
  const block = getHoldBlock(player);
  if (!block) return;
  if (!block.blocked) {
    clearHoldRightClickBlock(player, "itemCompleteUse_unblocked");
    return;
  }
  PlayerStateManager.set(player.id, HOLD_BLOCK_KEY, {
    ...block,
    isUseActive: false,
    lastCompleteUseTick: system.currentTick,
  } satisfies HoldRightClickBlockState);
}

/**
 * 長押しアイテムの使用停止（itemStopUse）を処理します。
 */
export function onHoldItemStopUse(
  player: Player,
  getDefinition: (id: HookshotId) => HookshotDefinition | undefined,
): void {
  const block = getHoldBlock(player);
  if (!block) return;
  if (!block.blocked) {
    clearHoldRightClickBlock(player, "itemStopUse_unblocked");
    return;
  }
  const def = getDefinition(block.hookshotId);
  if (
    !def ||
    player.dimension.id !== block.dimensionId ||
    hasSwitchedItem(player, def.itemTypeId, block.slotIndex)
  ) {
    clearHoldRightClickBlock(player, "itemStopUse_switched");
    return;
  }
  PlayerStateManager.set(player.id, HOLD_BLOCK_KEY, {
    ...block,
    isUseActive: false,
  } satisfies HoldRightClickBlockState);
}

/**
 * フック接続後に、右クリックを離すまで再入力をブロックします。
 */
export function blockRightClickUntilRelease(
  player: Player,
  def: HookshotDefinition,
): void {
  if (!def.holdRaycast) return;
  const existing = getHoldBlock(player);
  const isUseActive = existing?.isUseActive ?? false;
  logUseDebug(
    player,
    "blockUntilRelease",
    `id=${def.id} isUseActive=${isUseActive}`,
  );
  PlayerStateManager.set(player.id, HOLD_BLOCK_KEY, {
    hookshotId: def.id,
    slotIndex: player.selectedSlotIndex,
    dimensionId: player.dimension.id,
    blocked: true,
    isUseActive,
    blockedTick: system.currentTick,
    lastCompleteUseTick: null,
  } satisfies HoldRightClickBlockState);
}

/**
 * 接続後の長押し継続により右クリックがブロック中かどうかを返します。
 */
export function isRightClickBlockedUntilRelease(
  player: Player,
  def: HookshotDefinition,
): boolean {
  if (!def.holdRaycast) return false;
  const block = getHoldBlock(player);
  return !!block?.blocked;
}

/**
 * 毎Tick実行し、持ち替え・次元移動・itemCompleteUse後の未再開でブロックを解除します。
 */
export function tickHoldRightClickBlock(
  player: Player,
  getDefinition: (id: HookshotId) => HookshotDefinition | undefined,
): void {
  const block = getHoldBlock(player);
  if (!block || !block.blocked) return;

  const def = getDefinition(block.hookshotId);
  if (
    !def ||
    player.dimension.id !== block.dimensionId ||
    hasSwitchedItem(player, def.itemTypeId, block.slotIndex)
  ) {
    clearHoldRightClickBlock(player, "tick_switched");
    return;
  }

  if (!block.isUseActive) {
    if (
      block.lastCompleteUseTick !== null &&
      system.currentTick - block.lastCompleteUseTick >=
        HOLD_COMPLETE_RELEASE_TIMEOUT_TICKS
    ) {
      clearHoldRightClickBlock(player, "tick_completeTimeout");
      return;
    }
    if (
      block.lastCompleteUseTick === null &&
      system.currentTick - block.blockedTick >= 4
    ) {
      clearHoldRightClickBlock(player, "tick_noStartUseTimeout");
    }
  }
}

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
 * すでに着弾済み（探索状態がクリア済み）の場合は undefined を返します。
 * ミス音を鳴らして終了した場合は対象の HookshotDefinition を返します。
 */
export function finishPendingRaycastOnRelease(
  player: Player,
  getDefinition: (id: HookshotId) => HookshotDefinition | undefined,
): HookshotDefinition | undefined {
  const pending = getPendingRaycast(player);
  if (!pending) return undefined;

  const def = getDefinition(pending.hookshotId);
  clearPendingRaycast(player);

  if (!def || !player.isValid) return undefined;
  if (
    player.dimension.id !== pending.dimensionId ||
    hasSwitchedItem(player, def.itemTypeId, pending.slotIndex)
  ) {
    return undefined;
  }

  playSoundSafe(player, def.missSoundId);
  return def;
}
