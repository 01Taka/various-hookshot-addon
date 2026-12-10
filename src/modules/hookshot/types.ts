import { BlockRaycastHit, Player, Vector3 } from "@minecraft/server";
import { WireStyle } from "../../core/render/types";
import type { BallisticFlightConfig } from "./math/ballistic-math";

export type HookshotId = string;

export type AnchorPosition = Vector3 & { dimensionId: string };

export type ReelMode = "shorten" | "extend";

export type ContinuousSoundConfig =
  | {
      /** 効果音ID */
      soundId: string;
      /** 効果音再生間隔 (ticks) */
      soundIntervalTicks: number;
    }
  | {
      soundId?: undefined;
      soundIntervalTicks?: undefined;
    };

export type ReelConfig =
  | ({
      mode: "continuous";
      /** 継続的な長さ変更速度 (blocks/tick, 単一数値または { shorten, extend } で指定可能) */
      speed: number | { shorten: number; extend: number };
      /** ボタンを押した瞬間に追加で一気に変更する瞬間変化量 (blocks, 単一数値または { shorten?, extend? } で指定可能) */
      initialDelta?: number | { shorten?: number; extend?: number };
    } & ContinuousSoundConfig)
  | {
      mode: "step";
      /** 1ステップあたりの長さ変化量 (blocks) */
      stepLength: number;
      /** 初回長押し間隔 (ticks) */
      initialIntervalTicks: number;
      /** 最小間隔 (ticks) */
      minIntervalTicks: number;
      /** 1ステップごとに短縮するTick数 */
      intervalDecayTicks: number;
      /** ステップ伸縮時の効果音ID */
      soundId?: string;
    };

export type AirProbingExtendConfig =
  | ({
      mode: "continuous";
      /** 着弾までに自動で伸びる速度 (blocks/tick) */
      speed: number;
    } & ContinuousSoundConfig)
  | {
      mode: "step";
      /** 1ステップで伸びる長さ (blocks) */
      stepLength: number;
      /** 何Tickごとに伸びるか (ticks) */
      intervalTicks: number;
      /** ステップ伸長時の効果音ID */
      soundId?: string;
    };

export type RetractConfig =
  | Extract<AirProbingExtendConfig, { mode: "continuous" }>
  | (Extract<AirProbingExtendConfig, { mode: "step" }> & {
      /** 指定時は格納開始時の長さをこの回数で等分した長さを1ステップとする（stepLength より優先） */
      stepCount?: number;
    });

export interface AirProbingConfig {
  /** 発射直後の初期長 (blocks) */
  initialLength: number;
  /** 着弾までの自動伸長設定 */
  extend: AirProbingExtendConfig;
  /** 手元・足元の誤爆防止で除外する最小距離 (blocks) */
  minHitDistance: number;
  /** 構えからブロックに刺さった時の効果音ID */
  hitSoundId?: string;
}

export interface ChargeMilestoneSoundConfig {
  /** 鳴らす効果音ID */
  soundId: string;
  /** マイルストーン間隔 (blocks, 例: 15) */
  step: number;
  /** 鳴動対象となる最大の伸び量 (blocks, 例: 75) */
  maxStretch: number;
  /** 同じ地点を再鳴動するために必要な距離差 (blocks, 例: 5) */
  hysteresis: number;
  /** 段階ごとのピッチ配列 (1段階目=step, 2段階目=step*2 ...) */
  pitches: number[];
}

/**
 * 全フックショットで共通の最小限ランタイム状態
 */
export interface BaseHookshotState<TId extends HookshotId = HookshotId> {
  hookshotId: TId;
  /** 発射時に選択していたホットバースロット番号 (0-8) */
  slotIndex?: number;
  anchor: AnchorPosition;
  /** 着弾面の法線ベクトル（外向き） */
  normal?: Vector3;
  currentLength: number;
  jumpConsumed?: boolean;
  sneakConsumed?: boolean;
  /** 短縮（巻き取り）入力中かどうか */
  isReelingIn?: boolean;
  /** このフックの着弾を空中使用記録へ追加済みかどうか（コアが管理する） */
  airUseRecorded?: boolean;
}

