import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const CYCLONE_HOOKSHOT_ID = "cyclone";

/**
 * 接続直後の立ち上げ（brake: 減速 → settle: 待ち → spinup: 加速）、
 * 旋回フェーズ（段階A）、大砲フェーズ（段階B: 目の範囲に入って発射確定）
 */
export type CyclonePhase = "brake" | "settle" | "spinup" | "swirl" | "cannon";

export interface CyclonePhysicsConfig {
  // ---- 接続 ----
  /** 底面半径の上限。アンカーからこれより遠ければ接続しない（射程） */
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
  /** 最初に止まったとみなしてから回転を起動するまでの待ち（tick）。速度が戻っても数え直さない */
  startupSettleTicks: number;
  /** 回転の起動から目標の回転速度に達するまで（tick）。この間に半径の縮小と上昇を行う */
  startupSpinUpTicks: number;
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
  /** 速度・半径の計算に使う最小半径（0除算防止） */
  minCalcRadius: number;

  // ---- 大砲 ----
  /** 発射速度 = min(上限, 閾値速度 × (確定時の回転速度 / 閾値速度)^指数 × これ × 大きさの係数) */
  launchMultiplier: number;
  /** 発射速度の指数。1 より大きいほど、閾値ぎりぎりの高速で撃った時に急激に強くなる（最大値は変わらない） */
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
  /** 回転の後の反重力: 直後の打ち消し率（1 で重力を完全に打ち消す）・保持tick・減衰tick */
  antiGravityStart: number;
  antiGravityHoldTicks: number;
  antiGravityDecayTicks: number;
  /** 回転の後の水平方向の反空気抵抗: 直後の打ち消し率（1 で完全に打ち消す）・保持tick・減衰tick */
  antiDragXZStart: number;
  antiDragXZHoldTicks: number;
  antiDragXZDecayTicks: number;
  /** 回転の後の上下方向の反空気抵抗: 直後の打ち消し率（1 で完全に打ち消す）・保持tick・減衰tick */
  antiDragYStart: number;
  antiDragYHoldTicks: number;
  antiDragYDecayTicks: number;
  /** フェーズ1中、実際の速さが意図した速さのこの割合を下回ったら衝突とみなして終了 */
  cannonCollisionRatio: number;
  /** バニラの空中の速度維持率（水平・上下） */
  vanillaDragXZ: number;
  vanillaDragY: number;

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
  /** 軸方向の加速度 */
  axialAccel: number;
  /** バニラ重力（1tickあたり） */
  gravityPerTick: number;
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
 * 下向きに速く落ちながら刺すと立ち上げずに強制解除され、着弾点に逆円錐のサイクロンが発生する。
 * サイクロンの中にいる間は毎tick下向きの速度を一定量ずつ差し引き、下向きの速さが successSpeed を
 * 下回った時点で成功。低速落下を1tick与えて落下ダメージの蓄積を 0 にし、サイクロンを解除する
 * （着地までの保証はない。高い所で止まるほど、そこから落ち直す分のダメージを受ける）。
 * 逆円錐なので中心に近いほど長く中にいられ、減速しきりやすい。減速しきる前に外へ出るか着地すると失敗。
 */
export interface CycloneFallBrakeConfig {
  /** 刺した瞬間の下向き速度がこれを超えたら立ち上げずに強制解除し、受け止めサイクロンを出す（b/t） */
  fallCatchSpeed: number;
  /** サイクロンの高さ（ブロック、着弾点から上へ） */
  height: number;
  /** 底（着弾点の高さ）の半径（ブロック） */
  bottomRadius: number;
  /** 上端の半径（ブロック）。高さに比例して底の半径から広がる */
  topRadius: number;
  /** 中にいる間、毎tick下向きの速度から差し引く量（b/t） */
  decelPerTick: number;
  /** この高さ（底から、ブロック）以下では、減速量を1ブロックごとに 0 まで線形に弱める */
  decelFadeHeight: number;
  /** 下向きの速さがこれを下回ったら成功（b/t） */
  successSpeed: number;
  /** サイクロンが消えるまでの最大tick（一度も入らなかった場合など） */
  lifetimeTicks: number;
  /** 強制解除した時にアイテムへ課すクールタイム（tick） */
  cooldownTicks: number;
  /** アイテムのクールタイムのカテゴリ（アイテムの minecraft:cooldown と一致させる） */
  cooldownCategory: string;
  /** 描画: 高さ方向の輪の段数 */
  renderLevels: number;
  /** 描画: 上端の輪の点数（下の段は半径に比例して減らす） */
  renderTopPoints: number;
  /** 描画: 回転の速さ（rad/tick） */
  renderSpinSpeed: number;
  /** パーティクル（漏斗と同じもの。色は Molang の variable.color_r/g/b/a） */
  particleId: string;
  color: { r: number; g: number; b: number; a: number };
  /** 落下速度超過で強制解除した時のSE */
  catchFailSoundId: string;
  /** サイクロンが発生した時のSE（着弾点で鳴らす） */
  spawnSoundId: string;
  /** 中に入った時のSE */
  enterSoundId: string;
  /** 減速しきって受け止めに成功した時のSE */
  successSoundId: string;
}

/** 受け止めサイクロンの状態（プレイヤーごとに1つ） */
export interface CycloneFallBrakeState {
  dimensionId: string;
  /** 逆円錐の頂点側（底の中心、着弾点の高さ） */
  origin: Vector3;
  /** 発生からの経過tick */
  ticks: number;
  /** 中にいるか（直前の tick） */
  inside: boolean;
  /** 中にいた合計tick */
  insideTicks: number;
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
  /** 大砲フェーズの経過tick数（0 の tick に発射インパルスを与える） */
  cannonTicks: number;
  /** 接続後の経過Tick数 */
  ticksActive: number;
  /** 刺した瞬間の接線方向の速さ（回転方向の成分）。立ち上げの減速・待ちの間はこの速さで回り続け、初期速度の上乗せにも使う */
  startupSwirl: number;
  /** 刺した瞬間の、回転方向と逆向きの接線方向の速さ。立ち上げの減速で半径方向・軸方向と一緒に打ち消す */
  startupCounterSwirl: number;
  /** 立ち上げ中の半径方向の速度（刺した瞬間の値から毎tick減速する。外向きが正） */
  startupRadialVel: number;
  /** 立ち上げ中の軸方向の速度（刺した瞬間の値から毎tick減速する） */
  startupAxialVel: number;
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
  /** 風切りSEの直近再生Tick */
  lastWhirlSoundTick?: number;
}

export interface CycloneDebugConfig {
  /** 物理の順序を確かめるため、位置の変化と速度の比較をチャットに表示する */
  physicsReadout: boolean;
  /** 表示の間隔（集計する tick 数） */
  readoutIntervalTicks: number;
  /** Shift+Jump を押し続けた場合の大砲化までの予測と、実際のずれをチャットに表示する */
  cannonTimingReadout: boolean;
  /** 目標半径が「目 × この倍率」以内で Shift+Jump が押されていたら計測を始める */
  cannonTimingTriggerRatio: number;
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
