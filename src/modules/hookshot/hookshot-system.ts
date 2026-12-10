import { Vector3Utils } from "@minecraft/math";
import {
  BlockRaycastHit,
  InputPermissionCategory,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import {
  getDirectionVector,
  isItemOnCooldown,
} from "../../lib/addon-utils";
import {
  motionSystem,
  PlayerStateManager,
} from "../../core";
import { HookRenderManager } from "../../core/render";
import { MOTION_OWNERS } from "../../core/motion-owners";
import { InertiaFlightSystem } from "../inertia-flight";
import {
  AfterEffectEndReason,
  AfterEffectType,
  AirUseRecord,
  AnchorPosition,
  HookshotContext,
  HookshotDefinition,
  HookshotId,
  HookshotState,
  UnhookOptions,
  UnhookReason,
} from "./types";
import {
  deleteActiveState,
  getActiveState,
  isStateAnchored,
  playSoundSafe,
  saveActiveState,
} from "./system/active-state";
import {
  endAfterEffect,
  endAllAfterEffects,
  getAfterEffect,
  isInertiaSuppressedByAfterEffects,
  isUseBlockedByAfterEffects,
  registerAfterEffect,
  startAfterEffect,
  tickAfterEffects,
} from "./system/after-effect";
import { updateProbingState } from "./system/air-probing";
import {
  clearAirUse,
  getAirUse,
  markAirEvent,
  recordAirAttach,
  registerHookshotAttachListener,
  tickAirUse,
} from "./system/air-use";
import { calculateAnchorPosition, isAnchorSupported } from "./system/anchor";
import {
  applyManagedCooldown,
  cleanupPlayerUsageCooldowns,
  clearUsageCooldownLocks,
  syncUsageCooldowns,
} from "./system/usage-cooldown-sync";
import {
  canManualReleaseHookshot,
  canUseHookshot,
  getUsableHookshotIds,
  HookshotUsageRule,
  registerUsageRule,
  shouldKeepHookOnSwitch,
} from "./system/usage-gate";
import {
  consumeHookshotDurability,
  hasSwitchedItem,
  registerHookshotDurabilityListener,
} from "./system/durability";
import {
  blockRightClickUntilRelease,
  clearHoldRightClickBlock,
  clearPendingRaycast,
  finishPendingRaycastOnRelease,
  getPendingRaycast,
  isRightClickBlockedUntilRelease,
  onHoldItemCompleteUse,
  onHoldItemReleaseUse,
  onHoldItemStartUse,
  onHoldItemStopUse,
  PendingRaycastState,
  processPendingRaycast,
  tickHoldRightClickBlock,
} from "./system/raycast-grace";
import {
  InputLockOwner,
  isInputLocked,
  isInputLockedBy,
  lockInput,
  registerInputLockCleanup,
  releaseAllInputLocks,
  setInputLocked,
  unlockInput,
} from "../../core/input-lock";
import { handleReelInput } from "./system/reel";
import {
  getRetractRemainingTicks,
  registerRetractEffect,
  resolveRetractConfig,
  RETRACT_EFFECT_ID,
  startRetract,
} from "./system/retract";
import { registerPoleSnapBrakeEffect } from "./system/pole-snap";
import {
  BallisticPrediction,
  configureBallisticShot,
  cancelBallisticShot,
  isBallisticInFlight,
  launchBallisticShot,
  predictBallisticShot,
  startBallisticReturn,
} from "./system/ballistic-shot";
import { applyHitAnchor, attachFromHit, shot, tryAttachDuringHold } from "./system/shot";
import { clearUseDebug, logUseDebug } from "./system/use-debug";
import {
  findPreviewAnchor,
  findShotTarget,
  ShotTarget,
  TargetingDefinition,
} from "./system/targeting";

export type {
  HookshotUsageRule,
  PendingRaycastState,
  ShotTarget,
  TargetingDefinition,
};

export type ActiveHookTicker = (
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
  isSwitched: boolean,
  ctx: HookshotContext,
) => boolean | void;

const LAST_USE_TICK_KEY = "hookshotLastUseTick";

/**
 * フックショットの共通エンジン。
 * 定義の登録・入力・解除・毎Tickループを受け持ち、発射・巻き取り・構え・格納などの処理は
 * `system/` の各ファイルへ委譲する調整役です。
 */
export class HookshotSystem {
  private static readonly ELYTRA_JUMP_LOCK_OWNER = "hookshot.elytraJumpLock";
  private static definitionsByItem = new Map<string, HookshotDefinition>();
  private static definitionsById = new Map<HookshotId, HookshotDefinition>();
  private static isInitialized = false;
  /** プレイヤー死亡時に呼ばれる後片付け処理（解除後も動き続ける状態の破棄用） */
  private static deathCleanups: Array<(player: Player) => void> = [];
  /** フック発射を監視するリスナー */
  private static shotListeners: Array<
    (player: Player, hookshotId: HookshotId) => void
  > = [];
  /** 定義登録時に検証を行うバリデータ */
  private static definitionValidators: Array<
    (def: HookshotDefinition) => void
  > = [];
  /** フック解除時（死亡含む）に呼ばれるリスナー */
  private static detachListeners: Array<
    (player: Player, state: HookshotState, reason: UnhookReason) => void
  > = [];
  /** アクティブなフックの毎 tick 処理に介入するティッカー */
  private static activeHookTickers: ActiveHookTicker[] = [];

  /**
   * フックショットの使用可能状態・解除可否・持ち替え維持ルールを登録します。
   */
  public static registerUsageRule(rule: HookshotUsageRule): void {
    registerUsageRule(rule);
  }

  /**
   * 登録済みフックショットの使用可能状態とアイテムクールタイム表示を即時同期します。
   */
  public static syncUsageCooldowns(player: Player): void {
    syncUsageCooldowns(player, this.definitionsById.values());
  }

  /**
   * 登録済みフックショット定義の一覧を返します。
   */
  public static getRegisteredDefinitions(): Iterable<HookshotDefinition> {
    return this.definitionsById.values();
  }

  /**
   * 登録済みフックショットのうち、現在プレイヤーが使用可能な ID の集合を返します。
   */
  public static getUsableHookshotIds(player: Player): ReadonlySet<HookshotId> {
    return getUsableHookshotIds(player, this.definitionsById.values());
  }

  /**
   * 指定フックショットを現在発射・使用できるかを判定します。
   */
  public static canUseHookshot(
    player: Player,
    def: HookshotDefinition,
  ): boolean {
    return canUseHookshot(player, def);
  }

  /**
   * フックショット定義の検証関数を登録します（既に登録済みの定義も即座に検証します）。
   */
  public static registerDefinitionValidator(
    validator: (def: HookshotDefinition) => void,
  ): void {
    this.definitionValidators.push(validator);
    for (const def of this.definitionsById.values()) {
      validator(def);
    }
  }

  /**
   * フック解除時（死亡による強制解除を含む）のリスナーを登録します。
   */
  public static registerDetachListener(
    listener: (
      player: Player,
      state: HookshotState,
      reason: UnhookReason,
    ) => void,
  ): void {
    this.detachListeners.push(listener);
  }

  /**
   * アクティブなフックの毎 tick 処理（持ち替え判定直後）に呼ばれるティッカーを登録します。
   * false を返すとその tick の後続処理を中断します。
   */
  public static registerActiveHookTicker(ticker: ActiveHookTicker): void {
    this.activeHookTickers.push(ticker);
  }

  /**
   * フック発射（クールダウン通過後）を監視するリスナーを登録します。
   */
  public static registerShotListener(
    listener: (player: Player, hookshotId: HookshotId) => void,
  ): void {
    this.shotListeners.push(listener);
  }

  /**
   * フック着弾を監視するリスナーを登録します。
   */
  public static registerAttachListener(
    listener: (player: Player, hookshotId: HookshotId) => void,
  ): void {
    registerHookshotAttachListener(listener);
  }

  /**
   * フックショットの耐久消費を監視するリスナーを登録します。
   */
  public static registerDurabilityConsumeListener(
    listener: (player: Player, amount: number) => void,
  ): void {
    registerHookshotDurabilityListener(listener);
  }

  /**
   * プレイヤー死亡時の後片付け処理を登録します。
   * フックの状態は死亡時の unhook（onDetach）で片付くため、ここには解除後も残る状態
   * （発射後の効果・空中連続使用カウントなど）の破棄を登録します。
   * アクティブなフックの有無にかかわらず、死亡時の unhook の後に呼ばれます。
   */
  public static registerDeathCleanup(cleanup: (player: Player) => void): void {
    this.deathCleanups.push(cleanup);
  }

  private static handlePlayerDeath(player: Player): void {
    clearHoldRightClickBlock(player);
    this.unhook(player, { reason: "death" });
    endAllAfterEffects(player, "death");
    clearAirUse(player);
    clearUsageCooldownLocks(player, this.definitionsById.values());
    for (const cleanup of this.deathCleanups) {
      try {
        cleanup(player);
      } catch {}
    }
  }

  private static readonly context: HookshotContext = {
    playSound: (player, soundId, pitch) => playSoundSafe(player, soundId, pitch),
    unhook: (player, options) => this.unhook(player, options),
    consumeDurability: (player, expectedItemTypeId, slotIndex) =>
      consumeHookshotDurability(player, expectedItemTypeId, slotIndex),
    setActiveState: (player, state) => saveActiveState(player, state),
    clearActiveState: (player) => deleteActiveState(player),
    startCooldown: (player, hookshotId, ticks) => {
      const targetDef = this.definitionsById.get(hookshotId);
      if (targetDef) applyManagedCooldown(player, targetDef, ticks);
    },
  };

  /**
   * 定義の cooldownCategory がクールダウン中なら、効果音を鳴らして true を返します。
   */
  private static isBlockedByCooldown(
    player: Player,
    def: HookshotDefinition,
  ): boolean {
    if (!def.cooldownCategory) return false;
    if (!isItemOnCooldown(player, def.cooldownCategory)) return false;
    playSoundSafe(player, def.cooldownBlockedSoundId);
    return true;
  }

  /**
   * 解除理由が「手動解除と同じ解除時アクション（射出・余韻など）を発動する」ものかを判定します。
   * 手動解除（manual）と、プレイヤーが意図して使うバーストチャージ（burstCharge）が該当します。
   */
  public static isManualRelease(reason: UnhookReason): boolean {
    return reason === "manual" || reason === "burstCharge";
  }

  public static isStateAnchored(state: HookshotState): boolean {
    return isStateAnchored(state);
  }

  /**
   * 格納アニメーション（余韻エフェクト "core.retract"）の最中かどうかを判定します。
   * 格納中はアクティブなフックがありません。
   */
  public static isRetracting(player: Player): boolean {
    return getAfterEffect(player, RETRACT_EFFECT_ID) !== null;
  }

  /**
   * フックショットの定義を登録します。
   */
  public static register(def: HookshotDefinition): void {
    for (const validator of this.definitionValidators) {
      validator(def);
    }
    this.definitionsByItem.set(def.itemTypeId, def);
    this.definitionsById.set(def.id, def);
  }

  /**
   * アイテム typeId から登録済みのフックショット定義を取得します。
   */
  public static getDefinitionByItem(
    itemTypeId: string,
  ): HookshotDefinition | undefined {
    return this.definitionsByItem.get(itemTypeId);
  }

  /**
   * フックショット ID から登録済みのフックショット定義を取得します。
   */
  public static getDefinitionById(
    hookshotId: HookshotId,
  ): HookshotDefinition | undefined {
    return this.definitionsById.get(hookshotId);
  }

  /**
   * 指定されたアイテム typeId が登録済みのフックショットアイテムかどうかを判定します。
   */
  public static isHookshotItem(itemTypeId: string): boolean {
    return this.definitionsByItem.has(itemTypeId);
  }

  /**
   * プレイヤーのアクティブなフックショット状態を取得します。
   */
  public static getActiveState(player: Player): HookshotState | null {
    return getActiveState(player);
  }

  /**
   * アンカー点に接するブロックのうち、空気・液体でないものが1つでも残っているかを判定します。
   * 詳細は system/anchor.ts の isAnchorSupported を参照。
   */
  public static isAnchorSupported(player: Player, anchor: Vector3): boolean {
    return isAnchorSupported(player, anchor);
  }

  /**
   * レイキャスト衝突結果からアンカー座標を計算します。
   */
  public static calculateAnchorPosition(
    dimensionId: string,
    origin: Vector3,
    direction: Vector3,
    hit: BlockRaycastHit,
    normal: Vector3 = getDirectionVector(hit.face),
  ): AnchorPosition {
    return calculateAnchorPosition(dimensionId, origin, direction, hit, normal);
  }

  /**
   * 空中使用記録（最後に着地してから、どのフックショットをどの順番で刺したか）を取得します。
   * 着地中（記録なし）なら null。集計には countAirAttaches などを使います。
   */
  public static getAirUse(player: Player): AirUseRecord | null {
    return getAirUse(player);
  }

  /**
   * 刺した記録とは別の出来事（elastic の解除時射出など）を空中使用記録に追加します。
   */
  public static markAirEvent(
    player: Player,
    hookshotId: HookshotId,
    tag: string,
  ): void {
    markAirEvent(player, hookshotId, tag);
  }

  /**
   * 余韻エフェクト（フックが外れた後も続く効果）の種類を登録します。
   */
  public static registerAfterEffect<TData>(type: AfterEffectType<TData>): void {
    registerAfterEffect(type);
  }

  /**
   * 余韻エフェクトを開始します。同じ種類があれば onDuplicate に従います。開始したら true。
   */
  public static startAfterEffect<TData>(
    player: Player,
    typeId: string,
    data: TData,
  ): boolean {
    return startAfterEffect(player, typeId, data);
  }

  /**
   * 余韻エフェクトの data を取得します。なければ null。
   */
  public static getAfterEffect<TData>(
    player: Player,
    typeId: string,
  ): TData | null {
    return getAfterEffect<TData>(player, typeId);
  }

  /**
   * 余韻エフェクトを終了します（省略時の理由は "manual"）。
   */
  public static endAfterEffect(
    player: Player,
    typeId: string,
    reason?: AfterEffectEndReason,
  ): void {
    endAfterEffect(player, typeId, reason);
  }

  /**
   * 入力の許可（ジャンプ・左右前後の移動・スニークなど）を、持ち主 owner として止める・戻します。
   * 同じ入力を複数の持ち主が止めていれば、全員が外すまで止まったまま。毎 tick 呼んでよい。
   * owner はフックショットの ID や余韻エフェクトの ID など、持ち主ごとに一意の名前にする。
   * 死亡・リスポーン・ログアウト・読み込み直しでは自動で戻る（続けたいなら次の tick に止め直す）。
   */
  public static setInputLocked(
    player: Player,
    owner: InputLockOwner,
    categories: InputPermissionCategory | readonly InputPermissionCategory[],
    locked: boolean,
  ): void {
    setInputLocked(player, owner, categories, locked);
  }

  /** 入力 categories を持ち主 owner として止めます（すでに止めていれば何もしない） */
  public static lockInput(
    player: Player,
    owner: InputLockOwner,
    categories: InputPermissionCategory | readonly InputPermissionCategory[],
  ): void {
    lockInput(player, owner, categories);
  }

  /** 持ち主 owner の入力のロックを外します（categories を省くと owner の全部） */
  public static unlockInput(
    player: Player,
    owner: InputLockOwner,
    categories?: InputPermissionCategory | readonly InputPermissionCategory[],
  ): void {
    unlockInput(player, owner, categories);
  }

  /** 持ち主 owner が入力 category（省くとどれか1つでも）を止めているか */
  public static isInputLockedBy(
    player: Player,
    owner: InputLockOwner,
    category?: InputPermissionCategory,
  ): boolean {
    return isInputLockedBy(player, owner, category);
  }

  /** 入力 category を誰かが止めているか */
  public static isInputLocked(
    player: Player,
    category: InputPermissionCategory,
  ): boolean {
    return isInputLocked(player, category);
  }

  /** 持ち主にかかわらず、プレイヤーの入力のロックをすべて外します */
  public static releaseAllInputLocks(player: Player): void {
    releaseAllInputLocks(player);
  }

  /**
   * 視線の先から狙い先を求めます（anchorMode・validateTarget を反映）。
   * customShot のフックも、レイキャストとアンカー計算はこれを使います。
   */
  public static findShotTarget(
    player: Player,
    def: TargetingDefinition,
    maxDistance?: number,
  ): ShotTarget | null {
    return findShotTarget(player, def, maxDistance);
  }

  /**
   * 山なり発射（def.ballistic）で、今の視線で撃ったときに着弾できるかと飛翔時間を予測します。
   */
  public static predictBallisticShot(
    player: Player,
    def: HookshotDefinition,
  ): BallisticPrediction | null {
    return predictBallisticShot(player, def);
  }

  /** そのフックショットの装置が山なりに飛んでいる最中か */
  public static isBallisticInFlight(
    player: Player,
    hookshotId: HookshotId,
  ): boolean {
    return isBallisticInFlight(player, hookshotId);
  }

  /** 飛んでいる装置を取り消します（何も起きずに消える）。飛翔中のクールタイムも終える */
  public static cancelBallisticShot(
    player: Player,
    hookshotId: HookshotId,
  ): void {
    cancelBallisticShot(player, hookshotId);
  }

  /**
   * 装置を山なりに発射します（飛翔時間ぶんのクールタイム・発射音）。着弾すると def.onBallisticLand を呼ぶ。
   * 返り値は飛翔時間 (ticks)。def.ballistic がなければ null。
   */
  public static launchBallisticShot(
    player: Player,
    def: HookshotDefinition,
    prediction?: BallisticPrediction | null,
  ): number | null {
    return launchBallisticShot(
      player,
      def,
      prediction === undefined ? predictBallisticShot(player, def) : prediction,
    );
  }

  /**
   * 回収: 装置が from からまっすぐ手元へ戻る見た目と、戻るまでのクールタイムを始めます。
   * つながりの解除は呼び出し側で行う。返り値は戻るまでの tick 数（0 なら即時回収）。
   */
  public static startBallisticReturn(
    player: Player,
    def: HookshotDefinition,
    from: Vector3,
  ): number {
    return startBallisticReturn(player, def, from);
  }

  /**
   * HUD の距離表示用に、狙い先のアンカーと着弾できるかを求めます（previewAnchor があればそれを使う）。
   */
  public static findPreviewAnchor(
    player: Player,
    def: TargetingDefinition,
    maxDistance: number,
  ): { anchor: Vector3; valid: boolean } | null {
    return findPreviewAnchor(player, def, maxDistance);
  }

  public static getPendingRaycast(player: Player): PendingRaycastState | null {
    return getPendingRaycast(player);
  }

  /**
   * フックを解除します。
   */
  public static unhook(player: Player, options?: UnhookOptions): void {
    clearPendingRaycast(player);

    const state = getActiveState(player);
    if (!state) return;

    const reason = options?.reason ?? "hook";
    logUseDebug(player, "unhook", `id=${state.hookshotId} reason=${reason}`);
    if (reason === "death") {
      for (const listener of this.detachListeners) {
        try {
          listener(player, state, "death");
        } catch {}
      }
      this.releaseOnDeath(player, state);
      return;
    }
    const def = this.definitionsById.get(state.hookshotId);
    const resolvedOptions = { ...options, reason };

    if (
      def?.onBeforeDetach?.(player, state, resolvedOptions, this.context) ===
      false
    ) {
      return;
    }
    for (const listener of this.detachListeners) {
      try {
        listener(player, state, reason);
      } catch {}
    }
    def?.onDetach?.(player, state, this.context, reason);

    if (def && isStateAnchored(state)) {
      if (options?.overrideSoundId) {
        playSoundSafe(player, options.overrideSoundId);
      } else if (def.detachSoundId) {
        playSoundSafe(player, def.detachSoundId);
      }
      if (def.consumeDurabilityOnDetach !== false) {
        consumeHookshotDurability(player, def.itemTypeId, state.slotIndex);
      }
    }

    // 格納アニメーションは余韻エフェクトとして続け、アクティブなフックの状態は消す
    if (
      def?.retract &&
      !options?.skipRetract &&
      player.dimension.id === state.anchor.dimensionId
    ) {
      startRetract(
        player,
        state,
        resolveRetractConfig(state, def),
        def.wireStyle,
      );
    }

    deleteActiveState(player);
    setInputLocked(
      player,
      this.ELYTRA_JUMP_LOCK_OWNER,
      InputPermissionCategory.Jump,
      false,
    );
    this.syncUsageCooldowns(player);
  }

  /**
   * 死亡時の強制解除。各フックの判定には頼らず、コア側で次を保証します:
   * 解除拒否は無視し、onBeforeDetach・効果音・耐久値消費・格納アニメーションは行わず、
   * クリーンアップ（onDetach）のみ実行して状態を破棄します。
   * 格納中の格納アニメーションは、余韻エフェクトとしてコアが reason: "death" で終了させます。
   */
  private static releaseOnDeath(player: Player, state: HookshotState): void {
    const def = this.definitionsById.get(state.hookshotId);
    try {
      def?.onDetach?.(player, state, this.context, "death");
    } catch {}

    deleteActiveState(player);
    setInputLocked(
      player,
      this.ELYTRA_JUMP_LOCK_OWNER,
      InputPermissionCategory.Jump,
      false,
    );
    this.syncUsageCooldowns(player);
  }

  /**
   * フックを発射・接続します。
   */
  public static shot(player: Player, def: HookshotDefinition): boolean {
    if (!canUseHookshot(player, def)) return false;
    if (this.isBlockedByCooldown(player, def)) return false;
    for (const listener of this.shotListeners) {
      listener(player, def.id);
    }
    return shot(player, def, this.context);
  }

  /**
   * フックのトグル処理（排他制御対応）
   */
  public static toggleHook(player: Player, def: HookshotDefinition): void {
    const pending = getPendingRaycast(player);
    if (pending) {
      clearPendingRaycast(player);
      if (pending.hookshotId === def.id) {
        return;
      }
    }

    const currentState = getActiveState(player);

    if (currentState) {
      if (currentState.hookshotId === def.id) {
        if (!canManualReleaseHookshot(player, currentState, def)) {
          return;
        }
        if (def.onToggleWhileActive) {
          if (this.isBlockedByCooldown(player, def)) return;
          if (def.onToggleWhileActive(player, currentState, this.context)) {
            return;
          }
        }
        this.unhook(player, { reason: "manual" });
        blockRightClickUntilRelease(player, def);
        return;
      } else {
        this.unhook(player, { reason: "switchHook" });
        // 解除で格納アニメーションなどが始まり、使用が止められていれば撃たない
        if (!canUseHookshot(player, def)) return;
        this.shot(player, def);
        return;
      }
    }

    this.shot(player, def);
  }

  /**
   * 右クリックイベントの共通ハンドラ
   */
  private static handleUse(player: Player, itemTypeId?: string): void {
    if (!itemTypeId) return;

    const def = this.definitionsByItem.get(itemTypeId);
    if (!def) return;
    if (isRightClickBlockedUntilRelease(player, def)) {
      logUseDebug(player, "handleUse.BLOCKED", `id=${def.id}`);
      return;
    }
    if (!canUseHookshot(player, def)) {
      logUseDebug(player, "handleUse.CANT_USE", `id=${def.id}`);
      return;
    }

    const lastTick = PlayerStateManager.get<number | null>(
      player.id,
      LAST_USE_TICK_KEY,
      null,
    );
    if (lastTick === system.currentTick) {
      logUseDebug(player, "handleUse.SAME_TICK", `id=${def.id}`);
      return;
    }
    PlayerStateManager.set(player.id, LAST_USE_TICK_KEY, system.currentTick);

    logUseDebug(
      player,
      "handleUse.toggle",
      `id=${def.id} active=${getActiveState(player)?.hookshotId ?? "none"}`,
    );
    this.toggleHook(player, def);
  }

  /**
   * システム初期化・イベント購読開始
   */
  public static init(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    registerInputLockCleanup();
    InertiaFlightSystem.init();
    InertiaFlightSystem.registerSuppressor((player) => {
      const state = getActiveState(player);
      return state !== null && isStateAnchored(state);
    });
    InertiaFlightSystem.registerSuppressor((player) =>
      isInertiaSuppressedByAfterEffects(player),
    );
    this.registerDeathCleanup((player) => InertiaFlightSystem.stop(player));
    registerRetractEffect((id) => this.definitionsById.get(id));
    registerPoleSnapBrakeEffect();
    configureBallisticShot((id) => this.definitionsById.get(id), this.context);
    registerUsageRule({
      id: "core.afterEffect",
      canUse: (player) => !isUseBlockedByAfterEffects(player),
      getLockDurationTicks: (player) => getRetractRemainingTicks(player),
    });

    world.afterEvents.itemUse.subscribe((event) => {
      const itemTypeId = event.itemStack?.typeId;
      logUseDebug(event.source, "evt.itemUse", `item=${itemTypeId ?? "none"}`);
      if (!itemTypeId) return;
      const def = this.definitionsByItem.get(itemTypeId);
      if (def?.holdRaycast) return;
      this.handleUse(event.source, itemTypeId);
    });

    world.afterEvents.itemStartUse.subscribe((event) => {
      const itemTypeId = event.itemStack.typeId;
      logUseDebug(
        event.source,
        "evt.itemStartUse",
        `item=${itemTypeId} dur=${event.useDuration}`,
      );
      const def = this.definitionsByItem.get(itemTypeId);
      if (!def?.holdRaycast) return;
      onHoldItemStartUse(event.source);
      this.handleUse(event.source, itemTypeId);
    });

    world.afterEvents.itemStartUseOn.subscribe((event) => {
      logUseDebug(
        event.source,
        "evt.itemStartUseOn",
        `item=${event.itemStack?.typeId ?? "none"} block=${event.block.typeId}`,
      );
      this.handleUse(event.source, event.itemStack?.typeId);
    });

    world.afterEvents.itemReleaseUse.subscribe((event) => {
      logUseDebug(
        event.source,
        "evt.itemReleaseUse",
        `item=${event.itemStack?.typeId ?? "none"} dur=${event.useDuration}`,
      );
      onHoldItemReleaseUse(event.source);
      finishPendingRaycastOnRelease(event.source, (id) =>
        this.definitionsById.get(id),
      );
    });

    world.afterEvents.itemCompleteUse.subscribe((event) => {
      logUseDebug(
        event.source,
        "evt.itemCompleteUse",
        `item=${event.itemStack.typeId} dur=${event.useDuration}`,
      );
      const missedDef = finishPendingRaycastOnRelease(event.source, (id) =>
        this.definitionsById.get(id),
      );
      if (missedDef) {
        blockRightClickUntilRelease(event.source, missedDef);
      }
      onHoldItemCompleteUse(event.source);
    });

    world.afterEvents.itemStopUse.subscribe((event) => {
      logUseDebug(
        event.source,
        "evt.itemStopUse",
        `item=${event.itemStack?.typeId ?? "none"} dur=${event.useDuration}`,
      );
      onHoldItemStopUse(event.source, (id) => this.definitionsById.get(id));
      finishPendingRaycastOnRelease(event.source, (id) =>
        this.definitionsById.get(id),
      );
    });

    world.afterEvents.itemStopUseOn.subscribe((event) => {
      logUseDebug(
        event.source,
        "evt.itemStopUseOn",
        `item=${event.itemStack?.typeId ?? "none"} block=${event.block.typeId}`,
      );
    });

    world.afterEvents.entityDie.subscribe(
      (event) => {
        const entity = event.deadEntity;
        if (entity instanceof Player) {
          this.handlePlayerDeath(entity);
        }
      },
      { entityTypes: ["minecraft:player"] },
    );

    world.afterEvents.playerLeave.subscribe((event) => {
      cleanupPlayerUsageCooldowns(event.playerId);
      clearUseDebug(event.playerId);
    });

    system.runInterval(() => {
      for (const player of world.getAllPlayers()) {
        // 処理順: 右クリックブロック更新 → 空中使用記録 → アクティブなフック → 余韻エフェクト → クールタイム同期
        // （アクティブなフックを先にして、新しいフックによる余韻の終了を同じTickに判定する）
        tickHoldRightClickBlock(player, (id) => this.definitionsById.get(id));
        tickAirUse(player, getActiveState(player) !== null);
        this.tickActiveHook(player);
        tickAfterEffects(player, getActiveState(player) !== null);
        this.syncUsageCooldowns(player);
      }
    });
  }

  private static updateElytraJumpLock(
    player: Player,
    state: HookshotState | null,
    def?: HookshotDefinition,
  ): void {
    const mode = def?.elytraJumpLock ?? "none";
    const anchored = state !== null && isStateAnchored(state);
    const locked =
      anchored &&
      (mode === "allowDeploy"
        ? player.isGliding
        : mode === "fixed"
          ? !player.isOnGround || player.isGliding
          : false);
    setInputLocked(
      player,
      this.ELYTRA_JUMP_LOCK_OWNER,
      InputPermissionCategory.Jump,
      locked,
    );
  }

  /**
   * 1人分のアクティブなフックを1Tick進めます。
   */
  private static tickActiveHook(player: Player): void {
    const state = getActiveState(player);
    if (!state) {
      this.updateElytraJumpLock(player, null);
      processPendingRaycast(
        player,
        (id) => this.definitionsById.get(id),
        (p, def) => tryAttachDuringHold(p, def, this.context),
      );
      return;
    }

    if (player.dimension.id !== state.anchor.dimensionId) {
      this.unhook(player, { reason: "dimension" });
      return;
    }

    const def = this.definitionsById.get(state.hookshotId);
    if (!def) {
      this.updateElytraJumpLock(player, null);
      return;
    }
    this.updateElytraJumpLock(player, state, def);

    // customShot で独自に着弾するフックは、初めて着弾状態になったTickに空中使用記録へ追加する
    if (!state.airUseRecorded && isStateAnchored(state)) {
      recordAirAttach(player, state.hookshotId);
      state.airUseRecorded = true;
      saveActiveState(player, state);
    }

    const isSwitched = hasSwitchedItem(player, def.itemTypeId, state.slotIndex);
    if (isSwitched && !shouldKeepHookOnSwitch(player, state, def)) {
      this.unhook(player, { reason: "switchItem" });
      // onBeforeDetach で拒否された場合だけ、通常どおり更新を続ける
      if (!getActiveState(player)) return;
    }

    for (const ticker of this.activeHookTickers) {
      if (ticker(player, state, def, isSwitched, this.context) === false) {
        return;
      }
    }

    const wasReelingIn = !!state.isReelingIn;
    const activeReelMode = def.reel
      ? handleReelInput(player, state, def, this.context)
      : null;

    if (def.onTick) {
      const keep = def.onTick(
        player,
        state,
        { activeReelMode, wasReelingIn },
        this.context,
      );
      if (keep === false) {
        return;
      }
    }

    if (!isStateAnchored(state)) {
      updateProbingState(player, state, def, (hit, origin, direction) =>
        applyHitAnchor(player, state, def, hit, origin, direction, this.context),
      );
    }

    if (isStateAnchored(state)) {
      if (def.detachOnAnchorBroken && !isAnchorSupported(player, state.anchor)) {
        this.unhook(player, { reason: "anchorBroken" });
        // onBeforeDetach で拒否された場合は通常どおり更新を続け、次Tickで再判定する
        if (!getActiveState(player)) return;
      }

      if (def.shouldDetach) {
        const distance = Vector3Utils.distance(player.location, state.anchor);
        const detachResult = def.shouldDetach(player, state, distance);
        if (detachResult.detach) {
          this.unhook(player, detachResult.options);
          return;
        }
      }



      if (def.render) {
        def.render(player, state);
      } else {
        HookRenderManager.renderHookshot(
          player,
          state.anchor,
          state.hookshotId,
          def.wireStyle,
          state.currentLength,
          def.getWireAxis?.(state) ?? state.normal,
        );
      }
    } else {
      HookRenderManager.renderHookshot(
        player,
        state.anchor,
        state.hookshotId,
        def.wireStyle,
        undefined,
        undefined,
      );
    }
  }
}
