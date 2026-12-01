import { Vector3Utils } from "@minecraft/math";
import {
  BlockRaycastHit,
  EntityComponentTypes,
  EquipmentSlot,
  GameMode,
  ItemComponentTypes,
  ItemStack,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import {
  getDirectionVector,
  getMainhandItem,
  isInputButtonPressed,
  isSneakButtonPressed,
  PlayerStateManager,
} from "../../lib/addon-utils";
import { HookRenderManager, LineRenderer, WireStyle } from "../render";
import { InertiaFlightSystem } from "../inertia-flight";
import {
  ANCHOR_CONTACT_EPSILON,
  PROJECTION_FALLBACK_DISTANCE,
  RETRACT_END_MIN_DISTANCE,
  RETRACT_START_MIN_DISTANCE,
} from "./constants";
import {
  AirProbingConfig,
  AirProbingState,
  AnchorPosition,
  ContinuousReelState,
  HookshotContext,
  HookshotDefinition,
  HookshotId,
  HookshotState,
  ReelConfig,
  ReelMode,
  RetractConfig,
  RetractState,
  StepReelState,
  UnhookOptions,
  UnhookReason,
} from "./types";

const ACTIVE_HOOK_KEY = "hookshotActiveState";
const PENDING_RAYCAST_KEY = "hookshotPendingRaycast";
const LAST_USE_TICK_KEY = "hookshotLastUseTick";

export interface PendingRaycastState {
  hookshotId: HookshotId;
  slotIndex?: number;
  remainingTicks: number;
  dimensionId: string;
}

export class HookshotSystem {
  private static definitionsByItem = new Map<string, HookshotDefinition>();
  private static definitionsById = new Map<HookshotId, HookshotDefinition>();
  private static isInitialized = false;
  /** フックショットの使用（発射・解除）を一時的に禁止する判定関数 */
  private static useBlockers: Array<(player: Player) => boolean> = [];

  /**
   * フックショットの使用を一時的に禁止する判定関数を登録します（例: 大砲の発射直後）。
   */
  public static registerUseBlocker(
    predicate: (player: Player) => boolean,
  ): void {
    this.useBlockers.push(predicate);
  }

  /** プレイヤー死亡時に呼ばれる後片付け処理（解除後も動き続ける状態の破棄用） */
  private static deathCleanups: Array<(player: Player) => void> = [];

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
    this.unhook(player, { reason: "death" });
    for (const cleanup of this.deathCleanups) {
      try {
        cleanup(player);
      } catch {}
    }
  }

  private static readonly context: HookshotContext = {
    playSound: (player, soundId, pitch) =>
      this.playSoundSafe(player, soundId, pitch),
    unhook: (player, options) => this.unhook(player, options),
    consumeDurability: (player, expectedItemTypeId, slotIndex) =>
      this.consumeHookshotDurability(player, expectedItemTypeId, slotIndex),
    setActiveState: (player, state) =>
      PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state),
    clearActiveState: (player) =>
      PlayerStateManager.delete(player.id, ACTIVE_HOOK_KEY),
  };

  /**
   * 解除理由が「手動解除と同じ解除時アクション（射出・余韻など）を発動する」ものかを判定します。
   * 手動解除（manual）と、プレイヤーが意図して使うバーストチャージ（burstCharge）が該当します。
   */
  public static isManualRelease(reason: UnhookReason): boolean {
    return reason === "manual" || reason === "burstCharge";
  }

  public static isStateAnchored(state: HookshotState): boolean {
    return "isAnchored" in state
      ? (state as AirProbingState).isAnchored !== false
      : true;
  }

  public static isStateRetracting(state: HookshotState): boolean {
    return (
      "isRetracting" in state && !!(state as RetractState).isRetracting
    );
  }

  private static isStateAutoExtending(state: HookshotState): boolean {
    return (
      "isAutoExtending" in state &&
      !!(state as AirProbingState).isAutoExtending
    );
  }

  /**
   * フックショットの定義を登録します。
   */
  public static register(def: HookshotDefinition): void {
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
    return PlayerStateManager.get<HookshotState | null>(
      player.id,
      ACTIVE_HOOK_KEY,
      null,
    );
  }

  /**
   * アンカー点に接するブロック（点を境界または内部に含むブロック。面上で1つ、辺で2つ以上、角で最大8つ）
   * のうち、空気・液体でないものが1つでも残っているかを判定します。
   * どのブロックに刺さっているかを1つに決めず、「点にまだ何か触れているか」で判断します。
   * ブロックを取得できない（チャンク未読み込みなど）場合は残っているとみなします。
   */
  public static isAnchorSupported(player: Player, anchor: Vector3): boolean {
    const axisCandidates = (value: number): number[] => {
      const base = Math.floor(value);
      if (value - base <= ANCHOR_CONTACT_EPSILON) return [base, base - 1];
      if (base + 1 - value <= ANCHOR_CONTACT_EPSILON) return [base, base + 1];
      return [base];
    };

    for (const x of axisCandidates(anchor.x)) {
      for (const y of axisCandidates(anchor.y)) {
        for (const z of axisCandidates(anchor.z)) {
          try {
            const block = player.dimension.getBlock({ x, y, z });
            if (!block || (!block.isAir && !block.isLiquid)) return true;
          } catch {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * フックを解除します。
   */
  public static unhook(player: Player, options?: UnhookOptions): void {
    this.clearPendingRaycast(player);

    const state = this.getActiveState(player);
    if (!state) return;

    const reason = options?.reason ?? "hook";
    if (reason === "death") {
      this.releaseOnDeath(player, state);
      return;
    }
    if (this.isStateRetracting(state)) return;

    const def = this.definitionsById.get(state.hookshotId);
    const resolvedOptions = { ...options, reason };

    if (
      def?.onBeforeDetach?.(player, state, resolvedOptions, this.context) ===
      false
    ) {
      return;
    }
    def?.onDetach?.(player, state, this.context, reason);

    const isAnchored = this.isStateAnchored(state);
    if (def && isAnchored) {
      if (options?.overrideSoundId) {
        this.playSoundSafe(player, options.overrideSoundId);
      } else if (def.detachSoundId) {
        this.playSoundSafe(player, def.detachSoundId);
      }
      if (def.consumeDurabilityOnDetach !== false) {
        this.consumeHookshotDurability(player, def.itemTypeId, state.slotIndex);
      }
    }

    if (
      def?.retract &&
      player.dimension.id === state.anchor.dimensionId &&
      this.startRetract(
        player,
        state,
        this.resolveRetractConfig(state, def),
        def.wireStyle,
      )
    ) {
      return;
    }

    PlayerStateManager.delete(player.id, ACTIVE_HOOK_KEY);
  }

  /**
   * 死亡時の強制解除。各フックの判定には頼らず、コア側で次を保証します:
   * 解除拒否は無視し、onBeforeDetach・効果音・耐久値消費・格納アニメーションは行わず、
   * クリーンアップ（onDetach）のみ実行して状態を破棄します。格納中の状態はそのまま破棄します。
   */
  private static releaseOnDeath(player: Player, state: HookshotState): void {
    if (!this.isStateRetracting(state)) {
      const def = this.definitionsById.get(state.hookshotId);
      try {
        def?.onDetach?.(player, state, this.context, "death");
      } catch {}
    }

    PlayerStateManager.delete(player.id, ACTIVE_HOOK_KEY);
  }

  public static getPendingRaycast(player: Player): PendingRaycastState | null {
    return PlayerStateManager.get<PendingRaycastState | null>(
      player.id,
      PENDING_RAYCAST_KEY,
      null,
    );
  }

  private static clearPendingRaycast(player: Player): void {
    if (this.getPendingRaycast(player)) {
      PlayerStateManager.delete(player.id, PENDING_RAYCAST_KEY);
    }
  }

  /**
   * フックを発射・接続します。
   */
  public static shot(player: Player, def: HookshotDefinition): boolean {
    if (def.customShot) {
      this.clearPendingRaycast(player);
      return def.customShot(player, this.context);
    }

    if (def.airProbing) {
      this.clearPendingRaycast(player);
      this.enterProbingState(player, def);
      this.playSoundSafe(player, def.shotSoundId);
      return true;
    }

    const hit = player.getBlockFromViewDirection({
      maxDistance: def.maxDistance,
      includeLiquidBlocks: false,
      includePassableBlocks: false,
    });
    if (!hit) {
      const graceTicks = def.raycastGraceTicks ?? 0;
      if (graceTicks > 0) {
        PlayerStateManager.set(player.id, PENDING_RAYCAST_KEY, {
          hookshotId: def.id,
          slotIndex: player.selectedSlotIndex,
          remainingTicks: graceTicks,
          dimensionId: player.dimension.id,
        } satisfies PendingRaycastState);
        this.playSoundSafe(player, def.shotSoundId);
        return true;
      }
      return false;
    }

    this.playSoundSafe(player, def.shotSoundId);
    this.attachFromHit(player, def, hit);
    return true;
  }

  private static createBaseState(
    player: Player,
    def: HookshotDefinition,
    anchor: AnchorPosition,
    currentLength: number,
  ): HookshotState {
    const state: HookshotState = {
      hookshotId: def.id,
      slotIndex: player.selectedSlotIndex,
      anchor,
      currentLength,
      jumpConsumed:
        isInputButtonPressed(player, "Jump") || player.isJumping,
      sneakConsumed: isSneakButtonPressed(player),
    };
    def.onCreateState?.(player, state);
    return state;
  }

  private static attachFromHit(
    player: Player,
    def: HookshotDefinition,
    hit: BlockRaycastHit,
  ): void {
    this.clearPendingRaycast(player);

    const state = this.createBaseState(
      player,
      def,
      { dimensionId: player.dimension.id, x: 0, y: 0, z: 0 },
      0,
    );
    if ("isAnchored" in state) {
      (state as AirProbingState).isAnchored = true;
    }

    this.applyHitAnchor(
      player,
      state,
      def,
      hit,
      player.getHeadLocation(),
      player.getViewDirection(),
    );
  }

  /**
   * 構え（未着弾・平行移動）状態を開始します。
   */
  private static enterProbingState(
    player: Player,
    def: HookshotDefinition,
  ): void {
    const probing = def.airProbing;
    if (!probing) return;

    const maxDistance = def.maxDistance;
    const head = player.getHeadLocation();
    const dir = Vector3Utils.normalize(player.getViewDirection());
    const initialLength = Math.min(probing.initialLength, maxDistance);
    const tip = Vector3Utils.add(head, Vector3Utils.scale(dir, initialLength));
    const anchor: AnchorPosition = {
      dimensionId: player.dimension.id,
      x: tip.x,
      y: tip.y,
      z: tip.z,
    };

    const probingState = this.createBaseState(
      player,
      def,
      anchor,
      initialLength,
    ) as HookshotState & AirProbingState;

    probingState.isAnchored = false;
    probingState.probingDirection = dir;
    probingState.isAutoExtending = true;
    probingState.lastAutoExtendTick = system.currentTick;

    PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, probingState);
  }

  /**
   * レイキャスト衝突結果をフックショット状態に反映してアンカー確定処理を行います。
   */
  private static applyHitAnchor(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
    hit: BlockRaycastHit,
    origin: Vector3,
    direction: Vector3,
  ): void {
    const normal = getDirectionVector(hit.face);
    const anchor = this.calculateAnchorPosition(
      player.dimension.id,
      origin,
      direction,
      hit,
      normal,
    );
    const distance = Vector3Utils.distance(player.location, anchor);

    const initialVector = Vector3Utils.subtract(player.location, anchor);
    const initialDistance = Vector3Utils.magnitude(initialVector);
    const initialDirection =
      initialDistance >= PROJECTION_FALLBACK_DISTANCE
        ? Vector3Utils.scale(initialVector, 1 / initialDistance)
        : normal;

    state.anchor = anchor;
    state.normal = normal;
    state.currentLength = distance;

    if (def.airProbing) {
      const probingState = state as HookshotState & AirProbingState;
      probingState.isAnchored = true;
      probingState.probingDirection = undefined;
      probingState.isAutoExtending = false;
    }

    PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);

    if (def.onAttach) {
      def.onAttach(player, state, { initialDirection, distance }, this.context);
      PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
    }

    const hitSound = def.hitSoundId ?? def.airProbing?.hitSoundId;
    this.playSoundSafe(player, hitSound);
  }

  /**
   * アイテムを持ち替えたか（スロット変更、またはメインハンドのアイテムが別物に変化したか）を判定します。
   */
  private static hasSwitchedItem(
    player: Player,
    expectedItemTypeId: string,
    slotIndex?: number,
  ): boolean {
    if (slotIndex !== undefined && player.selectedSlotIndex !== slotIndex) {
      return true;
    }
    const mainhandItem = getMainhandItem(player);
    return mainhandItem?.typeId !== expectedItemTypeId;
  }

  /**
   * 解除時に使用していたフックショットアイテムの耐久値を1消費します。
   * クリエイティブモードでは消費しません。
   */
  private static consumeHookshotDurability(
    player: Player,
    expectedItemTypeId: string,
    slotIndex?: number,
  ): void {
    if (!player.isValid) return;
    if (player.getGameMode() === GameMode.Creative) return;

    const useMainhand =
      slotIndex === undefined || slotIndex === player.selectedSlotIndex;

    let item: ItemStack | undefined;
    let updateSlot: ((nextItem: ItemStack | undefined) => void) | undefined;

    if (useMainhand) {
      const equippable = player.getComponent(EntityComponentTypes.Equippable);
      if (!equippable) return;
      item = equippable.getEquipment(EquipmentSlot.Mainhand);
      updateSlot = (nextItem) =>
        equippable.setEquipment(EquipmentSlot.Mainhand, nextItem);
    } else {
      const inventory = player.getComponent(EntityComponentTypes.Inventory);
      const container = inventory?.container;
      if (!container || slotIndex < 0 || slotIndex >= container.size) return;
      item = container.getItem(slotIndex);
      updateSlot = (nextItem) => container.setItem(slotIndex, nextItem);
    }

    if (!item || item.typeId !== expectedItemTypeId) return;

    const durability = item.getComponent(ItemComponentTypes.Durability);
    if (!durability) return;

    const enchantable = item.getComponent(ItemComponentTypes.Enchantable);
    const unbreakingLevel =
      enchantable?.getEnchantment("unbreaking")?.level ?? 0;
    if (unbreakingLevel > 0 && Math.random() >= 1 / (unbreakingLevel + 1)) {
      return;
    }

    const nextDamage = durability.damage + 1;
    if (nextDamage >= durability.maxDurability) {
      updateSlot(undefined);
      try {
        player.dimension.playSound("random.break", player.location, {
          volume: 1.0,
          pitch: 1.0,
        });
      } catch {}
    } else {
      durability.damage = nextDamage;
      updateSlot(item);
    }
  }

  /**
   * 構え（未着弾）状態の平行移動・自動伸長とブロック接触判定を更新します。
   */
  private static updateProbingState(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
  ): void {
    const probing = def.airProbing;
    if (!probing) return;

    const probingState = state as HookshotState & AirProbingState;
    const dir = probingState.probingDirection;
    if (!dir) return;

    if (probingState.isAutoExtending) {
      this.applyAutoExtend(player, probingState, def, probing.extend);
    }

    const head = player.getHeadLocation();
    const minHitDistance = probing.minHitDistance;

    const hit = player.dimension.getBlockFromRay(head, dir, {
      maxDistance: state.currentLength,
      includeLiquidBlocks: false,
      includePassableBlocks: false,
    });

    if (hit) {
      const normal = getDirectionVector(hit.face);
      const hitPos = this.calculateAnchorPosition(
        player.dimension.id,
        head,
        dir,
        hit,
        normal,
      );
      const hitDistance = Vector3Utils.distance(head, hitPos);

      if (hitDistance >= minHitDistance) {
        this.applyHitAnchor(player, state, def, hit, head, dir);
        return;
      }
    }

    const tip = Vector3Utils.add(
      head,
      Vector3Utils.scale(dir, state.currentLength),
    );
    state.anchor = {
      dimensionId: player.dimension.id,
      x: tip.x,
      y: tip.y,
      z: tip.z,
    };
    PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
  }

  /**
   * continuous / step 設定に基づいて長さを1Tick分進め（または縮め）、必要な効果音を再生します。
   */
  private static advanceTimedLength(
    player: Player,
    currentLength: number,
    targetLimit: number,
    direction: 1 | -1,
    lastTick: number | undefined,
    config: RetractConfig,
  ): { nextLength: number; nextLastTick: number } {
    const now = system.currentTick;
    let nextLength = currentLength;
    let nextLastTick = lastTick ?? now;

    const clampLength = (val: number) =>
      direction > 0 ? Math.min(val, targetLimit) : Math.max(val, targetLimit);

    if (config.mode === "continuous") {
      if (config.speed > 0) {
        nextLength = clampLength(currentLength + direction * config.speed);
        if (
          nextLength !== currentLength &&
          config.soundId &&
          (direction > 0 || nextLength > 0)
        ) {
          const interval = config.soundIntervalTicks;
          if (now - nextLastTick >= interval) {
            nextLastTick = now;
            this.playSoundSafe(player, config.soundId);
          }
        }
      } else if (direction < 0) {
        nextLength = targetLimit;
      }
    } else if (now - nextLastTick >= config.intervalTicks) {
      nextLastTick = now;
      nextLength = clampLength(currentLength + direction * config.stepLength);
      if (
        nextLength !== currentLength &&
        config.soundId &&
        (direction > 0 || nextLength > 0)
      ) {
        this.playSoundSafe(player, config.soundId);
      }
    }

    return { nextLength, nextLastTick };
  }

  private static applyAutoExtend(
    player: Player,
    state: HookshotState & AirProbingState,
    def: HookshotDefinition,
    extend: AirProbingConfig["extend"],
  ): void {
    const maxLength = def.maxDistance;

    const { nextLength, nextLastTick } = this.advanceTimedLength(
      player,
      state.currentLength,
      maxLength,
      1,
      state.lastAutoExtendTick,
      extend,
    );
    state.currentLength = nextLength;
    state.lastAutoExtendTick = nextLastTick;

    if (state.currentLength >= maxLength) {
      state.isAutoExtending = false;
    }
  }

  /**
   * 格納開始時に使う格納設定を求めます。
   * ステップ式で定義が getRetractStepCount を持つ場合は、状態に応じたステップ数で上書きします。
   */
  private static resolveRetractConfig(
    state: HookshotState,
    def: HookshotDefinition,
  ): RetractConfig {
    const retract = def.retract as RetractConfig;
    if (retract.mode !== "step" || !def.getRetractStepCount) return retract;
    const stepCount = def.getRetractStepCount(state);
    return stepCount !== undefined && stepCount > 0
      ? { ...retract, stepCount }
      : retract;
  }

  /**
   * 解除時の格納（縮める）アニメーション状態へ移行します。
   */
  private static startRetract(
    player: Player,
    state: HookshotState,
    retract: RetractConfig,
    wireStyle?: WireStyle,
  ): boolean {
    const probingState = state as HookshotState & AirProbingState;
    let retractDirection: Vector3;
    let retractLength: number;
    let initialRenderDist: number;

    if (probingState.isAnchored !== false) {
      const toAnchor = Vector3Utils.subtract(state.anchor, player.location);
      const dist = Vector3Utils.magnitude(toAnchor);
      if (dist <= RETRACT_START_MIN_DISTANCE) return false;
      retractDirection = Vector3Utils.scale(toAnchor, 1 / dist);
      retractLength = dist;
      initialRenderDist = Vector3Utils.magnitude(
        Vector3Utils.subtract(state.anchor, LineRenderer.getHandPosition(player)),
      );
    } else {
      retractLength = state.currentLength;
      if (retractLength <= RETRACT_START_MIN_DISTANCE) return false;
      retractDirection = probingState.probingDirection ?? player.getViewDirection();
      initialRenderDist = retractLength;
    }

    const retractThicknessScore =
      wireStyle && (wireStyle.ratioSpacing || wireStyle.ringRadiusScaling)
        ? LineRenderer.calculateThicknessScore(
            wireStyle,
            initialRenderDist,
            state.currentLength,
          )
        : undefined;

    const retractState: HookshotState & AirProbingState & RetractState = {
      ...state,
      isAnchored: false,
      isAutoExtending: false,
      isReelingIn: false,
      isRetracting: true,
      retractDirection,
      retractLength,
      retractStepLength:
        retract.mode === "step" && retract.stepCount
          ? retractLength / retract.stepCount
          : undefined,
      retractThicknessScore,
      lastRetractTick:
        retract.mode === "step"
          ? system.currentTick - retract.intervalTicks
          : system.currentTick,
    };

    PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, retractState);
    return true;
  }

  /**
   * 格納中（縮めるアニメーション・クールダウン）の毎Tick更新と描画を行います。
   */
  private static updateRetractingState(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
  ): void {
    const retract = def.retract;
    if (!retract) {
      PlayerStateManager.delete(player.id, ACTIVE_HOOK_KEY);
      return;
    }

    const retractState = state as HookshotState & RetractState;
    const dir = retractState.retractDirection;
    if (!dir) {
      PlayerStateManager.delete(player.id, ACTIVE_HOOK_KEY);
      return;
    }

    const effectiveRetract: RetractConfig =
      retract.mode === "step" && retractState.retractStepLength !== undefined
        ? { ...retract, stepLength: retractState.retractStepLength }
        : retract;
    const { nextLength: currentLength, nextLastTick } =
      this.advanceTimedLength(
        player,
        retractState.retractLength ?? 0,
        0,
        -1,
        retractState.lastRetractTick,
        effectiveRetract,
      );
    retractState.lastRetractTick = nextLastTick;

    if (currentLength <= RETRACT_END_MIN_DISTANCE) {
      PlayerStateManager.delete(player.id, ACTIVE_HOOK_KEY);
      return;
    }

    retractState.retractLength = currentLength;
    PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, retractState);

    const head = player.getHeadLocation();
    const tip = Vector3Utils.add(head, Vector3Utils.scale(dir, currentLength));
    HookRenderManager.renderHookshot(
      player,
      tip,
      state.hookshotId,
      def.wireStyle,
      undefined,
      undefined,
      undefined,
      retractState.retractThicknessScore,
    );
  }

  private static playSoundSafe(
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

  /**
   * フックのトグル処理（排他制御対応）
   */
  public static toggleHook(player: Player, def: HookshotDefinition): void {
    const pending = this.getPendingRaycast(player);
    if (pending) {
      this.clearPendingRaycast(player);
      if (pending.hookshotId === def.id) {
        return;
      }
    }

    const currentState = this.getActiveState(player);

    if (currentState) {
      if (this.isStateRetracting(currentState)) {
        return;
      }
      if (currentState.hookshotId === def.id) {
        if (def.onToggleWhileActive?.(player, currentState, this.context)) {
          return;
        }
        this.unhook(player, { reason: "manual" });
        return;
      } else {
        this.unhook(player, { reason: "switchHook" });
        const nextState = this.getActiveState(player);
        if (nextState && this.isStateRetracting(nextState)) {
          return;
        }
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
    if (this.useBlockers.some((blocked) => blocked(player))) return;

    const lastTick = PlayerStateManager.get<number | null>(
      player.id,
      LAST_USE_TICK_KEY,
      null,
    );
    if (lastTick === system.currentTick) return;
    PlayerStateManager.set(player.id, LAST_USE_TICK_KEY, system.currentTick);

    this.toggleHook(player, def);
  }

  /**
   * キー入力に応じたロープの伸縮処理を実行します。
   */
  private static handleReelInput(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
  ): ReelMode | null {
    if (!player.isValid || !def.reel) return null;

    let jumpPressed = false;
    let sneakPressed = false;
    try {
      jumpPressed =
        isInputButtonPressed(player, "Jump") || player.isJumping;
      sneakPressed = isSneakButtonPressed(player);
    } catch {
      return null;
    }

    let stateDirty = false;

    if (!jumpPressed && state.jumpConsumed) {
      state.jumpConsumed = false;
      stateDirty = true;
    }
    if (!sneakPressed && state.sneakConsumed) {
      state.sneakConsumed = false;
      stateDirty = true;
    }

    if (
      this.isStateAutoExtending(state) ||
      (def.canHandleReelInput && !def.canHandleReelInput(player, state))
    ) {
      if (stateDirty) {
        PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
      }
      return null;
    }

    const hasChargeRelease = !!def.hasChargeRelease;
    const isChargeReleasing =
      hasChargeRelease &&
      "isChargeReleasing" in state &&
      !!(state as { isChargeReleasing?: boolean }).isChargeReleasing;
    const effectiveJumpPressed = jumpPressed && !isChargeReleasing;

    if (effectiveJumpPressed && sneakPressed) {
      if (!hasChargeRelease && state.isReelingIn) {
        state.isReelingIn = false;
        stateDirty = true;
      }
      if (this.resetStepReelState(state)) {
        stateDirty = true;
      }
      if (stateDirty) {
        PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
      }
      return null;
    }

    const baseMode = def.reelMode ?? "shorten";
    const reverseMode = baseMode === "extend" ? "shorten" : "extend";

    if (sneakPressed) {
      if (!hasChargeRelease && state.isReelingIn) {
        state.isReelingIn = false;
        stateDirty = true;
      }
      const isInitial = !state.sneakConsumed;
      if (isInitial) {
        state.sneakConsumed = true;
        stateDirty = true;
      }
      this.handleDirectionalReel(
        player,
        state,
        def,
        reverseMode,
        isInitial,
        stateDirty,
      );
      return reverseMode;
    }

    if (effectiveJumpPressed) {
      const blockedByHook =
        def.isReelBlocked?.(player, state, baseMode, this.context) ?? false;
      if (
        blockedByHook ||
        this.isReelBlockedByLengthDiff(player, state, def, baseMode)
      ) {
        if (state.isReelingIn) {
          state.isReelingIn = false;
          stateDirty = true;
        }
        if (this.resetStepReelState(state)) {
          stateDirty = true;
        }
        if (stateDirty) {
          PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
        }
        return null;
      }
      if (baseMode === "shorten" && !state.isReelingIn) {
        state.isReelingIn = true;
        stateDirty = true;
      }
      const isInitial = !state.jumpConsumed;
      if (isInitial) {
        state.jumpConsumed = true;
        stateDirty = true;
      }
      this.handleDirectionalReel(
        player,
        state,
        def,
        baseMode,
        isInitial,
        stateDirty,
      );
      return baseMode;
    }

    if (state.isReelingIn) {
      state.isReelingIn = false;
      stateDirty = true;
    }
    if (this.resetStepReelState(state)) {
      stateDirty = true;
    }

    if (stateDirty) {
      PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
    }
    return null;
  }

  private static isReelBlockedByLengthDiff(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
    mode: ReelMode,
  ): boolean {
    const limit = def.reelLengthDiffLimit;
    if (!limit || !this.isStateAnchored(state)) {
      return false;
    }
    const distance = Vector3Utils.distance(player.location, state.anchor);
    if (mode === "shorten" && limit.outward !== undefined) {
      return distance - state.currentLength >= limit.outward;
    }
    if (mode === "extend" && limit.inward !== undefined) {
      return state.currentLength - distance >= limit.inward;
    }
    return false;
  }

  private static resetStepReelState(state: HookshotState): boolean {
    const stepState = state as HookshotState & StepReelState;
    if (
      stepState.currentStepIntervalTicks === undefined &&
      stepState.lastStepMode === undefined
    ) {
      return false;
    }
    stepState.currentStepIntervalTicks = undefined;
    stepState.lastStepMode = undefined;
    return true;
  }

  private static handleDirectionalReel(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
    mode: ReelMode,
    isInitial: boolean,
    forceSave: boolean,
  ): void {
    if (this.isStateAutoExtending(state)) {
      if (forceSave) {
        PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
      }
      return;
    }

    this.reel(player, state, def, mode, isInitial, forceSave);
  }

  /**
   * ロープの長さ変更処理（短縮または伸長）
   */
  private static reel(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
    mode: ReelMode,
    isInitial = false,
    forceSave = false,
  ): void {
    const reelConfig = def.reel;
    if (!reelConfig) return;

    if (reelConfig.mode === "step") {
      this.reelByStep(player, state, def, reelConfig, mode, isInitial, forceSave);
      return;
    }

    const configuredInitial =
      typeof reelConfig.initialDelta === "object"
        ? mode === "extend"
          ? reelConfig.initialDelta.extend
          : reelConfig.initialDelta.shorten
        : reelConfig.initialDelta;

    const initialStep = isInitial ? (configuredInitial ?? 0) : 0;
    const configuredSpeed =
      typeof reelConfig.speed === "object"
        ? mode === "extend"
          ? reelConfig.speed.extend
          : reelConfig.speed.shorten
        : reelConfig.speed;

    let baseSpeed = configuredSpeed;
    if (
      mode === "shorten" &&
      this.isStateAnchored(state) &&
      reelConfig.slackSpeed !== undefined
    ) {
      const distance = Vector3Utils.distance(player.location, state.anchor);
      const slack = state.currentLength - distance;
      if (slack >= 0) {
        baseSpeed =
          slack >= reelConfig.slackSpeed
            ? reelConfig.slackSpeed
            : slack + (1 - slack / reelConfig.slackSpeed) * configuredSpeed;
      }
    }

    if (def.modifyReelSpeed) {
      baseSpeed = def.modifyReelSpeed(player, state, mode, baseSpeed, isInitial);
    }

    const delta = baseSpeed + initialStep;

    let continuousSoundId: string | undefined;
    if (reelConfig.soundId) {
      const interval = reelConfig.soundIntervalTicks;
      const lastSoundTick = (state as ContinuousReelState)
        .lastContinuousReelSoundTick;
      if (
        isInitial ||
        lastSoundTick === undefined ||
        system.currentTick - lastSoundTick >= interval
      ) {
        continuousSoundId = reelConfig.soundId;
      }
    }

    this.applyLengthDelta(
      player,
      state,
      def,
      mode,
      delta,
      forceSave,
      continuousSoundId,
    );
  }

  /**
   * ステップ式（一定ブロック数＋長押し加速）の伸縮処理
   */
  private static reelByStep(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
    stepConfig: Extract<ReelConfig, { mode: "step" }>,
    mode: ReelMode,
    isInitial: boolean,
    forceSave: boolean,
  ): void {
    const stepState = state as HookshotState & StepReelState;
    const now = system.currentTick;
    const isNewDirectionOrTap = isInitial || stepState.lastStepMode !== mode;

    if (isNewDirectionOrTap) {
      stepState.lastStepReelTick = now;
      stepState.currentStepIntervalTicks = stepConfig.initialIntervalTicks;
      stepState.lastStepMode = mode;
      this.applyLengthDelta(
        player,
        state,
        def,
        mode,
        stepConfig.stepLength,
        true,
        stepConfig.soundId,
      );
      return;
    }

    const lastTick = stepState.lastStepReelTick ?? now;
    const currentInterval =
      stepState.currentStepIntervalTicks ?? stepConfig.initialIntervalTicks;

    if (now - lastTick < currentInterval) {
      if (forceSave) {
        PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
      }
      return;
    }

    stepState.lastStepReelTick = now;
    stepState.currentStepIntervalTicks = Math.max(
      stepConfig.minIntervalTicks,
      currentInterval - stepConfig.intervalDecayTicks,
    );
    this.applyLengthDelta(
      player,
      state,
      def,
      mode,
      stepConfig.stepLength,
      true,
      stepConfig.soundId,
    );
  }

  private static applyLengthDelta(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
    mode: ReelMode,
    delta: number,
    forceSave: boolean,
    soundId?: string,
  ): void {
    if (def.customApplyLengthDelta) {
      const changed = def.customApplyLengthDelta(
        player,
        state,
        mode,
        delta,
        forceSave,
        soundId,
        this.context,
      );
      if (changed && soundId) {
        (state as ContinuousReelState).lastContinuousReelSoundTick =
          system.currentTick;
        this.playSoundSafe(player, soundId);
      }
      if (changed || forceSave) {
        PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
      }
      return;
    }

    const prevLength = state.currentLength;
    const minLength = def.minRopeLength ?? 0;
    const maxLength = def.maxDistance;
    let nextLength =
      mode === "extend"
        ? Math.min(prevLength + delta, maxLength)
        : Math.max(prevLength - delta, minLength);

    const diffLimit = def.reelLengthDiffLimit;
    if (diffLimit && this.isStateAnchored(state)) {
      const distance = Vector3Utils.distance(player.location, state.anchor);
      if (mode === "extend" && diffLimit.inward !== undefined) {
        const maxAllowedByDiff = distance + diffLimit.inward;
        nextLength =
          prevLength >= maxAllowedByDiff
            ? prevLength
            : Math.min(nextLength, maxAllowedByDiff);
      } else if (mode === "shorten" && diffLimit.outward !== undefined) {
        const minAllowedByDiff = distance - diffLimit.outward;
        nextLength =
          prevLength <= minAllowedByDiff
            ? prevLength
            : Math.max(nextLength, minAllowedByDiff);
      }
    }

    const changed = prevLength !== nextLength;
    if (changed) {
      state.currentLength = nextLength;
      def.onLengthChanged?.(player, state, mode, prevLength, nextLength);
      if (soundId) {
        (state as ContinuousReelState).lastContinuousReelSoundTick =
          system.currentTick;
        this.playSoundSafe(player, soundId);
      }
    }
    if (changed || forceSave) {
      PlayerStateManager.set(player.id, ACTIVE_HOOK_KEY, state);
    }
  }

  /**
   * システム初期化・イベント購読開始
   */
  public static init(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    InertiaFlightSystem.init();
    InertiaFlightSystem.registerSuppressor((player) => {
      const state = this.getActiveState(player);
      return state !== null && this.isStateAnchored(state);
    });
    this.registerDeathCleanup((player) => InertiaFlightSystem.stop(player));

    world.afterEvents.itemUse.subscribe((event) => {
      this.handleUse(event.source, event.itemStack?.typeId);
    });

    world.afterEvents.itemStartUseOn.subscribe((event) => {
      this.handleUse(event.source, event.itemStack?.typeId);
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

    system.runInterval(() => {
      for (const player of world.getAllPlayers()) {
        const state = this.getActiveState(player);
        if (!state) {
          this.processPendingRaycast(player);
          continue;
        }

        if (player.dimension.id !== state.anchor.dimensionId) {
          this.unhook(player, { reason: "dimension" });
          continue;
        }

        const def = this.definitionsById.get(state.hookshotId);
        if (!def) continue;

        if (this.isStateRetracting(state)) {
          this.updateRetractingState(player, state, def);
          continue;
        }

        if (this.hasSwitchedItem(player, def.itemTypeId, state.slotIndex)) {
          this.unhook(player, { reason: "switchItem" });
          // 解除後の新しい状態で判定する（格納を始めた場合、手元の state は古いまま）。
          // onBeforeDetach で拒否された場合だけ、通常どおり更新を続ける
          const next = this.getActiveState(player);
          if (!next || this.isStateRetracting(next)) {
            continue;
          }
        }

        const wasReelingIn = !!state.isReelingIn;
        const activeReelMode = def.reel
          ? this.handleReelInput(player, state, def)
          : null;

        if (def.onTick) {
          const keep = def.onTick(
            player,
            state,
            { activeReelMode, wasReelingIn },
            this.context,
          );
          if (keep === false) {
            continue;
          }
        }

        if (!this.isStateAnchored(state)) {
          this.updateProbingState(player, state, def);
        }

        if (this.isStateAnchored(state)) {
          if (
            def.detachOnAnchorBroken &&
            !this.isAnchorSupported(player, state.anchor)
          ) {
            this.unhook(player, { reason: "anchorBroken" });
            // onBeforeDetach で拒否された場合は通常どおり更新を続け、次Tickで再判定する
            const next = this.getActiveState(player);
            if (!next || this.isStateRetracting(next)) continue;
          }

          if (def.shouldDetach) {
            const distance = Vector3Utils.distance(player.location, state.anchor);
            const detachResult = def.shouldDetach(player, state, distance);
            if (detachResult.detach) {
              this.unhook(player, detachResult.options);
              continue;
            }
          }

          const impulse = def.calculateImpulse(player, state);
          if (impulse.x !== 0 || impulse.y !== 0 || impulse.z !== 0) {
            player.applyImpulse(impulse);
          }

          def.onImpulseApplied?.(player, state, impulse, this.context);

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
              def.getRenderExtraCharge?.(state),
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
    });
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
    const faceCenterX = hit.block.x + 0.5 + normal.x * 0.5;
    const faceCenterY = hit.block.y + 0.5 + normal.y * 0.5;
    const faceCenterZ = hit.block.z + 0.5 + normal.z * 0.5;

    const dot =
      normal.x * direction.x + normal.y * direction.y + normal.z * direction.z;
    let anchorX = faceCenterX;
    let anchorY = faceCenterY;
    let anchorZ = faceCenterZ;

    if (Math.abs(dot) > 0.0001) {
      const t =
        (normal.x * (faceCenterX - origin.x) +
          normal.y * (faceCenterY - origin.y) +
          normal.z * (faceCenterZ - origin.z)) /
        dot;

      if (t > 0) {
        anchorX = Math.max(
          hit.block.x,
          Math.min(hit.block.x + 1, origin.x + direction.x * t),
        );
        anchorY = Math.max(
          hit.block.y,
          Math.min(hit.block.y + 1, origin.y + direction.y * t),
        );
        anchorZ = Math.max(
          hit.block.z,
          Math.min(hit.block.z + 1, origin.z + direction.z * t),
        );
      }
    }

    return {
      dimensionId,
      x: anchorX,
      y: anchorY,
      z: anchorZ,
    };
  }

  /**
   * 発射後の猶予Tick中の視線レイキャスト探索を処理します。
   * 探索中または今Tickで着弾した場合は true を返します。
   */
  private static processPendingRaycast(player: Player): boolean {
    const pending = this.getPendingRaycast(player);
    if (!pending) return false;

    const def = this.definitionsById.get(pending.hookshotId);
    if (
      !def ||
      player.dimension.id !== pending.dimensionId ||
      this.hasSwitchedItem(player, def.itemTypeId, pending.slotIndex)
    ) {
      this.clearPendingRaycast(player);
      return false;
    }

    const maxDistance = def.maxDistance;
    const hit = player.getBlockFromViewDirection({
      maxDistance,
      includeLiquidBlocks: false,
      includePassableBlocks: false,
    });
    if (hit) {
      this.attachFromHit(player, def, hit);
      return true;
    }

    const remainingTicks = pending.remainingTicks - 1;
    if (remainingTicks <= 0) {
      this.clearPendingRaycast(player);
      this.playSoundSafe(player, def.missSoundId);
      return false;
    }

    PlayerStateManager.set(player.id, PENDING_RAYCAST_KEY, {
      ...pending,
      remainingTicks,
    });

    return true;
  }
}
