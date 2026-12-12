import { Player, system, world } from "@minecraft/server";
import { ANTI_GRAVITY_ITEM_ID } from "./config";

/**
 * 反重力フックショットの右クリックの長押しを追います（アイテムに use_duration があるので、
 * itemStartUse から itemStopUse / itemReleaseUse / itemCompleteUse までが押している間）。
 *
 * - 投げた右クリックを押し続けている間は、装置の向きを視点へ向け続ける（isHeld）。
 * - 押しっぱなしで use_duration に届くと itemCompleteUse の 1〜2 tick 後に itemStartUse（と itemUse）が来る
 *   （note/docs/system/bedrock-item-hold-use-events.md）。これは押し直しではないので、
 *   同じ押下ですでに投げた・回収したなら、その itemUse は無視する（wasActedThisPress）。
 *   押しっぱなしで回収した直後に次を投げてしまわないように。
 */

/** itemCompleteUse の後、この tick 数以内の itemStartUse は押しっぱなしの続きとみなす */
const HOLD_RESTART_MAX_DELAY_TICKS = 2;

interface HoldState {
  held: boolean;
  /** 今の押下が始まった tick */
  pressStartTick: number;
  /** 押しっぱなしで itemCompleteUse を迎えた tick（続きの itemStartUse を待っている間だけ） */
  completeTick: number | null;
  /** 最後に投げた・回収した tick */
  actedTick: number | null;
}

const holds = new Map<string, HoldState>();

function isRestartPending(state: HoldState): boolean {
  return (
    state.completeTick !== null &&
    system.currentTick - state.completeTick <= HOLD_RESTART_MAX_DELAY_TICKS
  );
}

/** 右クリックを押し続けているか（押しっぱなしで use_duration に届いた直後の、続きを待つ間を含む） */
export function isAntiGravityUseHeld(player: Player): boolean {
  const state = holds.get(player.id);
  if (!state) return false;
  return state.held || isRestartPending(state);
}

/**
 * この右クリック（itemUse）が、すでに投げた・回収した押下の続きか。続きなら何もしない。
 * 押下の始まり（itemStartUse）が itemUse より後に来ても、新しい押下はその前に離している（held が false）ので、続きとはみなさない。
 */
export function wasActedThisPress(player: Player): boolean {
  const state = holds.get(player.id);
  if (!state || state.actedTick === null) return false;
  if (!isAntiGravityUseHeld(player)) return false;
  return state.actedTick >= state.pressStartTick;
}

/** 投げた・回収したことを記録する */
export function markActedThisPress(player: Player): void {
  const state = holds.get(player.id) ?? {
    held: false,
    pressStartTick: system.currentTick,
    completeTick: null,
    actedTick: null,
  };
  state.actedTick = system.currentTick;
  holds.set(player.id, state);
}

function release(player: Player): void {
  const state = holds.get(player.id);
  if (!state) return;
  state.held = false;
  state.completeTick = null;
}

export function subscribeAntiGravityUseHold(): void {
  world.afterEvents.itemStartUse.subscribe((event) => {
    if (event.itemStack?.typeId !== ANTI_GRAVITY_ITEM_ID) return;
    const player = event.source;
    const state = holds.get(player.id);
    if (state && isRestartPending(state)) {
      // 押しっぱなしの続き（押下の始まりは変えない）
      state.held = true;
      state.completeTick = null;
      return;
    }
    holds.set(player.id, {
      held: true,
      pressStartTick: system.currentTick,
      completeTick: null,
      actedTick: state?.actedTick ?? null,
    });
  });
  world.afterEvents.itemCompleteUse.subscribe((event) => {
    if (event.itemStack?.typeId !== ANTI_GRAVITY_ITEM_ID) return;
    const state = holds.get(event.source.id);
    if (!state) return;
    state.held = false;
    state.completeTick = system.currentTick;
  });
  world.afterEvents.itemStopUse.subscribe((event) => {
    if (event.itemStack && event.itemStack.typeId !== ANTI_GRAVITY_ITEM_ID) return;
    release(event.source);
  });
  world.afterEvents.itemReleaseUse.subscribe((event) => {
    if (event.itemStack && event.itemStack.typeId !== ANTI_GRAVITY_ITEM_ID) return;
    release(event.source);
  });
  world.afterEvents.playerLeave.subscribe((event) => {
    holds.delete(event.playerId);
  });
}
