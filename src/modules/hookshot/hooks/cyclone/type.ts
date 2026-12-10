import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const CYCLONE_HOOKSHOT_ID = "cyclone";

/**
 * 接続直後の立ち上げ（brake: 減速 → settle: 待ち → spinup: 加速）、
 * 旋回フェーズ（段階A）、大砲フェーズ（段階B: 目の範囲に入って発射確定）
 */
export type CyclonePhase =
  | "brake"
  | "settle"
  | "spinup"
  | "rise"
  | "swirl"
  | "cannon";

export interface CyclonePhysicsConfig {
  // ---- 接続 ----
  /** 底面半径の上限。着弾した瞬間にアンカーからこれより遠ければ外れ（射程） */
  captureMaxRadius: number;
  /** 突入時の接線速度がこの値以下なら視線方向で回転方向を決める */
  tangentSpinDeadzone: number;
  /** 横方向（A/D）入力の大きさがこの値を超えていたら、その向きを回転方向として最優先する */
  strafeSpinDeadzone: number;

  // ---- 初期速度（刺した瞬間） ----
  /** 止まって刺した時の初期速度（b/t） */
  initialSpeedMin: number;
  /** 初期速度 = 最小 + これ × √(突入時の接線速度) */
  entrySpeedGain: number;
  /** 初期速度の上限（自動で縮めた時に閾値を超えないよう、閾値の 90% 未満にする） */
  initialSpeedMax: number;

  // ---- 接続直後の立ち上げ（減速 → 待ち → 加速）。この間は Jump／Shift と各種判定を受け付けない ----
  /** 減速: 半径方向・軸方向の速さを毎tick「速さ × (1 − これ) − 固定値」まで下げる */
  startupBrakeRatio: number;
  /** 減速: 毎tick下げる固定値（b/t） */
  startupBrakeFixed: number;
  /** 減速の最大tick数。この間に一度も startupStopSpeed 未満にならなければ強制解除 */
  startupBrakeMaxTicks: number;
  /** 半径方向・軸方向の速さがこれ未満になったら止まったとみなす（b/t） */
  startupStopSpeed: number;
  /**
   * 減速: y 方向（上下）の速度は、半径方向・軸方向とは別に、毎tick「速度 × (1 − これ)」まで下げる
   * （落下ダメージ対策。減速の対象は水平方向の速度を分けた残り）
   */
  startupFallBrakeRatio: number;
  /**
   * y 方向の速さがこれ以下になって（かつ半径方向・軸方向が止まって）初めて止まったとみなす（b/t）。
   * 止まったとみなした時に落下距離をリセットする。startupBrakeMaxTicks 以内に届かなければ強制解除
   */
  startupFallStopSpeed: number;
  /** 最初に止まったとみなしてから回転を起動するまでの待ち（tick）。速度が戻っても数え直さない */
  startupSettleTicks: number;
  /** 回転の起動から目標の回転速度に達するまで（tick）。この間に半径の縮小と上昇を行う */
  startupSpinUpTicks: number;
  /**
   * 起動時の上昇の速さ（b/t、台風の軸の向き）。回転を起動してから目標高度（軸方向の高さ）まで、この速さで上げる。
   * 加速（spinup）が終わっても上がりきっていなければ、上昇（rise）を続け、上がりきるまで Jump／Shift を受け付けない
   */
  startupRiseSpeed: number;
  /** 目標高度との差がこれ以下なら上がりきったとみなす（ブロック） */
  startupRiseTolerance: number;
  /**
   * 回転を起動してから上がりきるまでの制限時間（tick）。超えたら強制解除する（ブロックに引っ掛かって上がれない場合など）
   */
  startupRiseMaxTicks: number;
  /** 自動で縮める目標半径の割合（初期半径に対する比。帰着半径になる） */
  autoShrinkRatio: number;
  /** 帰着半径へ自動で縮める速さの上限（ブロック/tick）。大きい台風で一度に縮めすぎない */
  autoShrinkMaxPerTick: number;
  /** 自動で上げる目標高度（ブロック） */
  autoLiftHeight: number;