/**
 * 空中使用記録の1要素。
 * - attach: フックが刺さった（コアが着弾時に自動で追加する）
 * - event: 射出などの出来事（各フックショットが markAirEvent で追加する）
 */
export interface AirUseEntry {
  kind: "attach" | "event";
  hookshotId: HookshotId;
  /** kind: "event" のときの出来事の名前（例: "elastic.airLaunch"） */
  tag?: string;
  /** 記録したtick */
  tick: number;
}

/**
 * 最後に着地してから、どのフックショットをどの順番で刺したか（と出来事）の記録。
 * 全フックショットで共有する。
 */
export interface AirUseRecord {
  /** 古い順 */
  entries: AirUseEntry[];
  /** 最後に記録してから、一度空中に出たか */
  hasBeenAirborne: boolean;
  /** 記録を始めたディメンション（移動したら記録を消す） */
  dimensionId: string;
}

/**
 * 構え（未着弾・自動伸長）機能を持つフックショットの状態
 */
export interface AirProbingState {
  /** アンカー確定済みかどうか（省略時は true 扱い、false は未着弾の構え状態） */
  isAnchored?: boolean;
  /** 構え中の固定方向ベクトル（単位ベクトル） */
  probingDirection?: Vector3;
  /** 構え中の自動伸長が有効かどうか */
  isAutoExtending?: boolean;
  /** 自動ステップ伸長の直近実行Tick */
  lastAutoExtendTick?: number;
}

/**
 * 格納アニメーション（余韻エフェクト "core.retract"）の data。
 * アクティブなフックの状態とは別に持つ（格納中はアクティブなフックがない）。
 */
export interface RetractEffectData {
  /** 格納しているフックショットのID（定義の格納設定・ワイヤーの見た目を引く） */
  hookshotId: HookshotId;
  /** 格納時に維持する方向ベクトル（単位ベクトル） */
  direction: Vector3;
  /** 格納中の現在の長さ (blocks) */
  length: number;
  /** stepCount 指定時に格納開始時点で確定した1ステップの長さ (blocks) */
  stepLength?: number;
  /** 格納のステップ実行／効果音再生の直近Tick */
  lastTick: number;
  /** 格納開始時点の太さ・密度スコア (0.0〜1.0, 格納中に太さが変化しないように保持) */
  thicknessScore?: number;
  /** 格納完了予定の tick (クールタイム同期用) */
  endTick?: number;
}

/**
 * ステップ伸縮機能を持つフックショットの状態
 */
export interface StepReelState {
  /** ステップ伸縮の直近実行Tick */
  lastStepReelTick?: number;
  /** ステップ伸縮の現在の待機間隔（Tick） */
  currentStepIntervalTicks?: number;
  /** 直近のステップ伸縮方向（方向転換時のリセット判定用） */
  lastStepMode?: ReelMode;
}

/**
 * 連続伸縮時の効果音間隔管理を持つフックショットの状態
 */
export interface ContinuousReelState {
  /** 連続伸縮時の効果音再生直近Tick */
  lastContinuousReelSoundTick?: number;
}

/**
 * HookshotSystem が定義側のライフサイクルフックへ提供する共通操作コンテキスト
 */
export interface HookshotContext {
  playSound: (player: Player, soundId?: string, pitch?: number) => void;
  unhook: (
    player: Player,
    options?: UnhookOptions,
  ) => void;
  consumeDurability: (
    player: Player,
    expectedItemTypeId: string,
    slotIndex?: number,
  ) => void;
  setActiveState: (player: Player, state: BaseHookshotState) => void;
  clearActiveState: (player: Player) => void;
  /** 定義の cooldownCategory で、アイテムのクールダウンを開始する（失敗は無視） */
  startCooldown: (player: Player, hookshotId: HookshotId, ticks: number) => void;
}

