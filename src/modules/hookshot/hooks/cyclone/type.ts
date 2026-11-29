import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const CYCLONE_HOOKSHOT_ID = "cyclone";

/** 旋回フェーズ（段階A）か、大砲フェーズ（段階B: 目の範囲に入って発射確定）か */
export type CyclonePhase = "swirl" | "cannon";

export interface CyclonePhysicsConfig {
  // ---- 接続 ----
  /** 底面半径の上限。アンカーからこれより遠ければ接続しない（射程） */
  captureMaxRadius: number;
  /** 突入時の接線速度がこの値以下なら視線方向で回転方向を決める */
  tangentSpinDeadzone: number;

  // ---- 初期速度（刺した瞬間） ----
  /** 止まって刺した時の初期速度（b/t） */
  initialSpeedMin: number;
  /** 初期速度 = 最小 + これ × √(突入時の接線速度) */
  entrySpeedGain: number;
  /** 初期速度の上限（自動で縮めた時に閾値を超えないよう、閾値の 90% 未満にする） */
  initialSpeedMax: number;

  // ---- 接続直後の自動動作 ----
  /** 自動動作の長さ（tick）。この間は吹き飛び・大砲化を判定しない */
  autoTicks: number;
  /** 自動で縮める目標半径の割合（初期半径に対する比。帰着半径になる） */
  autoShrinkRatio: number;
  /** 自動で上げる目標高度（ブロック） */
  autoLiftHeight: number;

  // ---- 閾値・目 ----
  /** 閾値速度（目の範囲の外でこれを超えると吹き飛ぶ） */
  critSpeed: number;
  /** 目の範囲の下限 */
  eyeMinRadius: number;
  /** 目の範囲 = max(下限, 初期半径 × この比率) */
  eyeRatio: number;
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
  /** バネによる半径方向速度の上限 */
  maxRadialSpeed: number;

  // ---- Shift（ブレーキ） ----
  /** Shift 押下中、ブレーキ係数を毎tick下げる量 */
  brakeRate: number;
  /** ブレーキ係数の下限 */
  brakeMin: number;
  /** Shift を離している間、ブレーキ係数を毎tick戻す量 */
  brakeRecoverRate: number;

  // ---- 回転の表現 ----
  /** 実際に動かす回転速度 = min(内部速度, これ × 半径)（rad/tick） */
  maxOmega: number;
  /** 速度・半径の計算に使う最小半径（0除算防止） */
  minCalcRadius: number;

  // ---- 大砲 ----
  /** 発射速度 = min(上限, 確定時の回転速度 × これ × 大きさの係数) */
  launchMultiplier: number;
  /** 発射速度の上限 */
  launchSpeedCap: number;
  /** 大きさの係数 = clamp(√(初期半径 / これ), 最小, 最大) */
  sizeRefRadius: number;
  sizeMinFactor: number;
  sizeMaxFactor: number;
  /** 軸方向の勢いが発射速度のこの割合を下回ったら回転を弱め始め、頂点で 0 にする */
  cannonSpinHoldRatio: number;
  /** 風柱の高さを超えてから回転を 0 にするまでの距離 */
  spinBrakeDistance: number;

  // ---- 高さ ----
  /** 風柱の基本の高さ */
  columnBaseHeight: number;
  /** 初期半径に掛けて風柱の高さの下限にする係数（巨大台風ほど高い） */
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

  // ---- 地形（壁がエネルギーを奪う） ----
  /** 実際の回転速度が意図した速度のこの割合未満なら、壁に触れているとみなす */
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
  /** このまま絞ると弱い大砲になる時の漏斗パーティクル */
  vortexWeakParticleId: string;
  /** 目の範囲での予測速度が閾値のこの割合未満なら「弱い」とみなす */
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
  /** 旋回中は目標高度、大砲中は回転のブレーキ開始高度に描画するリングのパーティクルID */
  columnTopParticleId: string;
}

export interface CycloneSoundConfig {
  hitSoundId: string;
  missSoundId: string;
  /** 目の範囲より外で閾値を超えて吹き飛んだ時のSE */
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
  /** 風切りSEの音量範囲（閾値までの近さ 0 → 1） */
  whirlMinVolume: number;
  whirlMaxVolume: number;
  /** 大砲が確定して発射した瞬間のSE */
  cannonFireSoundId: string;
  /** 大砲が頂点で放り出された時のSE */
  cannonStallSoundId: string;
  /** 大砲が風柱の上端を越えて自由飛行へ移った時のSE */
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
  /** 帰着半径（自動で縮めた後の半径。Jump を離すとここへ戻る） */
  homeRadius: number;
  /** 基準の角運動量（刺した時に決まり、壁で減る） */
  baseMomentum: number;
  /** ブレーキ係数（Shift で下がり、離すと 1 へ戻る） */
  brakeFactor: number;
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