  // ---- 閾値・目 ----
  /** 閾値速度（これを超えると吹き飛ぶ） */
  critSpeed: number;
  /** 目 = clamp(初期半径 × 比率, 下限, 上限)。ここに入った瞬間に大砲化 */
  eyeRatio: number;
  eyeMinRadius: number;
  eyeMaxRadius: number;
  /** Jump で絞れる最小半径 */
  minRadius: number;
  /** 目に入ったとみなす、回転半径の目の範囲に対する許容倍率 */
  eyeEntryTolerance: number;

  // ---- Jump（絞って昇る） ----
  /** Jump 押下中、目標半径を毎tick絞る割合 */
  shrinkRatio: number;
  /** Jump を離している間、帰着半径へ毎tick戻る割合 */
  relaxRatio: number;
  /** Jump 押下中、目標高度を毎tick上げる量（ブロック） */
  jumpLiftRate: number;
  /** 実際の半径を目標半径へ引き寄せるバネ係数 */
  radiusSpring: number;
  /**
   * 半径のずれの蓄積（積分）に掛けて半径方向速度へ足す係数。
   * 速く回るほど外へ押し出される一定の誤差があり、バネだけではずれが 0 にならないため、蓄積で打ち消す
   */
  radiusIntegralGain: number;
  /** 半径のずれの蓄積を毎tick残す割合（1 未満で古いずれを少しずつ忘れ、溜まりすぎを防ぐ） */
  radiusIntegralLeak: number;
  /** 蓄積による半径方向速度の補正の上限 */
  radiusIntegralMaxSpeed: number;
  /** バネによる半径方向速度の上限 */
  maxRadialSpeed: number;

  // ---- 底 ----
  /** 台風の底面（回転を起動した時に決まる）よりこれ以上後ろへ抜けたら強制解除 */
  bottomBreachDepth: number;

  // ---- 回転の表現 ----
  /** 実際に動かす回転速度 = min(内部速度, これ × 半径)（rad/tick） */
  maxOmega: number;

  // ---- 大砲 ----
  /**
   * 発射速度 = min(上限, 閾値速度 × (確定時の回転速度 / 閾値速度)^この指数 × 大きさの係数)。
   * 1 より大きいほど、閾値ぎりぎりの高速で撃った時に急激に強くなる（最大値は変わらない）
   */
  launchExponent: number;
  /** 発射速度の上限 */
  launchSpeedCap: number;
  /**
   * 大きさの係数 = max(最小, (min(初期半径, 上限半径) / 基準半径) ^ 指数)。
   * 横向きの大砲は大きな台風を作りにくいので、大きさの影響は弱く、上限半径で頭打ちにする。
   */
  sizeRefRadius: number;
  sizeCapRadius: number;
  sizeExponent: number;
  sizeMinFactor: number;
  /** 発射後フェーズ1（目による回転と法線方向の速度を維持）の長さ（tick） */
  cannonHoldTicks: number;
  /** フェーズ1の最後のこの tick 数で回転を 0 まで弱める（軸と平行に飛び出す） */
  cannonSpinFadeTicks: number;
  /** 回転の後の反重力（回転直後は重力を完全に打ち消す）: 保持tick・減衰tick */
  antiGravityHoldTicks: number;
  antiGravityDecayTicks: number;
  /** 回転の後の水平方向の反空気抵抗（回転直後は完全に打ち消す）: 保持tick・減衰tick */
  antiDragXZHoldTicks: number;
  antiDragXZDecayTicks: number;
  /** 回転の後の上下方向の反空気抵抗（回転直後は完全に打ち消す）: 保持tick・減衰tick */
  antiDragYHoldTicks: number;
  antiDragYDecayTicks: number;
  /** フェーズ1中、実際の速さが意図した速さのこの割合を下回ったら衝突とみなして終了 */
  cannonCollisionRatio: number;
  /** 大砲を発射した時にアイテムへ付けるクールタイム（tick）。明けたら、飛んでいる途中でも次を撃てる（撃つと発射後の効果は終わる） */
  cannonCooldownTicks: number;

