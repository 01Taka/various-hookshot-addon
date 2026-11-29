import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const CYCLONE_HOOKSHOT_ID = "cyclone";

/** 旋回フェーズ（段階A）か、大砲フェーズ（段階B: 目の範囲で閾値に達して発射確定）か */
export type CyclonePhase = "swirl" | "cannon";

export interface CyclonePhysicsConfig {
  // ---- 接続 ----
  /** 底面半径の上限。アンカーからこれより遠ければ接続しない（射程） */
  captureMaxRadius: number;
  /** 突入時の接線速度がこの値以下なら視線方向で回転方向を決める */
  tangentSpinDeadzone: number;

  // ---- 角運動量の決定（刺した瞬間） ----
  /** ベース（突入時の接線速度 b/t）の下限 */
  baseMin: number;
  /** ベースの上限 */
  baseMax: number;
  /** ベースが下限の時の初期角速度（rad/tick） */
  omegaScale: number;
  /** 初期角速度 = omegaScale × (ベース / 下限)^この指数（小数乗で伸びを抑える） */
  omegaExponent: number;

  // ---- 閾値・目 ----
  /** 閾値速度（内部の接線速度がこれに達した半径で結末が決まる） */
  critSpeed: number;
  /** 目の範囲の下限 */
  eyeMinRadius: number;
  /** 目の範囲 = max(下限, 初期半径 × この比率) */
  eyeRatio: number;
  /** Jump で絞れる最小半径 */
  minRadius: number;

  // ---- Jump（半径を絞る） ----
  /** Jump 押下中、目標半径を毎tick絞る割合 */
  shrinkRatio: number;
  /** Jump を離している間、初期半径へ毎tick戻る割合 */
  relaxRatio: number;
  /** 実際の半径を目標半径へ引き寄せるバネ係数 */
  radiusSpring: number;
  /** バネによる半径方向速度の上限 */
  maxRadialSpeed: number;

  // ---- Shift（角運動量を足す） ----
  /** Shift 押下中、内部の接線速度を毎tick上げる量（L += これ × 半径） */
  shiftSpeedRate: number;
  /** Shift を離している間、初期の角運動量へ毎tick戻る割合（超過分のみ） */
  shiftRelaxRatio: number;

  // ---- 回転の表現 ----
  /** 実際に動かす接線速度 = min(内部速度, これ × 半径)（rad/tick） */
  maxOmega: number;
  /** 速度・半径の計算に使う最小半径（0除算防止） */
  minCalcRadius: number;

  // ---- 大砲 ----
  /** 発射速度 = min(上限, これ × 確定時の角運動量) */
  launchPerMomentum: number;
  /** 発射速度の上限 */
  launchSpeedCap: number;
  /** 軸方向の勢いが発射速度のこの割合を下回ったら回転を弱め始め、頂点で 0 にする */
  cannonSpinHoldRatio: number;
  /** 風柱の高さを超えてから回転を 0 にするまでの距離 */
  spinBrakeDistance: number;

  // ---- 風柱・釣り合い高度（旋回中） ----
  /** 風柱の基本の高さ */
  columnBaseHeight: number;
  /** 初期半径に掛けて風柱の高さの下限にする係数（巨大台風ほど高い） */
  columnRadiusRatio: number;
  /** 無入力（エネルギー0）の時に釣り合う高さ（風柱の高さに対する割合） */
  balanceMinRatio: number;
  /** エネルギー最大の時に釣り合う高さ（風柱の高さに対する割合） */
  balanceMaxRatio: number;
  /** 釣り合い高度との差に掛けて目標の上昇速度にするバネ係数 */
  balanceSpring: number;
  /** 無入力時の最高上昇速度 */
  riseBaseSpeed: number;
  /** エネルギー最大で加わる最高上昇速度 */
  riseEnergySpeed: number;
  /** 釣り合い高度より上にいる時の最高沈下速度 */
  maxSinkSpeed: number;
  /** 軸方向の加速度 */
  axialAccel: number;
  /** バニラ重力（1tickあたり） */
  gravityPerTick: number;

