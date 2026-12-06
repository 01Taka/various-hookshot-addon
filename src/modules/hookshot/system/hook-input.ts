import { Player } from "@minecraft/server";
import {
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../lib/addon-utils";
import { HookBraceBehavior } from "../types";

/** readHookInput に渡す定義（フックショットの設定オブジェクトをそのまま渡せる） */
export type HookInputSource = {
  itemTypeId: string;
  brace: HookBraceBehavior;
};

export interface HookInputAllowance {
  jump: boolean;
  sneak: boolean;
}

export type HookInputFilter = (
  player: Player,
  def: HookInputSource,
  slotIndex?: number,
) => HookInputAllowance;

const inputFilters = new Map<string, HookInputFilter>();

/**
 * フックショットの Jump / Sneak 入力許可を絞り込むフィルタを登録します。
 * 複数のフィルタがある場合は、すべてが true の入力だけを許可します。
 */
export function registerHookInputFilter(
  id: string,
  filter: HookInputFilter,
): void {
  inputFilters.set(id, filter);
}

/**
 * 登録済みフィルタを適用したうえで、フックショット用の Jump / Sneak 入力を読み取ります。
 */
export function readHookInput(
  player: Player,
  def: HookInputSource,
  slotIndex?: number,
): { jump: boolean; sneak: boolean } {
  let allowJump = true;
  let allowSneak = true;

  for (const filter of inputFilters.values()) {
    const allowance = filter(player, def, slotIndex);
    allowJump = allowJump && allowance.jump;
    allowSneak = allowSneak && allowance.sneak;
    if (!allowJump && !allowSneak) {
      return { jump: false, sneak: false };
    }
  }

  try {
    return {
      jump: allowJump
        ? isInputButtonPressed(player, "Jump") || player.isJumping
        : false,
      sneak: allowSneak ? isSneakButtonPressed(player) : false,
    };
  } catch {
    return { jump: false, sneak: false };
  }
}