/**
 * フック解除の呼び出しソース。
 * 他モジュールから解除する場合は、burstCharge のように専用の理由を追加する。
 * - manual: 同じフックショットの再使用による手動解除
 * - switchHook: 別のフックショットを使用したことによる解除
 * - switchItem: スロット変更・アイテム持ち替えによる解除
 * - dimension: ディメンション移動による解除
 * - hook: フックショット定義側の条件（shouldDetach / ctx.unhook）による解除
 * - anchorBroken: アンカー点に接するブロックがすべて空気・液体になったことによる解除
 *   （設置タイプ point の定義のみ）
 * - burstCharge: バーストチャージによる解除。解除時アクションは手動解除と同じ扱い
 *   （HookshotSystem.isManualRelease が true を返す）
 * - death: プレイヤー死亡による強制解除。onBeforeDetach（解除拒否・解除時アクション）、
 *   効果音、耐久値消費、格納アニメーションは行われず、onDetach のみ呼ばれる
 */
export type UnhookReason =
  | "manual"
  | "switchHook"
  | "switchItem"
  | "dimension"
  | "hook"
  | "anchorBroken"
  | "burstCharge"
  | "death";

export interface UnhookOptions {
  /** 解除の呼び出しソース（省略時は "hook"） */
  reason?: UnhookReason;
  overrideSoundId?: string;
  /** true なら格納アニメーション（core.retract）を行わない（折れたポールなど、手元に戻すものがない解除向け） */
  skipRetract?: boolean;
}

export interface ReelCapable {
  /** ロープ長の変更挙動設定（連続またはステップ） */
  reel: ReelConfig;
  /** 長さ変更の挙動モード ("shorten": 縮む, "extend": 伸びる) */
  reelMode: ReelMode;
  /** 最小ロープ長 (blocks) */
  minRopeLength: number;
  /** 着弾中の実距離とロープ長の差による伸縮制限 (blocks) */
  reelLengthDiffLimit?: {
    /** 実距離がロープ長よりこの値以上長いとき、短縮（巻き取り）を停止する */
    outward?: number;
    /** ロープ長が実距離よりこの値以上長いとき、伸長を停止する */
    inward?: number;
  };
}

/**
 * 未着弾構え・自動伸長機能の定義
 */
export interface AirProbingCapable {
  /** 未着弾構え・自動伸長の設定 */
  airProbing: AirProbingConfig;
}

/**
 * 解除時の格納アニメーション・クールダウン機能の定義
 */
export interface RetractCapable {
  /** 解除時の格納（縮める）アニメーション・クールダウン設定 */
  retract: RetractConfig;
}

/**
 * 長押し視線探索・不発サウンド機能の定義
 */
export interface HoldRaycastCapable {
  /** 発射時にブロックへ当たらなかった場合、長押し中（離すか最大時間に達するまで）視線方向へのレイキャスト探索を継続する */
  holdRaycast: boolean;
  /** 着弾（アンカー確定）時の効果音ID */
  hitSoundId?: string;
  /** 長押し探索が着弾せず終了した時の効果音ID */
  missSoundId: string;
}

/**
 * ステアリング（横旋回・遠心力巻き取り補正）機能の定義
 */
export interface SteeringCapable {
  /** ステアリング・遠心力巻き取り補正を有効にするかどうか */
  enableSteering: boolean;
}

/**
 * フックブレース（オフハンドのサブアイテム）で、フックショットを持ち替えたまま接続を維持している間の
 * Shift による解除方法。
 * - none: Shift では解除しない
 * - sneakTap: Shift を押した瞬間に解除する
 * - sneakHold: Shift を一定時間押し続けると解除する
 * - stagedSneakHold: 2段階の長押し。固定中（isBraceLocked が true）の長押しで
 *   onBraceUnlock を呼んで固定を外し、一度 Shift を離してから再度長押しすると解除する。
 *   定義側に braceStage（isLocked / unlock）が必須（register 時に確認する）
 */
export type HookBraceReleaseMode =
  | "none"
  | "sneakTap"
  | "sneakHold"
  | "stagedSneakHold";

/**
 * フックブレースで持ち替え中の挙動。すべてのフックショットで必須
 * （新しいフックショットで書き忘れると型エラーになる）。
 */
export interface HookBraceBehavior {
  /** 持ち替え中も、このフックショットの Jump / Shift 入力を受け付けるか */
  input: { jump: boolean; sneak: boolean };
  /** 持ち替え中の Shift による解除方法 */
  release: HookBraceReleaseMode;
}

