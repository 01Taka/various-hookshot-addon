import type { Vector3 } from "@minecraft/server";
import type { PlayerMedium } from "../player-physics";

/**
 * プレイヤーの運動の一元管理（MotionSystem）の型。設計は note/docs/hold-control/motion-system.md。
 * このフォルダ（motion/）は @minecraft/server を型としてしか読み込まない純粋な部分で、計測なしで試せる。
 */

/** 要求を出す機能の名前（定数の一覧にして使う。motionOwner で作る） */
export type MotionOwner = string & { readonly __motionOwner: true };

export function motionOwner(name: string): MotionOwner {
  return name as MotionOwner;
}

/** 重力・抗力の段階 */
export type MotionPriority = "ambient" | "active";

/** シチュエーション（物質による分類。エフェクトは含めない） */
export type MotionSituation =
  | "air"
  | "gliding"
  | "ground"
  | "water"
  | "lava"
  | "cobweb"
  | "powder_snow"
  | "ladder"
  | "ice"
  | "blue_ice";

/** エフェクトが付いているときの振る舞い */
export type EffectBehavior<Rule> = "apply" | "ignore" | Rule;

/** 滑空中の空力の扱い（"apply": 空力を残して抗力・重力だけ反映 / "cancel": 空力を打ち消して drag·v + offset にする） */
export type GlidingBehavior = "apply" | "cancel";

export interface EffectSettings<Rule> {
  levitation?: EffectBehavior<Rule>;
  slowFalling?: EffectBehavior<Rule>;
}

/**
 * 重力の値
 * - "vanilla" : バニラの重力
 * - "zero"    : 0（無重力）
 * - number    : 重力方向への加速度（正が gravityDirection の向き＝下向き）
 */
export type GravityValue = "vanilla" | "zero" | number;

/**
 * 重力の適用方法（省略時は "relative"）
 * - "relative" : value を空気中での重力とみなし、今の媒質（水・溶岩など）での値に換算する。
 *                換算は媒質だけを見る（エフェクト・接地・滑空は見ない）。空気中では value そのもの
 * - "override" : どの媒質でも value をそのまま使う（水中でも空気中と同じにしたいときに書く）
 * - "scale"    : バニラ重力に value を掛ける（倍率）
 * - "add"      : バニラ重力に value を足す
 */
export type GravityMethod = "relative" | "override" | "scale" | "add";

export interface GravityRule {
  value: GravityValue;
  method?: GravityMethod;
  /** true なら常にワールド座標の −Y 固定。false（既定）なら gravityDirection を下とする */
  worldAxis?: boolean;
  /** 滑空中の空力の扱い（既定: "apply"） */
  gliding?: GlidingBehavior;
}

export interface GravitySpec extends GravityRule {
  situation?: Partial<Record<MotionSituation, GravityRule>>;
  /** 外部（シュルカー・ポーション等）のエフェクトの扱い（既定: "apply"） */
  effects?: EffectSettings<GravityRule>;
  /** システムが付与したエフェクトの扱い（既定: "ignore"） */
  systemEffects?: EffectSettings<GravityRule>;
}

/** 抗力（1 tick に残る割合） */
export type AxisDrag =
  | { y: number; xz: number }
  | { x: number; y: number; z: number }
  /** axis は世界の軸（±x・±y・±z）に限る */
  | { along: number; across: number; axis: Vector3 };

/**
 * 抗力の値
 * - "vanilla"   : バニラの抗力
 * - "immovable" : 0（毎 tick 速度を止める）
 * - number      : 全軸同じ維持率
 * - AxisDrag    : 軸別の維持率
 */
export type DragValue = "vanilla" | "immovable" | number | AxisDrag;

/**
 * 抗力の適用方法（省略時は "relative"）
 * - "relative" : value を空気中での抗力とみなし、今の媒質での値に換算する（失う割合の比で掛ける）。
 *                換算は媒質だけを見る（エフェクト・接地・滑空は見ない）。空気中では value そのもの
 * - "override" : どの媒質でも value をそのまま使う（水中でも空気中と同じにしたいときに書く）
 * - "multiply" : バニラ抗力 × value
 * - "min"      : min(バニラ抗力, value) — 強い抵抗を優先
 * - "max"      : max(バニラ抗力, value) — 弱い抵抗を優先
 */
export type DragMethod = "relative" | "override" | "multiply" | "min" | "max";

export interface DragRule {
  value: DragValue;
  method?: DragMethod;
  /** true なら常にワールド軸固定。false（既定）なら gravityDirection を y 軸・垂直面を xz とする */
  worldAxis?: boolean;
  /** 滑空中の空力の扱い（既定: "apply"。"immovable" は自動で "cancel"） */
  gliding?: GlidingBehavior;
}

export interface DragSpec extends DragRule {
  situation?: Partial<Record<MotionSituation, DragRule>>;
  /** 外部エフェクトの扱い（既定: "apply"） */
  effects?: EffectSettings<DragRule>;
  /** システムが付与したエフェクトの扱い（既定: "ignore"） */
  systemEffects?: EffectSettings<DragRule>;
}

