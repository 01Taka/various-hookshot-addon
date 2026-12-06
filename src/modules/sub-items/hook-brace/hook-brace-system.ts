import {
  EntitySwingSource,
  EquipmentSlot,
  GameMode,
  ItemComponentTypes,
  ItemDurabilityComponent,
  ItemStack,
  Player,
  system,
  world,
} from "@minecraft/server";
import {
  getEnchantmentLevel,
  getEquipmentItem,
  getEquippableComponent,
  getItemDurability,
  isSneakButtonPressed,
} from "../../../lib/addon-utils";
import { HookshotSystem } from "../../hookshot/hookshot-system";
import { ANTI_GRAVITY_FIELD_EFFECT_ID } from "../../hookshot/hooks/anti-gravity/type";
import { getAfterEffect } from "../../hookshot/system/after-effect";
import {
  hasSwitchedItem,
  matchesExpectedItemType,
} from "../../hookshot/system/durability";
import {
  HookInputAllowance,
  HookInputSource,
  registerHookInputFilter,
} from "../../hookshot/system/hook-input";
import { refreshMiningHaste } from "../../hookshot/system/mining-haste";
import {
  HookBraceBehavior,
  HookshotContext,
  HookshotDefinition,
  HookshotState,
} from "../../hookshot/types";
import {
  HOOK_BRACE_DURABILITY_INTERVAL_TICKS,
  HOOK_BRACE_HASTE_AIRBORNE_DELAY_TICKS,
  HOOK_BRACE_HASTE_AMPLIFIER,
  HOOK_BRACE_HASTE_DURATION_TICKS,
  HOOK_BRACE_ITEM_ID,
  HOOK_BRACE_MAX_HOLD_TICKS,
  HOOK_BRACE_RELEASE_SOUND_ID,
  HOOK_BRACE_SHIFT_RELEASE_TICKS,
  HOOK_BRACE_SIGNAL_SOUND_ID,
  HOOK_BRACE_WARN_REMAINING_TICKS,
} from "./config";

export type HookBraceInputSource = HookInputSource;
export type SwitchedInputAllowance = HookInputAllowance;

interface SwitchedPlayerRuntime {
  holdTicks: number;
  airborneTicks: number;
  shiftHoldTicks: number;
  /** Shift 長押しによる解除カウントダウン中か（クールタイム減算表示用） */
  isReleasingCountdown: boolean;
  /** stagedSneakHold: 固定中から押し始めた／固定を外した直後の Shift 押しっぱなしでの解除をロック */
  stagedReleaseLocked: boolean;
  /** Shift が一度でも離されたことを確認するための前 tick 状態 */
  prevSneakPressed: boolean;
}

const braceLockedPlayers = new Set<string>();
const braceLockStartTickByPlayer = new Map<string, number>();
const switchedRuntimeByPlayer = new Map<string, SwitchedPlayerRuntime>();