/**
 * 発射の方法。右クリックしてから設置するまでを担当する（何をどう設置するかは担当しない。それは placementType）。
 * - instant: 視線の先へレイキャストして即着弾する。holdRaycast なら、外れても長押しの間は探し続ける
 * - stance: 着弾する前から構えて伸ばし、一部が当たったらそこへつなぐ（airProbing が必須）
 * - ballistic: 山なり（放物線）に飛ばし、着弾した瞬間につなぐ（ballistic と onBallisticLand が必須。
 *   customShot があれば、撃つ前の確認などのために、コアの発射の代わりにそれを呼ぶ。中で launchBallisticShot を呼ぶ）
 * - custom: 撃ち方が丸ごと独自（customShot が必須）。false を返して holdRaycast なら、長押しの間 customShot を呼び直す
 */
/** 刺す位置 */
export type HookshotAnchorMode = "surface" | "blockCenter";

export type HookshotShotType = "instant" | "stance" | "ballistic" | "custom";

/**
 * 設置の方法。何をどこに置くか。
 * - point: ブロック表面の点（視線・軌道との交点）につなぐ。点に接するブロックがすべて空気・液体になったら
 *   コアが reason: "anchorBroken" で解除する
 * - block: 当たったブロックの中心につなぐ。ブロックが壊れたときの解除は各フックショットが行う
 * - custom: 独自（レールを作る・接続状態を作らないなど）。アンカーの位置は anchorMode（省略時は "surface"）、
 *   壊れたときの解除は各フックショットが行う
 */
export type HookshotPlacementType = "point" | "block" | "custom";

/**
 * 全フックショットで共通の最小限定義プロパティ＋ライフサイクルフック
 *
 * 発射タイプ・設置タイプごとの項目は BaseHookshotDefinition（HookshotShotFields・HookshotPlacementFields）で決まる。
 * 解除はタイプに分けない。共通なのは、もう一度使うと解除すること（onToggleWhileActive で上書きできる）と、
 * コアが必ず行う解除（死亡・ディメンション移動・持ち替え・設置タイプ point のアンカー消失）だけで、
 * それ以外の解除（入力・時間など）は各フックショットが行う。
 */
export interface HookshotDefinitionCommon<
  TId extends HookshotId = HookshotId,
  TState extends BaseHookshotState<TId> = BaseHookshotState<TId>,