  // ---- 高さ ----
  /** 台風の高さ（Jump で上昇できる上限）の下限 */
  columnMinHeight: number;
  /** 台風の高さ = max(下限, 初期半径 × この係数) */
  columnRadiusRatio: number;
  /** 目標高度との差に掛けて目標の上昇速度にするバネ係数 */
  heightSpring: number;
  /** 最高上昇速度 */
  maxRiseSpeed: number;
  /** 最高下降速度 */
  maxSinkSpeed: number;
  /**
   * 高さのずれ（目標高度 − 実際の高さ、軸方向）の蓄積に掛けて軸方向速度へ足す係数。
   * バネだけでは一定のずれ（目標より下で安定する）が残るため、蓄積で打ち消して目標高度（描画のリング）に合わせる
   */
  heightIntegralGain: number;
  /** 高さのずれの蓄積を毎tick残す割合（1 未満で古いずれを少しずつ忘れ、溜まりすぎを防ぐ） */
  heightIntegralLeak: number;
  /** 蓄積による軸方向速度の補正の上限（b/t） */
  heightIntegralMaxSpeed: number;
  /** 軸方向の加速度 */
  axialAccel: number;
  /**
   * 立ち上げ・旋回中、今の速度の推定に読み取った速度を取り込む割合（0〜1）。残りは直前に与えた速度の予測を使う。
   * 1 未満にすると、ラグで読み取った速度が遅れても補正を重ねて与えず発振しない。1 なら読み取った速度をそのまま使う
   */
  swirlImpulseGain: number;

  // ---- 地形（壁がエネルギーを奪う） ----
  /** 実際の速さ（中心軸に垂直な平面内での速度の大きさ）が意図した回転速度のこの割合未満なら、壁に触れているとみなす */
  wallContactRatio: number;
  /** 壁に触れている間、内部速度を実速度の側へ引き下げる割合（1tickあたり） */
  wallDrainRate: number;
  /** 壁に触れている間、内部速度がこれを下回ったら解除 */
  wallDetachSpeed: number;

  // ---- 接線スリング（旋回フェーズの手動解除） ----
  /** スリングの強さの基準となる回転速度 */
  slingRefSpeed: number;
  /** 風の余韻が付き始める回転速度の割合（基準速度に対する比） */
  slingMinSwirlRatio: number;
  /** 風の余韻の最大持続tick */
  slingMaxTicks: number;
  /** 風の余韻の最小持続tick */
  slingMinTicks: number;
  /** 風の余韻開始時の水平速度維持率の上限（バニラ空中は 0.91） */
  slingMaxRetentionXZ: number;
}

/**
 * 大砲の発射後の状態（フックショットとしては解除済み）。
 * フェーズ1: 目による回転と法線方向の速度を維持
 * フェーズ2: 反重力・反空気抵抗をそれぞれの曲線で元に戻す
 */
export interface CycloneLaunchState {
  dimensionId: string;
  /** 渦の中心軸の通る点（アンカー） */
  anchor: Vector3;
  axisNormal: Vector3;
  spinSign: number;
  lastPerpDir: Vector3;
  /** 目の半径（フェーズ1で回る半径） */
  radius: number;
  /** フェーズ1の回転速度（実際に回る速さ） */
  swirlSpeed: number;
  /** 法線方向の発射速度 */
  launchSpeed: number;
  phase: 1 | 2;
  /** 現在のフェーズの経過tick */
  ticks: number;
  /** 直近tickで意図した速さ（衝突判定用） */
  lastIntendedSpeed: number;
}

/**
 * 手動解除後の「風の余韻」（水平方向の空気抵抗軽減）の状態
 */
export interface CyclonePostReleaseState {
  remainingTicks: number;
  totalTicks: number;
  initialRetentionXZ: number;
}

/**
 * 落下中に刺した時の「受け止めサイクロン」（落下ダメージ無効化）の設定。
 * 下向きに速く落ちながら刺すと立ち上げずに強制解除され、アンカーから高さ height まで立ち上がる
 * 垂直な台風が発生する。どこに刺しても、以前の仕様で真下に刺した時と同じく高さだけで判定する
 * （水平方向の距離は見ない）。アンカーの y から height までの間は毎tick下向きの速度を一定量ずつ差し引き、
 * 下向きの速さが successSpeed を下回った時点で成功。落下ダメージの蓄積を 0 にし、サイクロンを解除する
 * （着地までの保証はない。高い所で止まるほど、そこから落ち直す分のダメージを受ける）。
 * アンカーがプレイヤーと同じか高い場合は、エフェクトだけ一瞬出して消える。どちらでもクールタイムは付く。
 */
