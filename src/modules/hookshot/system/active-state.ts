import { Player } from "@minecraft/server";
import {
  PlayerStateManager,
} from "../../../core";
import { AirProbingState, HookshotId, HookshotState } from "../types";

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

/**
 * 刺さっているフックの状態を返します。フックが無い・刺さっていない・アンカーと別のディメンションにいるときは null。
 * hookshotId を渡すと、そのフックのときだけ返す。
 */
export function getAnchoredState<T extends HookshotState = HookshotState>(
  player: Player,
  hookshotId?: HookshotId,
): T | null {
  const state = getActiveState(player);
  if (!state) return null;
  if (hookshotId !== undefined && state.hookshotId !== hookshotId) return null;
  if (!isStateAnchored(state)) return null;
  if (player.dimension.id !== state.anchor.dimensionId) return null;
  return state as T;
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
  volume?: number,
): void {
  if (!soundId) return;
  try {
    if (pitch === undefined && volume === undefined) {
      player.playSound(soundId);
      return;
    }
    // undefined のキーを渡さないよう、指定されたものだけを入れる
    const options: { pitch?: number; volume?: number } = {};
    if (pitch !== undefined) options.pitch = pitch;
    if (volume !== undefined) options.volume = volume;
    player.playSound(soundId, options);
  } catch {}
}