> {
  /** 一意な識別子 */
  id: TId;
  /** 使用するアイテムの typeId */
  itemTypeId: string;
  /** 剛体・限界長拘束における Baumgarte 位置誤差安定化係数 */
  baumgarteFactor?: number;
  /** ワイヤーの描画スタイル（パーティクル、形状モードなど） */
  wireStyle: WireStyle;
  /** 発射時の効果音ID */
  shotSoundId: string;
  /** 解除時の効果音ID */
  detachSoundId?: string;
  /**
   * アイテムのクールダウンのカテゴリ（アイテムの minecraft:cooldown と一致させる）。
   * 設定すると、クールダウン中は撃てない（コアの発射と onToggleWhileActive の前に確認する）。
   */
  cooldownCategory: string;
  /** クールダウン中に撃とうとしたときの効果音ID（省略時は何も鳴らさない） */
  cooldownBlockedSoundId?: string;
  /** 解除時に耐久値を消費するかどうか（デフォルト: true） */
  consumeDurabilityOnDetach?: boolean;
  /** フックブレースで持ち替え中の挙動（必須） */
  brace: HookBraceBehavior;
  /**
   * brace.release が "stagedSneakHold" のときに必須。固定状態の判定と、固定を外す処理。
   */
  braceStage?: {
    isLocked: (state: TState) => boolean;
    unlock: (player: Player, state: TState, ctx: HookshotContext) => void;
  };


  // --- ライフサイクルフック（個別仕様の移譲先） ---
  /** 既に同じフックショットが接続中のときに再使用された場合のフック（true を返すと標準トグル解除をスキップ） */
  onToggleWhileActive?: (
    player: Player,
    state: TState,
    ctx: HookshotContext,
  ) => boolean;
  /** アンカー確定（着弾）時のフック */
  onAttach?: (
    player: Player,
    state: TState,
    info: { initialDirection: Vector3; distance: number },
    ctx: HookshotContext,
  ) => void;
  /**
   * 解除処理の開始直前（耐久消費や格納アニメーション前）のフック。false を返すと解除を中断する。
   * 解除に伴うアクション（射出・ペナルティ等）用。死亡時（reason: "death"）は呼ばれない。
   * options.reason は常に解決済みの値が入る。
   */
  onBeforeDetach?: (
    player: Player,
    state: TState,
    options: UnhookOptions & { reason: UnhookReason },
    ctx: HookshotContext,
  ) => boolean | void;
  /**
   * 解除時のクリーンアップフック。死亡時を含むすべての解除理由で必ず呼ばれる
   * （格納中の状態が破棄される場合を除く）。後片付けはここに書く。
   */
  onDetach?: (
    player: Player,
    state: TState,
    ctx: HookshotContext,
    reason: UnhookReason,
  ) => void;
  /**
   * ステップ式の格納（retract.mode: "step"）で、格納を始める時点の状態に応じたステップ数を返す。
   * 返した値は retract.stepCount より優先される（格納時間はステップ数 × intervalTicks）。
   * undefined を返すと retract.stepCount のまま。
   */
  getRetractStepCount?: (state: TState) => number | undefined;
  /** 標準の入力伸縮処理を許可するかどうかの判定 */
  canHandleReelInput?: (player: Player, state: TState) => boolean;
  /**
   * 巻き取り入力をコアが処理する前に呼ばれ、入力の解釈を調整する。
   * 返した値でジャンプ・スニークの押下を上書きできる（押下の消費フラグの更新には元の入力を使う）。
   * keepReelingIn: true なら、スニーク押下・同時押しのときに isReelingIn を解除しない（チャージの維持）。
   */
  adjustReelInput?: (
    player: Player,
    state: TState,
    input: { jumpPressed: boolean; sneakPressed: boolean },
  ) => { jumpPressed: boolean; sneakPressed: boolean; keepReelingIn?: boolean };
  /** 短縮・伸長入力が固有条件でブロックされているかの判定 */
  isReelBlocked?: (
    player: Player,
    state: TState,
    mode: ReelMode,
    ctx: HookshotContext,
  ) => boolean;
  /** 連続伸縮時の基本速度を補正するフック */
  modifyReelSpeed?: (
    player: Player,
    state: TState,
    mode: ReelMode,
    baseSpeed: number,
    isInitial: boolean,
  ) => number;
  /** 長さ変更のカスタム適用フック（返り値で変更有無と強制保存を指定） */
  customApplyLengthDelta?: (
    player: Player,
    state: TState,
    mode: ReelMode,
    delta: number,
    forceSave: boolean,
    soundId: string | undefined,
    ctx: HookshotContext,
  ) => boolean;
  /** 長さ変更が適用された後のフック */
  onLengthChanged?: (
    player: Player,
    state: TState,
    mode: ReelMode,
    prevLength: number,
    nextLength: number,
  ) => void;
  /** 毎Tick更新フック（アンカー確定・未確定を問わず、入力処理の後に呼ばれる。false を返すとそのTickの残り処理をスキップ） */
  onTick?: (
    player: Player,
    state: TState,
    info: { activeReelMode: ReelMode | null; wasReelingIn: boolean },
    ctx: HookshotContext,
  ) => boolean | void;
  /** 過伸長などによる自動解除判定フック */
  shouldDetach?: (
    player: Player,
    state: TState,
    distance: number,
  ) => { detach: true; options?: UnhookOptions } | { detach: false };
  /** カスタム描画フック（未指定時は HookRenderManager.renderHookshot を使用） */
  render?: (player: Player, state: TState) => void;
  /** 標準描画時に渡すワイヤー軸解決フック */
  getWireAxis?: (state: TState) => Vector3 | undefined;
  /** 滑空中のジャンプ入力ロック（"fixed": 状態固定 / "allowDeploy": 展開のみ許可 / "none": 制御しない） */
  elytraJumpLock?: "fixed" | "allowDeploy" | "none";
  /** アクションバーHUDの距離・状態テキスト整形フック */
  formatHudText?: (player: Player, state: TState, distance: number) => string;
  /** アンカー中の汎用浮遊（ラグ補償）設定 */
  levitation?: HookshotLevitationConfig<TState>;
}