export interface CycloneFallBrakeConfig {
  /**
   * 起動した瞬間、プレイヤーがアンカーより上にいて、アンカーから見たプレイヤーの仰角がこれ以上（度）なら、
   * 立ち上げずに強制解除し、受け止めサイクロン（縦向きの台風）を出す。落下の速さは見ない
   */
  minElevationDeg: number;
  /** 足元に撃った判定: アンカーまでの距離がこれ以下（ブロック） */
  footMaxDistance: number;
  /** 足元に撃った判定: 足の高さがアンカーの高さからこれだけ下までなら含める（ブロック。誤差の余裕） */
  footMaxBelow: number;
  /** 台風の高さ（ブロック、アンカーの y から上へ）。この間だけ減速し、漏斗もこの高さまで描く */
  height: number;
  /** 台風の中（アンカーの y から height まで）にいる間、毎tick下向きの速度から差し引く量（b/t） */
  decelPerTick: number;
  /** この高さ（底から、ブロック）以下では、減速量を1ブロックごとに 0 まで線形に弱める */
  decelFadeHeight: number;
  /** 下向きの速さがこれを下回ったら成功（b/t） */
  successSpeed: number;
  /** サイクロンが消えるまでの最大tick（一度も入らなかった場合など） */
  lifetimeTicks: number;
  /** 発動した時にアイテムへ課すクールタイム（tick）。アンカーの高さに関わらず付く */
  cooldownTicks: number;
  /**
   * 上昇気流: 発動した瞬間の下向きの速さがこれ以下なら（止まっている・ゆっくり落ちている）、減速の代わりに
   * 真上へまっすぐ updraftHeight だけ持ち上げる（b/t）
   */
  updraftMaxFallSpeed: number;
  /** 上昇気流で持ち上げる最小の高さ（ブロック、発動した時の足の高さから） */
  updraftMinHeight: number;
  /** 上昇気流で、真下の地面からこの高さまでは持ち上げる（updraftMinHeight と高い方。地面はこの距離まで探す） */
  updraftGroundHeight: number;
  /** 上昇気流のクールタイム（tick） */
  updraftCooldownTicks: number;
  /** 上昇気流を、地面に着かずに空中で続けて使ったときのクールタイム（tick） */
  updraftChainCooldownTicks: number;
  /** 上昇気流で上がる速さ（b/t） */
  updraftSpeed: number;
  /** 上昇気流の上下方向の速度を1tickに変えられる量（b/t²）。落ちていた勢いを急に反転させないため */
  updraftAccel: number;
  /** 上昇気流で、目標の高さとの差がこれ以下なら上がりきったとみなす（ブロック） */
  updraftTolerance: number;
  /** 上昇気流の最大tick。天井に当たるなどで上がりきれなければ、ここで終わる */
  updraftMaxTicks: number;
  /** 上昇気流が始まったときの効果音 */
  updraftSoundId: string;
  /** 描画: 漏斗の上端（プレイヤーの足元）の半径（ブロック）。Jump で絞った後のようにすぼめておく */
  funnelTopRadius: number;
  /** 描画: 漏斗の底（アンカー）の半径（ブロック） */
  funnelBottomRadius: number;
  /** 描画: 螺旋が1周する高さ（ブロック）。巻き数は高さに比例（下限は cycloneRender.spiralTurns） */
  funnelBlocksPerTurn: number;
  /** 描画: 螺旋1周あたりの点数 */
  funnelPointsPerTurn: number;
  /** 描画: 螺旋の合計点数の上限 */
  funnelMaxPoints: number;
  /** アンカーが高い場合に一瞬出す、展開しきった台風の上端の半径（ブロック、固定） */
  fizzleRadius: number;
  /** アンカーが高い場合に一瞬出す台風の漏斗の高さ（ブロック。通常時の漏斗の高さの下限と同じ） */
  fizzleFunnelHeight: number;
  /** アンカーが高い場合に台風を出しておく tick（大きさを保ったまま出し、時間が来たら消す） */
  fizzleTicks: number;
  /** 漏斗の色（通常時の水色で固定。Molang の variable.color_r/g/b/a） */
  color: { r: number; g: number; b: number; a: number };
  /**
   * 底から decelFadeHeight 以下で、減速が弱まることを示す色（底で減速 0 の色）。
   * 各点の色を、その高さでの減速の強さに合わせて color からこの色へ近づける
   */
  fadeColor: { r: number; g: number; b: number; a: number };
  /** 落下速度超過で強制解除した時のSE */
  catchFailSoundId: string;
  /** サイクロンが発生した時のSE（アンカーで鳴らす） */
  spawnSoundId: string;
  /** 中に入った時のSE */
  enterSoundId: string;
  /** 減速しきって受け止めに成功した時のSE */
  successSoundId: string;
}