/** 接地中に効かせるか（skip は接地中だけ、その要求を出さなかったことにする） */
export type WhenOnGround = "apply" | "skip";

/** 制御する軸：世界の軸の組み合わせか、任意の向き（1 本） */
export type TargetAxes = "xyz" | "x" | "y" | "z" | "xz" | "xy" | "yz" | { dir: Vector3 };

export interface ApproachContext {
  /** 位置（予測込み） */
  position: Vector3;
  /** 速度（予測込み） */
  velocity: Vector3;
  /** 目標がなければなる次の速度（解決した重力・抗力（滑空中バニラ時は滑空モデル）と、目標のない軸の追加の力で計算済み） */
  free: Vector3;
  /** 解決した重力（1 tick の加速度。滑空中は参考値。free を正とする） */
  gravity: Vector3;
  /** 解決した抗力（世界の軸ごと。滑空中は参考値。free を正とする） */
  drag: Vector3;
  medium: PlayerMedium;
  onGround: boolean;
  /** 同じ owner が続けて目標を出している tick 数（0 で最初） */
  ticks: number;
  /** owner ごとの置き場所（続けて出している間だけ持ち越す） */
  state: Record<string, unknown>;
}

/** 到達の仕方：制御する軸の、次の tick の速度を返す */
export type ApproachFn = ((ctx: ApproachContext) => Vector3) & { label?: string };

export interface ArrivalSpec {
  /** 到達の判定に使う点（省略時は速さだけで判定） */
  point?: Vector3;
  /** 位置の誤差の許容値 */
  error: number;
  /** 速さの許容値 */
  speed: number;
  /** 続けて満たす tick 数 */
  ticks: number;
}

export interface TargetRequest {
  axes: TargetAxes;
  approach: ApproachFn;
  forced?: boolean;
  arrival?: ArrivalSpec;
  whenOnGround?: WhenOnGround;
}

/** 移動制限範囲の形（velocity は形そのものが動く速さ。1 tick あたり） */
export type ConstraintShape =
  | { kind: "sphereInside"; center: Vector3; radius: number; velocity?: Vector3 }
  | { kind: "sphereSurface"; center: Vector3; radius: number; velocity?: Vector3 }
  | { kind: "sphereOutside"; center: Vector3; radius: number; velocity?: Vector3 }
  /** 面より normal の反対側へ行かない（(p − point)·normal ≥ 0 の側にいる） */
  | { kind: "halfSpace"; point: Vector3; normal: Vector3; velocity?: Vector3 }
  | { kind: "segment"; a: Vector3; b: Vector3; radius: number; velocity?: Vector3 }
  | { kind: "box"; min: Vector3; max: Vector3; velocity?: Vector3 };

export interface ConstraintRequest {
  shape: ConstraintShape;
  /** 0〜1。外に出てしまった分を 1 tick にどれだけ戻すか（省略時 1） */
  strength?: number;
  /**
   * 0〜1。境界へ当たったときの外向きの速さを 1 tick に何割削るか（省略時 1）。
   * 残すのは、この tick の初めから持っていた外向きの速さ（ぶつかった勢い）の分だけ。この tick の重力・加速度で
   * 外へ出る分は全部削る（ぶら下がっている間に、重力でロープが伸びたままにならないように。motion-test-results.md の 2-4）
   */
  velocityGain?: number;
  /** 0〜1。球の制約で削った速さのうち円弧の分を、接線の速さに戻す割合（省略時 0） */
  restoreTangent?: number;
  /** 1 tick に直してよい速度の上限（省略時は制限なし） */
  maxCorrection?: number;
  /** 境界へ向かう速さを √(2·brakeAccel·距離) までに抑える（省略時は抑えない） */
  brakeAccel?: number;
  whenOnGround?: WhenOnGround;
}

/** contribute に渡す、要求を出す口 */
export interface MotionOutput {
  gravityDirection(dir: Vector3, priority: MotionPriority, options?: { whenOnGround?: WhenOnGround }): void;
  gravity(spec: GravitySpec, priority: MotionPriority, options?: { whenOnGround?: WhenOnGround }): void;
  drag(spec: DragSpec, priority: MotionPriority, options?: { whenOnGround?: WhenOnGround }): void;
  addVelocity(v: Vector3, options?: { whenOnGround?: WhenOnGround }): void;
  addAcceleration(a: Vector3, options?: { whenOnGround?: WhenOnGround }): void;
  addImpulseRaw(i: Vector3, options?: { whenOnGround?: WhenOnGround }): void;
  target(request: TargetRequest): void;
  constraint(request: ConstraintRequest): void;
  /** 古い読み取りの見方の重みを指定する（0 = show、1 = skip。未指定の tick は既定値に戻る） */
  staleSkipWeight?(weight: number): void;
}