  // ---- 地形（壁がエネルギーを奪う） ----
  /** 実際の接線速度が意図した速度のこの割合未満なら、壁に触れているとみなす */
  wallContactRatio: number;
  /** 壁に触れている間、内部の接線速度を実速度の側へ引き下げる割合（1tickあたり） */
  wallDrainRate: number;
  /** 壁に触れている間、内部の接線速度がこれを下回ったら解除 */
  wallDetachSpeed: number;

  // ---- 接線スリング（旋回フェーズの手動解除） ----
  /** スリングの強さの基準となる接線速度 */
  slingRefSpeed: number;
  /** 風の余韻が付き始める接線速度の割合（基準速度に対する比） */
  slingMinSwirlRatio: number;
  /** 風の余韻の最大持続tick */
  slingMaxTicks: number;
  /** 風の余韻の最小持続tick */
  slingMinTicks: number;
  /** 風の余韻開始時の水平速度維持率の上限（バニラ空中は 0.91） */
  slingMaxRetentionXZ: number;
}

/**
 * 手動解除後の「風の余韻」（水平方向の空気抵抗軽減）の状態
 */
export interface CyclonePostReleaseState {
  remainingTicks: number;
  totalTicks: number;
  initialRetentionXZ: number;
}

export interface CycloneRenderConfig {
  /** 通常の漏斗パーティクル */
  vortexParticleId: string;
  /** このまま絞ると吹き飛ぶ時の漏斗パーティクル */
  vortexDangerParticleId: string;
  /** 絞っても閾値に届かない時の漏斗パーティクル */
  vortexWeakParticleId: string;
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
  /** 旋回中は釣り合い高度、大砲中は回転のブレーキ開始高度に描画するリングのパーティクルID */
  columnTopParticleId: string;
}

export interface CycloneSoundConfig {
  hitSoundId: string;
  missSoundId: string;
  /** 目の範囲より外で閾値に達して吹き飛んだ時のSE */
  flingSoundId: string;
  /** 壁にエネルギーを奪われ尽くして解除された時のSE */
  wallDrainSoundId: string;
  blockBrokenSoundId: string;
  whirlSoundId: string;
  /** 風切りSEの再生間隔（余裕がある時 → 閾値ぎりぎりの時） */
  whirlSlowIntervalTicks: number;
  whirlFastIntervalTicks: number;
  /** 風切りSEのピッチ範囲（閾値までの近さ 0 → 1） */
  whirlMinPitch: number;
  whirlMaxPitch: number;
  /** 風切りSEの音量範囲（エネルギー割合 0 → 1） */
  whirlMinVolume: number;
  whirlMaxVolume: number;
  /** 大砲が確定して発射した瞬間のSE */
  cannonFireSoundId: string;
  /** 大砲が風柱の上端に届く前に勢いを失った時のSE */
  cannonStallSoundId: string;
  /** 大砲の回転が止まり、自由飛行へ移った時のSE */
  cannonExitSoundId: string;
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
  /** 初期半径（刺した時の回転半径） */
  initialRadius: number;
  /** 刺した時の角運動量 */
  initialMomentum: number;
  /** 現在の角運動量。内部の接線速度 = L / 半径 */
  angularMomentum: number;
  /** 目標回転半径 */
  targetRadius: number;
  /** 直近tickで意図した実際の接線速度（壁との接触判定用） */
  lastIntendedSwirl: number;
  /** 大砲確定時の回転半径 */
  cannonRadius: number;
  /** 大砲確定時の角運動量 */
  cannonMomentum: number;
  /** 大砲フェーズの経過tick数（0 の tick に発射インパルスを与える） */
  cannonTicks: number;
  /** 接続後の経過Tick数 */
  ticksActive: number;
  /** 風切りSEの直近再生Tick */
  lastWhirlSoundTick?: number;
}

export interface CycloneHookshotDefinition
  extends BaseHookshotDefinition<
    typeof CYCLONE_HOOKSHOT_ID,
    CycloneHookshotState
  > {
  physics: CyclonePhysicsConfig;
  cycloneRender: CycloneRenderConfig;
  sounds: CycloneSoundConfig;
}