/** 受け止めサイクロンの状態（プレイヤーごとに1つ） */
export interface CycloneFallBrakeState {
  /** 漏斗の底（アンカーの位置。y が減速の底の高さ） */
  origin: Vector3;
  /** 中にいるか（直前の tick） */
  inside: boolean;
  /** 中にいた合計tick */
  insideTicks: number;
}

/**
 * アンカーがプレイヤーと同じか高い場合に一瞬出す、すぼめずに展開しきった台風の状態。
 * 着地しても消えずに fizzleTicks まで出しておくため、受け止めサイクロンとは別の余韻エフェクトにしている。
 */
/** 上昇気流（受け止めサイクロンを、止まっている・ゆっくり落ちているときに出した場合）の状態 */
export interface CycloneUpdraftState {
  /** 漏斗の底（アンカーの位置） */
  origin: Vector3;
  /** 持ち上げる目標の足の高さ（y） */
  targetY: number;
}

export interface CycloneFallBrakeFizzleState {
  /** 漏斗の底（アンカーの位置） */
  origin: Vector3;
}

/** 漏斗の色の1点（閾値までの近さ ratio でのRGBA。各成分 0〜1） */
export interface CycloneColorStop {
  ratio: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface CycloneRenderConfig {
  /** 漏斗パーティクル（色は Molang の variable.color_r/g/b/a で渡す） */
  vortexParticleId: string;
  /**
   * 漏斗の色のグラデーション。閾値までの近さ（現在の回転速度 / 閾値速度 = HUD の閾値%）で
   * 隣り合う点の間を線形補間する。ratio の昇順に並べる
   */
  vortexColorStops: CycloneColorStop[];
  /** HUD の予測で、目での予測速度が閾値のこの割合未満なら「弱い」とみなす */
  weakSpeedRatio: number;
  spiralTurns: number;
  /** 螺旋1周あたりの点数の上限 */
  maxPointsPerTurn: number;
  /** 螺旋1周あたりの点数の下限 */
  minPointsPerTurn: number;
  /** 円周1ブロックあたりの点数（点数 = 円周 × これ、上下限で制限） */
  pointsPerBlock: number;
  /** 漏斗がアンカーへ流れ込む速さ（1tickあたり、全長に対する割合） */
  funnelFlowSpeed: number;
  /** リングの半径を目標半径に対して広げる割合 */
  vortexTopFlare: number;
  /** 旋回中は目標高度、大砲中は台風の高さに描画するリングのパーティクルID */
  columnTopParticleId: string;
}

export interface CycloneSoundConfig {
  hitSoundId: string;
  missSoundId: string;
  /** 目の範囲より外で閾値を超えて吹き飛んだ時のSE */
  flingSoundId: string;
  /** 壁にエネルギーを奪われ尽くして解除された時のSE */
  wallDrainSoundId: string;
  /** 台風の底より後ろへ抜けて解除された時のSE */
  bottomBreachSoundId: string;
  /** 立ち上げの減速で止まり切れずに解除された時のSE */
  startupFailSoundId: string;
  blockBrokenSoundId: string;
  whirlSoundId: string;
  /** 風切りSEの再生間隔（余裕がある時 → 閾値ぎりぎりの時） */
  whirlSlowIntervalTicks: number;
  whirlFastIntervalTicks: number;
  /** 風切りSEのピッチ範囲（閾値までの近さ 0 → 1） */
  whirlMinPitch: number;
  whirlMaxPitch: number;
  /** 風切りSEの音量範囲（閾値までの近さ 0 → 1） */
  whirlMinVolume: number;
  whirlMaxVolume: number;
  /** 大砲が確定して発射した瞬間のSE */
  cannonFireSoundId: string;
  /** 風の余韻付きで手動解除（スリング）した時のSE */
  slingReleaseSoundId: string;
}

export interface CycloneHookshotState
  extends BaseHookshotState<typeof CYCLONE_HOOKSHOT_ID> {
  /** 支点ブロックの座標 */
  blockPos: Vector3;
  /** 渦の中心軸 N（単位ベクトル）。大砲の撃ち出し方向 */
  axisNormal: Vector3;
  /** 回転方向符号 (+1 または -1) */
  spinSign: number;
  /** 中心軸に直交する直近の単位動径ベクトル */
  lastPerpDir: Vector3;
  /** 現在のフェーズ */
  phase: CyclonePhase;
  /** 初期半径（回転を起動した時の回転半径。それまでは刺した時の値） */
  initialRadius: number;
  /** 帰着半径（自動で縮めた後の半径。Jump を離すとここへ戻る） */
  homeRadius: number;
  /** 角運動量（刺した時に決まる。絞ると回転速度 = L / 半径 が上がる） */
  angularMomentum: number;
  /** 保持中の回転速度（Shift 押下中。0 なら保持していない） */
  holdSpeed: number;
  /** 目標回転半径 */
  targetRadius: number;
  /** 目標高度（軸方向距離） */
  targetHeight: number;
  /** 直近tickで意図した実際の回転速度（壁との接触判定用） */
  lastIntendedSwirl: number;
  /** 大砲確定時の回転半径 */
  cannonRadius: number;
  /** 大砲確定時の回転速度（実際に回っていた速さ） */
  cannonSwirlSpeed: number;
  /** 大砲の発射速度 */
  cannonLaunchSpeed: number;
  /** 接続後の経過Tick数 */
  ticksActive: number;
  /** 刺した瞬間の接線方向の速さ（回転方向の成分）。立ち上げの減速・待ちの間はこの速さで回り続け、初期速度の上乗せにも使う */
  startupSwirl: number;
  /** 刺した瞬間の、回転方向と逆向きの接線方向の速さ。立ち上げの減速で半径方向・軸方向と一緒に打ち消す */
  startupCounterSwirl: number;
  /** 立ち上げ中の半径方向の速度（刺した瞬間の水平方向の速度の分。毎tick減速する。外向きが正） */
  startupRadialVel: number;
  /** 立ち上げ中の軸方向の速度（刺した瞬間の水平方向の速度の分。毎tick減速する） */
  startupAxialVel: number;
  /** 立ち上げ中の y 方向の速度（刺した瞬間の値から毎tick startupFallBrakeRatio で減速する） */
  startupFallVel: number;
  /** 立ち上げの現在の段階（brake / settle / spinup）の経過tick */
  startupTicks: number;
  /** 加速を始めた時の回転速度 */
  spinStartSwirl: number;
  /** 台風の底面の軸方向距離（回転を起動した時点で min(0, その時の高さ) に決まる） */
  bottomAxial: number;
  /** 直前の tick に与えた目標速度（今の速度を推定する基準。ラグで遅れた読み取り値に頼らないため） */
  lastAppliedVel?: Vector3;
  /** 半径のずれ（目標半径 − 実際の半径）の蓄積。回転を起動した時に 0 へ戻す */
  radialErrorIntegral?: number;
  /** 高さのずれ（目標高度 − 実際の高さ）の蓄積。旋回に入るまで 0 */
  heightErrorIntegral?: number;
  /** 風切りSEの直近再生Tick */
  lastWhirlSoundTick?: number;
}

export interface CycloneDebugConfig {
  /** 受け止めサイクロンの各段階（発生・突入・成功・離脱）と、その後の落下ダメージ・死亡をチャットに表示する */
  fallBrakeReadout: boolean;
}

export interface CycloneHookshotDefinition
  extends BaseHookshotDefinition<
    typeof CYCLONE_HOOKSHOT_ID,
    CycloneHookshotState
  > {
  physics: CyclonePhysicsConfig;
  fallBrake: CycloneFallBrakeConfig;
  cycloneRender: CycloneRenderConfig;
  sounds: CycloneSoundConfig;
  /** 一時的なデバッグ設定 */
  debug: CycloneDebugConfig;
}