/**
 * フックショットの浮遊付与モード。
 * - "none": 付与しない
 * - "lowSpeedWhenLaggy": 速度が一定以下かつラグいときだけ付与
 * - "whenLaggy": ラグいときは常に付与
 * - "always": 常に付与
 */
export type HookshotLevitationMode =
  | "none"
  | "lowSpeedWhenLaggy"
  | "whenLaggy"
  | "always";

/**
 * 浮遊付与の持続時間スタイル。
 * - "stable" (デフォルト): 6 ticks（安定・アイコン表示）
 * - "noIcon": 1 tick（アイコン非表示・時々ぶれる）
 */
export type HookshotLevitationDuration = "stable" | "noIcon";

export interface HookshotLevitationConfig<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  TState extends BaseHookshotState = any,
> {
  mode: HookshotLevitationMode;
  /** mode === "lowSpeedWhenLaggy" のときの最大速度 (blocks/tick) */
  maxSpeed?: number;
  /** 付与時間スタイル（省略時は "stable" = 6 ticks） */
  duration?: HookshotLevitationDuration;
  /** 条件を満たさなくなってから解除するまでの猶予時間 (ticks, 省略時は 60 = 3秒) */
  releaseDelayTicks?: number;
  /** 追加の適用条件（例: マグネットの吸着中のみ等） */
  shouldApply?: (player: Player, state: TState) => boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type HookshotState = BaseHookshotState<any>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
/** 発射タイプ custom の発射処理。ballistic では、撃つ前の確認をしてから launchBallisticShot を呼ぶ処理 */
export type HookshotCustomShot = (player: Player, ctx: HookshotContext) => boolean;

/**
 * 山なりに撃った装置が、着弾できるブロックに当たったときのフック（そのブロックへつないだのと同じ扱いにする）。
 * 発射時の値を参照していた処理は、ここで着弾時の値に置き換える。false を返すと外れ扱い。
 */
export type HookshotBallisticLand = (
  player: Player,
  target: BallisticLandTarget,
  ctx: HookshotContext,
) => boolean;

/** 発射タイプごとに、必須の項目と書けない項目（never） */
interface InstantShotFields {
  shotType: "instant";
  /** レイキャストの最大射程距離 (blocks) */
  maxDistance: number;
  customShot?: never;
  airProbing?: never;
  ballistic?: never;
  onBallisticLand?: never;
  onBallisticFlightTick?: never;
}
interface StanceShotFields {
  shotType: "stance";
  /** 構えて伸ばせる最大の長さ (blocks) */
  maxDistance: number;
  /** 未着弾構え・自動伸長の設定 */
  airProbing: AirProbingConfig;
  customShot?: never;
  holdRaycast?: never;
  ballistic?: never;
  onBallisticLand?: never;
  onBallisticFlightTick?: never;
}
interface BallisticShotFields {
  shotType: "ballistic";
  /** 山なり発射の設定（system/ballistic-shot.ts）。射程は飛んでいられる時間（maxFlightTicks）だけで決まる */
  ballistic: BallisticShotConfig;
  /** 射程は持たない（HUD にも狙い先までの距離を出さない） */
  maxDistance?: never;
  onBallisticLand: HookshotBallisticLand;
  /** 山なりに撃った装置が飛んでいる間、毎 tick 呼ぶ（着弾・外れの処理の前。先行入力の記録など） */
  onBallisticFlightTick?: (player: Player) => void;
  /** 撃つ前の確認が要るときだけ。中で HookshotSystem.launchBallisticShot を呼ぶ（省略時はコアが撃つ） */
  customShot?: HookshotCustomShot;
  airProbing?: never;
  holdRaycast?: never;
}
interface CustomShotFields {
  shotType: "custom";
  /** 最大射程距離 (blocks)。使い方は各フックショット */
  maxDistance: number;
  customShot: HookshotCustomShot;
  airProbing?: never;
  ballistic?: never;
  onBallisticLand?: never;
  onBallisticFlightTick?: never;
}
/** タイプを決めない（コアが全フックショットをまとめて扱う）ときの形 */
interface AnyShotFields {
  shotType: HookshotShotType;
  /** 山なり（ballistic）以外は必ずある。読むときは shotMaxDistance（system/hook-types.ts）を使う */
  maxDistance?: number;
  customShot?: HookshotCustomShot;
  ballistic?: BallisticShotConfig;
  onBallisticLand?: HookshotBallisticLand;
  onBallisticFlightTick?: (player: Player) => void;
}

export type HookshotShotFields<TShot extends HookshotShotType> = [
  HookshotShotType,
] extends [TShot]
  ? AnyShotFields
  : TShot extends "instant"
    ? InstantShotFields
    : TShot extends "stance"
      ? StanceShotFields
      : TShot extends "ballistic"
        ? BallisticShotFields
        : CustomShotFields;

/**
 * 設置タイプごとの項目。刺す位置 anchorMode は custom のときだけ書ける（省略時は "surface"）。
 * point は "surface"、block は "blockCenter" に決まっている（resolveAnchorMode）。
 * - surface: 視線とブロック表面の交点
 * - blockCenter: 当たったブロックの中心
 */
export type HookshotPlacementFields<TPlacement extends HookshotPlacementType> = [
  HookshotPlacementType,
] extends [TPlacement]
  ? { placementType: HookshotPlacementType; anchorMode?: HookshotAnchorMode }
  : TPlacement extends "custom"
    ? { placementType: "custom"; anchorMode?: HookshotAnchorMode }
    : { placementType: TPlacement; anchorMode?: never };

/**
 * フックショットの定義の型。発射タイプ TShot と設置タイプ TPlacement を渡すと、
 * それぞれに必要な項目が必須になり、合わない項目は書けなくなる（型チェックで組み合わせを確かめる）。
 * 各フックショットの定義の型は、ここに自分のタイプを渡して作る。
 */
export type BaseHookshotDefinition<
  TId extends HookshotId = HookshotId,
  TState extends BaseHookshotState<TId> = BaseHookshotState<TId>,
  TShot extends HookshotShotType = HookshotShotType,
  TPlacement extends HookshotPlacementType = HookshotPlacementType,
> = HookshotDefinitionCommon<TId, TState> &
  HookshotShotFields<TShot> &
  HookshotPlacementFields<TPlacement>;

export type HookshotDefinition = BaseHookshotDefinition<string, any> &
  Partial<
    ReelCapable & AirProbingCapable & RetractCapable & HoldRaycastCapable
  >;

/**
 * 余韻エフェクトの終了理由。
 * - completed: onTick が false を返した
 * - ground / water / climbing / gliding / flying / dimension / newHook / timeout: 共通の終了条件（endOn）
 * - replaced: 同じ種類を開始して置き換えられた（onDuplicate: "replace"）
 * - manual: endAfterEffect で明示的に終了した
 * - death: プレイヤー死亡（宣言不要。コアが常にすべてを終了させる）
 */
export type AfterEffectEndReason =
  | "completed"
  | "ground"
  | "water"
  | "climbing"
  | "gliding"
  | "flying"
  | "dimension"
  | "newHook"
  | "timeout"
  | "replaced"
  | "manual"
  | "death";

/** 余韻エフェクトの onTick に渡す情報 */
export interface AfterEffectContext {
  /** 開始したtick */
  startTick: number;
  /** これまでに更新した回数（最初の更新で 0。開始したTickには更新しないので、最初の更新は開始の次のTick） */
  elapsedTicks: number;
}

/**
 * コアが判定する余韻エフェクトの共通の終了条件。
 * 宣言で書けない特殊な条件は、onTick で false を返して終わらせる。
 */
export interface AfterEffectEndConditions<TData> {
  /** 接地（isOnGround）で終了。最初の armTicks 回の更新では判定しない（地面近くで開始しても即終了しないように） */
  ground?: boolean | { armTicks?: number };
  water?: boolean;
  climbing?: boolean;
  gliding?: boolean;
  flying?: boolean;
  /** 開始時と違うディメンションに移動したら終了 */
  dimension?: boolean;
  /**
   * アクティブなフックが存在したら終了（data を見て条件付きにできる）。
   * 構え中・格納中を含むアクティブ状態の有無で判定する
   */
  newHook?: boolean | ((data: TData) => boolean);
  /** 指定回数の更新を終えたら、次の更新の前に終了 */
  timeoutTicks?: number;
}

/**
 * 余韻エフェクト（フックが外れた後も続く効果）の種類の定義。
 * プレイヤーごとに複数持てて、新しく撃ったアクティブなフックと同時に存在できる。
 */
export interface AfterEffectType<TData> {
  /** 種類のID（例: "cyclone.launch"）。フックショットIDを接頭辞にする */
  id: string;
  /** 由来するフックショットID */
  hookshotId: HookshotId;
  /** 毎Tickの更新。false を返すと終了（reason: "completed"）。data の書き換えはコアが保存する */
  onTick?: (
    player: Player,
    data: TData,
    ctx: AfterEffectContext,
  ) => boolean | void;
  /** 毎Tickの描画（onTick の後） */
  render?: (player: Player, data: TData) => void;
  /** 終了時の後片付け。どの理由で終わっても必ず呼ばれる（ログアウトを除く） */
  onEnd?: (player: Player, data: TData, reason: AfterEffectEndReason) => void;
  /** コアが判定する共通の終了条件 */
  endOn?: AfterEffectEndConditions<TData>;
  /** 同じ種類をもう一度開始したときの扱い（デフォルト: "replace"） */
  onDuplicate?: "replace" | "keep";
  /** true の間はフックショットを撃てない */
  blocksUse?: (player: Player, data: TData) => boolean;
  /** true の間は慣性飛行を止める */
  suppressesInertia?: boolean | ((player: Player, data: TData) => boolean);
}

/** 山なりの軌道の見た目（通過した順に出す、同じ寿命のパーティクル） */
export interface BallisticTrailStyle {
  /** various_hookshot_addon:ballistic_trail（variable.trail_size・trail_life・color_*） */
  particleId: string;
  color: { r: number; g: number; b: number; a: number };
  /** 点の間隔 (blocks) */
  pointSpacing: number;
  /** 軌跡の点が消えるまでの時間 (秒)。出した順に消えるので、手前から消える */
  trailLifetimeSeconds: number;
  trailSize: number;
  /** 飛んでいる装置（先頭）の点 */
  headSize: number;
  headLifetimeSeconds: number;
  /**
   * 撃ったプレイヤーの近くだけ点を小さくする（発射直後の点が視界をふさがないように）。
   * 目から nearDistance 以内は nearScale 倍、fullSizeDistance から先は等倍で、その間はなめらかにつなぐ。
   * 省略時はどこでも等倍
   */
  nearSize?: {
    nearScale: number;
    nearDistance: number;
    fullSizeDistance: number;
  };
}

/** 装置系フックの山なり発射の設定 */
export interface BallisticShotConfig extends BallisticFlightConfig {
  trail: BallisticTrailStyle;
  /** 外れた（何にも当たらず消えた・着弾できなかった）ときの効果音 */
  missSoundId?: string;
  /** 回収で手元へまっすぐ戻る速さ (blocks/tick)。回収（startBallisticReturn）を使うフックだけ（省略時は即時回収） */
  returnSpeed?: number;
  /** 回収で戻るまでの時間（クールタイム）の上限 (ticks)。0 なら即時回収（見た目もクールタイムもなし）。省略時も即時回収 */
  maxReturnTicks?: number;
  /**
   * true なら、着弾したときに「持ち替えていた」「別のフックショットを使っていた」を外れにしない
   * （接続状態を作らず、持ち替えや他のフックショットと組み合わせても消えない装置向け。例: 反重力）
   */
  landRegardlessOfHookState?: boolean;
}

/** 山なりに撃った装置の着弾先 */
export interface BallisticLandTarget {
  hit: BlockRaycastHit;
  /** 刺す位置（anchorMode に従う） */
  anchor: AnchorPosition;
  /** 当たったブロックの整数座標 */
  blockPos: Vector3;
  /** 軌道とブロックの交点 */
  point: Vector3;
  /** 発射したときのスロット */
  slotIndex: number;
}
