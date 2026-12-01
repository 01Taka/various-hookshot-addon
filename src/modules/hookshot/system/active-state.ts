import { Player } from "@minecraft/server";
import { PlayerStateManager } from "../../../lib/addon-utils";
import { AirProbingState, HookshotState, RetractState } from "../types";

/** アクティブなフックの状態を保存する PlayerStateManager のキー */
export const ACTIVE_HOOK_KEY = "hookshotActiveState";

/**
 * プレイヤーのアクティブなフックショット状態を取得します。
 */
export function getActiveState(player: Player): HookshotState | null {
  return PlayerStateManager.get<HookshotState | null>(
    player.id,
    ACTIVE_HOOK_KEY,
    null,
  );
}

/** アクティブなフックの状態を保存します。 */
export function saveActiveState(player: Player, state: HookshotState): void {
  PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
}

/** アクティブなフックの状態を破棄します。 */
export function deleteActiveState(player: Player): void {
  PlayerStateManager.delete(player.id, ACTIVE_HOOK_KEY);
}

export function isStateAnchored(state: HookshotState): boolean {
  return "isAnchored" in state
    ? (state as AirProbingState).isAnchored !== false
    : true;
}

export function isStateRetracting(state: HookshotState): boolean {
  return "isRetracting" in state && !!(state as RetractState).isRetracting;
}

export function isStateAutoExtending(state: HookshotState): boolean {
  return (
    "isAutoExtending" in state && !!(state as AirProbingState).isAutoExtending
  );
}

/** 効果音を再生します。ID 未指定や再生失敗は無視します。 */
export function playSoundSafe(
  player: Player,
  soundId?: string,
  pitch?: number,
): void {
  if (!soundId) return;
  try {
    if (pitch !== undefined) {
      player.playSound(soundId, { pitch });
    } else {
      player.playSound(soundId);
    }
  } catch {}
}