/** 前の tick の、この owner の結果 */
export interface MotionOwnerResult {
  /** 目標が効いたか（後から来た目標・forced に負けると false） */
  targetApplied: boolean;
  /** 到達したか */
  arrived: boolean;
  /** 制約が直した速度（張力。全部の制約の合計） */
  constraintImpulse: Vector3;
  /** forced の目標で制約が効かなかったか */
  constraintOverridden: boolean;
}

/**
 * 飛んだ tick（古い読み取り）の頻度から算出するラグ段階（0〜4）。
 * - 0: 安定（過去 60 tick で 0 回）
 * - 1: 軽微（過去 60 tick で 1〜2 回、直近 10 tick は 0 回）
 * - 2: 注意（過去 60 tick で 3 回以上、または直近 10 tick で 1 回以上）
 * - 3: 重い（過去 60 tick で 9 回以上、または直近 10 tick で 3 回以上）
 * - 4: 深刻（過去 60 tick で 20 回以上、または直近 10 tick で 5 回以上）
 */
export type LagLevel = 0 | 1 | 2 | 3 | 4;

export interface MotionSnapshot {
  /** 位置（予測込み） */
  position: Vector3;
  /** 速度（予測込み） */
  velocity: Vector3;
  /** 古い読み取りで、予測で置き換えたか */
  predicted: boolean;
  /** 直近の tick における古い読み取り（predicted）の割合（0〜1） */
  staleRatio: number;
  /** 判定ロジックを隠蔽したラグ段階（0〜4） */
  lagLevel: LagLevel;
  medium: PlayerMedium;
  onGround: boolean;
  /**
   * 今の状況（空中・水中・溶岩中・地面・滑空など）。MotionSystem が抵抗・重力を選ぶのと同じ判定（getMotionSituation(medium, onGround)）。
   * フックショットが媒質で速さや振る舞いを変えるときは、medium を自分で判定せずにこれを使う（判定がフックショットごとにずれないように）。
   */
  situation: MotionSituation;
  /** 前の tick にシステムが加えたインパルス（全体）。"skip" の見方では、読み取りを作った tick にクライアントが使ったインパルス */
  lastImpulse: Vector3;
  /**
   * 加えたが、まだクライアントで効いていないインパルス（"skip" の見方の古い読み取りの tick だけ）。
   * 次にクライアントが進める 1 tick に、この tick のインパルスとまとめて効くので、solver が引く
   */
  pendingImpulse?: Vector3;
}

/** 解決に使う、集めた要求（owner と出した順番つき） */
export interface CollectedRequests {
  gravityDirections: { owner: MotionOwner; order: number; priority: MotionPriority; dir: Vector3; since: number; whenOnGround?: WhenOnGround }[];
  gravity: { owner: MotionOwner; order: number; priority: MotionPriority; spec: GravitySpec; since: number; whenOnGround?: WhenOnGround }[];
  drag: { owner: MotionOwner; order: number; priority: MotionPriority; spec: DragSpec; whenOnGround?: WhenOnGround }[];
  velocity: { owner: MotionOwner; value: Vector3; whenOnGround?: WhenOnGround }[];
  acceleration: { owner: MotionOwner; value: Vector3; whenOnGround?: WhenOnGround }[];
  raw: { owner: MotionOwner; value: Vector3; whenOnGround?: WhenOnGround }[];
  targets: { owner: MotionOwner; order: number; request: TargetRequest; ticks: number; state: Record<string, unknown> }[];
  constraints: { owner: MotionOwner; request: ConstraintRequest }[];
}

export function emptyRequests(): CollectedRequests {
  return { gravityDirections: [], gravity: [], drag: [], velocity: [], acceleration: [], raw: [], targets: [], constraints: [] };
}

export interface MotionSolveOptions {
  /** インパルスの大きさの上限（省略時 10） */
  maxImpulse?: number;
  /** 制約を満たすくり返しの回数（省略時 3） */
  constraintIterations?: number;
  /** 古い読み取りの見方の重み（0 = show、1 = skip。省略時 STALE_SKIP_WEIGHT） */
  staleSkipWeight?: number;
}

export interface MotionSolveResult {
  /** 加えるインパルス（介入がなければ 0） */
  impulse: Vector3;
  /** 介入したか（false ならインパルスを加えない） */
  intervened: boolean;
  /** 目標を入れ、制約で直した後の、次の速度 */
  nextVelocity: Vector3;
  /** 解決した重力・抗力 */
  gravity: Vector3;
  drag: Vector3;
  /** 勝った重力・抗力・目標の owner（なければ null） */
  gravityOwner: MotionOwner | null;
  dragOwners: { x: MotionOwner | null; y: MotionOwner | null; z: MotionOwner | null };
  targetOwner: MotionOwner | null;
  /** 目標のコールバックが失敗し、目標なしとして続けたか */
  targetFailed: boolean;
  /** owner ごとの制約が直した速度と、forced で上書きされたか */
  constraintResults: Map<MotionOwner, { impulse: Vector3; overridden: boolean }>;
  /** インパルスを上限で切った・NaN を 0 にしたか */
  clamped: boolean;
}