function getOrCreateRuntime(playerId: string): SwitchedPlayerRuntime {
  let rt = switchedRuntimeByPlayer.get(playerId);
  if (!rt) {
    rt = {
      holdTicks: 0,
      airborneTicks: 0,
      shiftHoldTicks: 0,
      isReleasingCountdown: false,
      stagedReleaseLocked: false,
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
  private static isInitialized = false;

  /**
   * フックブレースシステムを初期化し、HookshotSystem の各種拡張ポイントへ登録します。
   */
  public static init(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    HookshotSystem.registerDefinitionValidator((def) =>
      this.validateDefinition(def),
    );

    HookshotSystem.registerUsageRule({
      id: "subItem.hookBrace",
      // 固定モード中はすべてのフックショットの使用を禁止する（クールタイム表示統一）
      canUse: (player) => !this.isBraceModeActive(player),
      // Shift 解除カウントダウン中は残り解除時間、通常時は 20 秒（または残り耐久の持続時間）を返す
      getLockDurationTicks: (player) => {
        const rt = switchedRuntimeByPlayer.get(player.id);
        if (rt?.isReleasingCountdown) {
          return Math.max(
            1,
            HOOK_BRACE_SHIFT_RELEASE_TICKS - rt.shiftHoldTicks,
          );
        }
        const holdTicks = rt?.holdTicks ?? 0;
        const maxHoldRemaining = Math.max(
          1,
          HOOK_BRACE_MAX_HOLD_TICKS - holdTicks,
        );
        const durabilityRemaining = this.getRemainingDurabilityTicks(
          player,
          holdTicks,
        );
        if (durabilityRemaining !== undefined) {
          return Math.max(1, Math.min(maxHoldRemaining, durabilityRemaining));
        }
        return maxHoldRemaining;
      },
      // 固定モード中は同じフックショットでの右クリック解除も無効化する
      canManualRelease: (player) => !this.isBraceModeActive(player),
      // 固定モード ON かつ元スロットに元フックがあれば持ち替えても維持する
      keepOnSwitch: (player, state, def) =>
        this.canKeepHookOnSwitch(
          player,
          HookshotSystem.getDefinitionItemTypeIds(def),
          state.slotIndex,
        ),
    });

    HookshotSystem.registerDetachListener((player) => {
      this.resetSwitchedRuntime(player);
    });

    HookshotSystem.registerActiveHookTicker(
      (player, state, def, isSwitched, ctx) => {
        if (!isSwitched && !this.isBraceModeActive(player)) {
          return true;
        }
        return this.tickSwitchedControl(player, state, def, ctx, !isSwitched);
      },
    );

    registerHookInputFilter("subItem.hookBrace", (player, def, slotIndex) => {
      const isEffectiveHolding =
        !hasSwitchedItem(
          player,
          HookshotSystem.getDefinitionItemTypeIds(def),
          slotIndex,
        ) && !this.isBraceModeActive(player);
      return this.getInputAllowance(player, def.brace, isEffectiveHolding);
    });

    world.afterEvents.playerSwingStart.subscribe((event) => {
      if (
        event.swingSource !== EntitySwingSource.Attack &&
        event.swingSource !== EntitySwingSource.Mine &&
        event.swingSource !== EntitySwingSource.None
      ) {
        return;
      }
      const state = HookshotSystem.getActiveState(event.player);
      if (!state) return;

      // 固定モード中に任意のフックショットで左クリックしたら接続を解除する
      if (this.isBraceModeActive(event.player)) {
        const startTick =
          braceLockStartTickByPlayer.get(event.player.id) ?? -1;
        if (system.currentTick <= startTick) return;
        const heldId = event.heldItemStack?.typeId;
        if (heldId && HookshotSystem.isHookshotItem(heldId)) {
          playSoundSafe(event.player, HOOK_BRACE_RELEASE_SOUND_ID, 1.0);
          HookshotSystem.unhook(event.player, { reason: "manual" });
        }
        return;
      }

      const def = HookshotSystem.getDefinitionById(state.hookshotId);
      if (!def) return;
      if (
        hasSwitchedItem(
          event.player,
          HookshotSystem.getDefinitionItemTypeIds(def),
          state.slotIndex,
        )
      ) {
        return;
      }
      this.enableBraceMode(event.player);
    });
  }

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
    expectedItemTypeId: string | readonly string[],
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
      return matchesExpectedItemType(item?.typeId, expectedItemTypeId);
    } catch {
      return false;
    }
  }

  /**
   * 固定モードが現在有効（ON かつ有効なフックブレース装備中）かを返します。
   */
  public static isBraceModeActive(player: Player): boolean {
    if (!braceLockedPlayers.has(player.id)) return false;
    return this.isEquipped(player);
  }

  /**
   * フックショットを持った状態での左クリックにより固定モードを ON にします。
   */
  public static enableBraceMode(player: Player): boolean {
    if (!this.isEquipped(player)) {
      this.resetSwitchedRuntime(player);
      HookshotSystem.syncUsageCooldowns(player);
      return false;
    }
    braceLockedPlayers.add(player.id);
    braceLockStartTickByPlayer.set(player.id, system.currentTick);
    switchedRuntimeByPlayer.delete(player.id);
    playSoundSafe(player, HOOK_BRACE_SIGNAL_SOUND_ID, 1.25);
    HookshotSystem.syncUsageCooldowns(player);
    return true;
  }

  /**
   * 持ち替え時にフック接続を維持できるかを判定します。
   * 固定モードが ON かつオフハンドにブレースがあり、元スロットに元フックがあれば維持します。
   */
  public static canKeepHookOnSwitch(
    player: Player,
    expectedItemTypeId: string | readonly string[],
    slotIndex?: number,
  ): boolean {
    if (!this.isBraceModeActive(player)) return false;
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
    }>(player, ANTI_GRAVITY_FIELD_EFFECT_ID);
    if (!data) return false;
    return !!(data.body || data.field || data.pending);
  }

  /**
   * 持ち替え中に各フックショットの Jump / Shift 入力を許可するかを返します。
   * フックを手に持っている場合は常に両方 true を返します。
   */
  public static getInputAllowance(
    player: Player,
    brace: HookBraceBehavior,
    isHoldingHookshot: boolean,
  ): SwitchedInputAllowance {
    if (isHoldingHookshot) {
      return { jump: true, sneak: true };
    }
    if (!this.isEquipped(player) || this.isAntiGravityActive(player)) {
      return { jump: false, sneak: false };
    }
    return { jump: brace.input.jump, sneak: brace.input.sneak };
  }

  /**
   * 固定モードおよび持ち替え中のプレイヤー状態をリセットします（通常戻し時・解除時）。
   */
  public static resetSwitchedRuntime(player: Player): void {
    braceLockedPlayers.delete(player.id);
    braceLockStartTickByPlayer.delete(player.id);
    switchedRuntimeByPlayer.delete(player.id);
  }

  /**
   * 固定モード中の毎 tick 更新処理（耐久消費・採掘速度上昇・Shift 解除）。
   * @returns 接続を継続する場合 true、耐久切れや Shift 解除で終了した場合 false
   */
  public static tickSwitchedControl(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
    ctx: HookshotContext,
    isHoldingOriginalHook = false,
  ): boolean {
    const unhook = ctx.unhook;
    const equippedItem = this.getEquippedItem(player);
    if (!equippedItem) {
      this.resetSwitchedRuntime(player);
      if (!isHoldingOriginalHook) {
        unhook(player, { reason: "switchItem" });
        return false;
      }
      return true;
    }

    const rt = getOrCreateRuntime(player.id);
    rt.holdTicks += 1;

    // 20秒の時間制限: 終了前に予告音を鳴らし、到達したら自動解除する
    const remainingHoldTicks = HOOK_BRACE_MAX_HOLD_TICKS - rt.holdTicks;
    if (
      (HOOK_BRACE_WARN_REMAINING_TICKS as readonly number[]).includes(
        remainingHoldTicks,
      )
    ) {
      playSoundSafe(player, HOOK_BRACE_SIGNAL_SOUND_ID, 1.5);
    }
    if (remainingHoldTicks <= 0) {
      playSoundSafe(player, HOOK_BRACE_RELEASE_SOUND_ID, 1.0);
      this.resetSwitchedRuntime(player);
      unhook(player, { reason: "manual" });
      return false;
    }

    // 20 tick ごとに耐久消費（残り耐久 1 で停止）
    if (rt.holdTicks % HOOK_BRACE_DURABILITY_INTERVAL_TICKS === 0) {
      const stillUsable = this.consumeDurability(player, equippedItem);
      if (!stillUsable) {
        this.resetSwitchedRuntime(player);
        if (!isHoldingOriginalHook) {
          unhook(player, { reason: "switchItem" });
          return false;
        }
        return true;
      }
    }

    // 地面から離れて 20 tick 以上経過している場合のみ採掘速度上昇（レベル 5・5 tick）を付与
    if (player.isOnGround) {
      rt.airborneTicks = 0;
    } else {
      rt.airborneTicks += 1;
      if (rt.airborneTicks >= HOOK_BRACE_HASTE_AIRBORNE_DELAY_TICKS) {
        refreshMiningHaste(
          player,
          HOOK_BRACE_HASTE_AMPLIFIER,
          HOOK_BRACE_HASTE_DURATION_TICKS,
        );
      }
    }

    // 反重力効果中は Shift 解除をすべて抑止（Jump / Shift は反重力の上昇・下降に使う）
    if (this.isAntiGravityActive(player)) {
      rt.shiftHoldTicks = 0;
      rt.isReleasingCountdown = false;
      rt.stagedReleaseLocked = false;
      rt.prevSneakPressed = false;
      return true;
    }

    let sneakPressed = false;
    try {
      sneakPressed = isSneakButtonPressed(player);
    } catch {
      sneakPressed = false;
    }

    switch (def.brace.release) {
      case "sneakTap":
        // Shift を押した瞬間に解除
        if (sneakPressed && !rt.prevSneakPressed && !state.sneakConsumed) {
          this.resetSwitchedRuntime(player);
          unhook(player, { reason: "manual" });
          return false;
        }
        rt.prevSneakPressed = sneakPressed;
        return true;

      case "none":
        // Shift では解除しない
        rt.shiftHoldTicks = 0;
        rt.isReleasingCountdown = false;
        rt.prevSneakPressed = sneakPressed;
        return true;

      case "stagedSneakHold":
        return this.tickStagedSneakHold(player, state, def, ctx, rt, sneakPressed);

      case "sneakHold":
        return this.tickSneakHold(player, rt, sneakPressed, unhook);

      default: {
        // 新しい解除方法を追加したら、ここで扱わないと型エラーになる
        const unknownMode: never = def.brace.release;
        throw new Error(`Unknown hook brace release mode: ${String(unknownMode)}`);
      }
    }
  }

  /**
   * Shift を HOOK_BRACE_SHIFT_RELEASE_TICKS 押し続けたら解除します。
   */
  private static tickSneakHold(
    player: Player,
    rt: SwitchedPlayerRuntime,
    sneakPressed: boolean,
    unhook: HookshotContext["unhook"],
  ): boolean {
    if (!sneakPressed) {
      rt.shiftHoldTicks = 0;
      rt.isReleasingCountdown = false;
      rt.prevSneakPressed = false;
      return true;
    }

    rt.prevSneakPressed = true;
    rt.isReleasingCountdown = true;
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
   * 2段階の Shift 長押し（固定中の長押し→固定を外す→一度離してから再度長押し→解除）。
   */
  private static tickStagedSneakHold(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
    ctx: HookshotContext,
    rt: SwitchedPlayerRuntime,
    sneakPressed: boolean,
  ): boolean {
    if (!sneakPressed) {
      rt.shiftHoldTicks = 0;
      rt.isReleasingCountdown = false;
      rt.stagedReleaseLocked = false;
      rt.prevSneakPressed = false;
      return true;
    }

    const stage = def.braceStage;
    const lockedNow = stage ? stage.isLocked(state) : false;

    // 押し始めが固定状態だった場合は、短押しで固定が外れても同押しっぱなしでの解除を防ぐ
    if (!rt.prevSneakPressed && lockedNow) {
      rt.stagedReleaseLocked = true;
    }
    rt.prevSneakPressed = true;
    rt.isReleasingCountdown = !lockedNow && !rt.stagedReleaseLocked;

    rt.shiftHoldTicks += 1;
    if (rt.shiftHoldTicks >= HOOK_BRACE_SHIFT_RELEASE_TICKS) {
      rt.shiftHoldTicks = 0;
      if (lockedNow) {
        stage?.unlock(player, state, ctx);
        rt.stagedReleaseLocked = true;
        playSoundSafe(player, HOOK_BRACE_SIGNAL_SOUND_ID, 1.0);
      } else if (!rt.stagedReleaseLocked) {
        playSoundSafe(player, HOOK_BRACE_RELEASE_SOUND_ID, 1.0);
        this.resetSwitchedRuntime(player);
        ctx.unhook(player, { reason: "manual" });
        return false;
      }
    }
    return true;
  }

  /**
   * 定義のフックブレース設定に矛盾がないか確認します（HookshotSystem.register から呼ぶ）。
   * 設定漏れでそのフックショットだけ効かない状態を、起動時のエラーで気付けるようにします。
   */
  public static validateDefinition(def: HookshotDefinition): void {
    const brace = (def as Partial<HookshotDefinition>).brace;
    if (!brace) {
      throw new Error(
        `[HookBrace] hookshot "${def.id}" has no brace setting (input / release).`,
      );
    }
    if (brace.release === "stagedSneakHold" && !def.braceStage) {
      throw new Error(
        `[HookBrace] hookshot "${def.id}" uses release "stagedSneakHold" but has no braceStage.`,
      );
    }
  }

  /**
   * 残り耐久値から算出される固定モード持続可能 tick 数を返します（クリエイティブや耐久なしは undefined）。
   */
  private static getRemainingDurabilityTicks(
    player: Player,
    holdTicks: number,
  ): number | undefined {
    if (player.getGameMode() === GameMode.Creative) return undefined;
    const item = this.getEquippedItem(player);
    if (!item) return 0;
    const durability = getItemDurability(item);
    if (!durability) return undefined;
    const usablePoints = durability.maxDurability - 1 - durability.damage;
    if (usablePoints <= 0) return 0;
    const ticksUntilNextConsume =
      HOOK_BRACE_DURABILITY_INTERVAL_TICKS -
      (holdTicks % HOOK_BRACE_DURABILITY_INTERVAL_TICKS);
    return (
      ticksUntilNextConsume +
      (usablePoints - 1) * HOOK_BRACE_DURABILITY_INTERVAL_TICKS
    );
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
