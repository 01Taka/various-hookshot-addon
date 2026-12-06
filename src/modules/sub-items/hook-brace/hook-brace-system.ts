import {
  EquipmentSlot,
  GameMode,
  ItemComponentTypes,
  ItemDurabilityComponent,
  ItemStack,
  Player,
} from "@minecraft/server";
import {
  getEnchantmentLevel,
  getEquipmentItem,
  getEquippableComponent,
  getItemDurability,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../lib/addon-utils";
import { getAfterEffect } from "../../hookshot/system/after-effect";
import { hasSwitchedItem } from "../../hookshot/system/durability";
import { refreshMiningHaste } from "../../hookshot/system/mining-haste";
import { HookshotDefinition, HookshotState, UnhookOptions } from "../../hookshot/types";
import {
  HOOK_BRACE_DURABILITY_INTERVAL_TICKS,
  HOOK_BRACE_HASTE_AMPLIFIER,
  HOOK_BRACE_HASTE_DURATION_TICKS,
  HOOK_BRACE_ITEM_ID,
  HOOK_BRACE_RELEASE_SOUND_ID,
  HOOK_BRACE_SHIFT_RELEASE_TICKS,
  HOOK_BRACE_SIGNAL_SOUND_ID,
} from "./config";

const ANTI_GRAVITY_EFFECT_ID = "antiGravity.field";

export interface SwitchedInputAllowance {
  jump: boolean;
  sneak: boolean;
}

interface SwitchedPlayerRuntime {
  holdTicks: number;
  shiftHoldTicks: number;
  /** ボーン案A: 固定中から押し始めた／振り子へ移行した直後の Shift 押しっぱなしをロック */
  boneReleaseLocked: boolean;
  /** Shift が一度でも離されたことを確認するための前 tick 状態 */
  prevSneakPressed: boolean;
}

const switchedRuntimeByPlayer = new Map<string, SwitchedPlayerRuntime>();

function getOrCreateRuntime(playerId: string): SwitchedPlayerRuntime {
  let rt = switchedRuntimeByPlayer.get(playerId);
  if (!rt) {
    rt = {
      holdTicks: 0,
      shiftHoldTicks: 0,
      boneReleaseLocked: false,
      prevSneakPressed: false,
    };
    switchedRuntimeByPlayer.set(playerId, rt);
  }
  return rt;
}

function playSoundSafe(player: Player, soundId: string, pitch = 1.0): void {
  try {
    player.playSound(soundId, { pitch, volume: 0.7 });
  } catch {}
}

/**
 * オフハンド用フック固定サブアイテム（フックブレース）システム
 */
export class HookBraceSystem {
  /**
   * プレイヤーのオフハンドに有効なフックブレース（残り耐久 > 1、またはクリエイティブ）があるか返します。
   */
  public static isEquipped(player: Player): boolean {
    return this.getEquippedItem(player) !== null;
  }

  /**
   * 有効なオフハンドのフックブレース ItemStack を取得します。
   */
  public static getEquippedItem(player: Player): ItemStack | null {
    if (!player.isValid) return null;
    const offhand = getEquipmentItem(player, EquipmentSlot.Offhand);
    if (!offhand || offhand.typeId !== HOOK_BRACE_ITEM_ID) return null;

    if (player.getGameMode() !== GameMode.Creative) {
      const durability = getItemDurability(offhand);
      if (durability && durability.damage >= durability.maxDurability - 1) {
        return null;
      }
    }
    return offhand;
  }

  /**
   * 元のフックショットが接続開始時のスロットにそのまま残っているか確認します。
   */
  public static hasOriginalHookInSlot(
    player: Player,
    expectedItemTypeId: string,
    slotIndex?: number,
  ): boolean {
    if (!player.isValid || slotIndex === undefined) return false;
    try {
      const inventory = player.getComponent("minecraft:inventory");
      const container = inventory?.container;
      if (!container || slotIndex < 0 || slotIndex >= container.size) {
        return false;
      }
      const item = container.getItem(slotIndex);
      return item?.typeId === expectedItemTypeId;
    } catch {
      return false;
    }
  }

  /**
   * 持ち替え時にフック接続を維持できるかを判定します。
   * 別のフックショットを手に持っているだけでも維持します（発射時に切り替え）。
   */
  public static canKeepHookOnSwitch(
    player: Player,
    expectedItemTypeId: string,
    slotIndex?: number,
  ): boolean {
    if (!this.isEquipped(player)) return false;
    return this.hasOriginalHookInSlot(player, expectedItemTypeId, slotIndex);
  }

  /**
   * 反重力フックショットの重力場・体の重力が有効かを判定します。
   */
  public static isAntiGravityActive(player: Player): boolean {
    const data = getAfterEffect<{
      pending?: unknown;
      field?: unknown;
      body?: unknown;
    }>(player, ANTI_GRAVITY_EFFECT_ID);
    if (!data) return false;
    return !!(data.body || data.field || data.pending);
  }

  /**
   * 持ち替え中に各フックショットの Jump / Shift 入力を許可するかを返します。
   * フックを手に持っている場合は常に両方 true を返します。
   */
  public static getInputAllowance(
    player: Player,
    hookshotId: string,
    isHoldingHookshot: boolean,
  ): SwitchedInputAllowance {
    if (isHoldingHookshot) {
      return { jump: true, sneak: true };
    }
    if (!this.isEquipped(player) || this.isAntiGravityActive(player)) {
      return { jump: false, sneak: false };
    }

    switch (hookshotId) {
      case "magnet":
      case "zipline":
      case "redstone":
      case "bone":
        return { jump: true, sneak: true };
      case "elastic":
        return { jump: true, sneak: false };
      default:
        return { jump: false, sneak: false };
    }
  }

  /**
   * 持ち替え許可ルールを適用したうえで、Jump / Sneak 入力を読み取ります。
   */
  public static readHookInput(
    player: Player,
    hookshotId: string,
    expectedItemTypeId: string,
    slotIndex?: number,
  ): { jump: boolean; sneak: boolean } {
    const isHolding = !hasSwitchedItem(player, expectedItemTypeId, slotIndex);
    const allowance = this.getInputAllowance(player, hookshotId, isHolding);
    if (!allowance.jump && !allowance.sneak) {
      return { jump: false, sneak: false };
    }
    try {
      return {
        jump: allowance.jump
          ? isInputButtonPressed(player, "Jump") || player.isJumping
          : false,
        sneak: allowance.sneak ? isSneakButtonPressed(player) : false,
      };
    } catch {
      return { jump: false, sneak: false };
    }
  }

  /**
   * 持ち替え中のプレイヤー状態をリセットします（フックを手に持ち戻した時・解除時）。
   */
  public static resetSwitchedRuntime(player: Player): void {
    switchedRuntimeByPlayer.delete(player.id);
  }

  /**
   * 持ち替え維持中の毎 tick 更新処理（耐久消費・採掘速度上昇・Shift 解除）。
   * @returns 接続を継続する場合 true、耐久切れや Shift 解除で終了した場合 false
   */
  public static tickSwitchedControl(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
    unhook: (player: Player, options?: UnhookOptions) => void,
    onBoneUnlockToPendulum?: (player: Player, state: HookshotState) => void,
    isBoneLocked?: (state: HookshotState) => boolean,
  ): boolean {
    const equippedItem = this.getEquippedItem(player);
    if (!equippedItem) {
      this.resetSwitchedRuntime(player);
      unhook(player, { reason: "switchItem" });
      return false;
    }

    const rt = getOrCreateRuntime(player.id);
    rt.holdTicks += 1;

    // 20 tick ごとに耐久消費（残り耐久 1 で停止して接続解除）
    if (rt.holdTicks % HOOK_BRACE_DURABILITY_INTERVAL_TICKS === 0) {
      const stillUsable = this.consumeDurability(player, equippedItem);
      if (!stillUsable) {
        this.resetSwitchedRuntime(player);
        unhook(player, { reason: "switchItem" });
        return false;
      }
    }

    // 持ち替え維持中かつ非接地時は採掘速度上昇（Haste）を付与
    refreshMiningHaste(
      player,
      HOOK_BRACE_HASTE_AMPLIFIER,
      HOOK_BRACE_HASTE_DURATION_TICKS,
    );

    // 反重力効果中は Shift 解除をすべて抑止（Jump / Shift は反重力の上昇・下降に使う）
    if (this.isAntiGravityActive(player)) {
      rt.shiftHoldTicks = 0;
      rt.boneReleaseLocked = false;
      rt.prevSneakPressed = false;
      return true;
    }

    let sneakPressed = false;
    try {
      sneakPressed = isSneakButtonPressed(player);
    } catch {
      sneakPressed = false;
    }

    const hookId = def.id;

    // 伸縮ロープ: Shift 即解除
    if (hookId === "elastic") {
      if (sneakPressed && !rt.prevSneakPressed && !state.sneakConsumed) {
        this.resetSwitchedRuntime(player);
        unhook(player, { reason: "manual" });
        return false;
      }
      rt.prevSneakPressed = sneakPressed;
      return true;
    }

    // マグネット・ジップライン・跳弾: Shift 長押し解除なし
    if (hookId === "magnet" || hookId === "zipline" || hookId === "redstone") {
      rt.shiftHoldTicks = 0;
      rt.prevSneakPressed = sneakPressed;
      return true;
    }

    // ボーン: 案A 2段階 Shift 長押し（固定中→振り子移行→一度離してから振り子中長押し→解除）
    if (hookId === "bone") {
      if (!sneakPressed) {
        rt.shiftHoldTicks = 0;
        rt.boneReleaseLocked = false;
        rt.prevSneakPressed = false;
        return true;
      }

      const lockedNow = isBoneLocked ? isBoneLocked(state) : false;

      // 押し始めが固定状態だった場合は、短押しで振り子へ落ちても同押しっぱなしでの解除を防ぐ
      if (!rt.prevSneakPressed && lockedNow) {
        rt.boneReleaseLocked = true;
      }
      rt.prevSneakPressed = true;

      rt.shiftHoldTicks += 1;
      if (rt.shiftHoldTicks >= HOOK_BRACE_SHIFT_RELEASE_TICKS) {
        rt.shiftHoldTicks = 0;
        if (lockedNow) {
          onBoneUnlockToPendulum?.(player, state);
          rt.boneReleaseLocked = true;
          playSoundSafe(player, HOOK_BRACE_SIGNAL_SOUND_ID, 1.0);
        } else if (!rt.boneReleaseLocked) {
          playSoundSafe(player, HOOK_BRACE_RELEASE_SOUND_ID, 1.0);
          this.resetSwitchedRuntime(player);
          unhook(player, { reason: "manual" });
          return false;
        }
      }
      return true;
    }

    // その他（rigid, rod, bamboo, spring, cyclone）: 20 tick 長押しで解除
    if (!sneakPressed) {
      rt.shiftHoldTicks = 0;
      rt.prevSneakPressed = false;
      return true;
    }

    rt.prevSneakPressed = true;
    rt.shiftHoldTicks += 1;
    if (rt.shiftHoldTicks >= HOOK_BRACE_SHIFT_RELEASE_TICKS) {
      playSoundSafe(player, HOOK_BRACE_RELEASE_SOUND_ID, 1.0);
      this.resetSwitchedRuntime(player);
      unhook(player, { reason: "manual" });
      return false;
    }

    return true;
  }

  /**
   * オフハンドのフックブレース耐久値を 1 消費します（残り耐久 1 で停止）。
   * @returns 消費後も使用可能なら true、残り 1 に達したら false
   */
  private static consumeDurability(player: Player, item: ItemStack): boolean {
    if (player.getGameMode() === GameMode.Creative) return true;
    try {
      const durabilityComp = item.getComponent(
        ItemComponentTypes.Durability,
      ) as ItemDurabilityComponent | undefined;
      if (!durabilityComp) return true;

      const maxStopDamage = durabilityComp.maxDurability - 1;
      if (durabilityComp.damage >= maxStopDamage) return false;

      const unbreakingLevel = getEnchantmentLevel(item, "unbreaking");
      if (
        unbreakingLevel > 0 &&
        Math.random() >= 1 / (unbreakingLevel + 1)
      ) {
        return true;
      }

      durabilityComp.damage = Math.min(durabilityComp.damage + 1, maxStopDamage);
      getEquippableComponent(player)?.setEquipment(EquipmentSlot.Offhand, item);

      if (durabilityComp.damage >= maxStopDamage) {
        playSoundSafe(player, "random.break", 1.0);
        return false;
      }
      return true;
    } catch {
      return true;
    }
  }
}
