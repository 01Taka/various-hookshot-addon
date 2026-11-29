import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const CYCLONE_HOOKSHOT_ID = "cyclone";

/** 旋回フェーズ（段階A）か、大砲フェーズ（段階B: 目に到達して発射確定）か */
export type CyclonePhase = "swirl" | "cannon";

export interface CyclonePhysicsConfig {
  // ---- 接続 ----
  /** 底面半径の上限。アンカーからこれより遠ければ接続しない（射程） */
  captureMaxRadius: number;
  /** 突入時の接線速度がこの値以下なら視線方向で回転方向を決める */
  tangentSpinDeadzone: number;

  // ---- 半径（Shift で絞る） ----
  /** 基本の回転半径（これより内側から刺すとここまで押し出される） */
  baseRadius: number;
  /** Shift 押下中、目標半径を毎tick絞る割合 */
  shrinkRatio: number;
  /** Shift を離している間、帰着半径へ毎tick戻る割合 */
  relaxRatio: number;
  /** 実際の半径を目標半径へ引き寄せるバネ係数 */
  radiusSpring: number;
  /** バネによる半径方向速度の上限 */
  maxRadialSpeed: number;
  /** 半径スケール（帰着半径 / 目標半径 のべき）の指数 */
  radiusScaleExponent: number;
  /** 半径スケールの上限 */
  maxRadiusScale: number;

  // ---- エネルギー（接線速度の単位で扱う） ----
  /** 風が常に供給する最低限の接線速度 */
  windSpeed: number;
  /** Jump 押下中に加算する接線速度（1tickあたり） */
  jumpSpeedRate: number;
  /** 風の供給速度を超えた分の接線速度が毎tick残る割合 */
  speedDecay: number;
  /** 接線速度の上限 */
  maxSwirlSpeed: number;
  /** 速度・遠心力計算に使う最小半径（0除算防止） */
  minCalcRadius: number;

  // ---- 保持力（グリップ） ----
  /** 基本の保持力（遠心加速度がこれを超えると外へ飛び出す） */
  baseGrip: number;
  /** 突入時の接線速度に掛けて保持力へ加算する係数 */
  entryGripGain: number;
  /** 保持力の上限 */
  maxGrip: number;

  // ---- 釣り合い高度（軸方向） ----
  /** 風柱の基本の高さ */
  columnBaseHeight: number;
  /** 帰着半径に掛けて風柱の高さの下限にする係数（巨大台風ほど高い） */
  columnRadiusRatio: number;
  /** 無入力（エネルギー0）の時に釣り合う高さ（風柱の高さに対する割合） */
  balanceMinRatio: number;
  /** エネルギー最大の時に釣り合う高さ（風柱の高さに対する割合） */
  balanceMaxRatio: number;
  /** 釣り合い高度との差に掛けて目標の上昇速度にするバネ係数 */
  balanceSpring: number;
  /** 無入力時の最高上昇速度（半径スケール倍される） */
  riseBaseSpeed: number;
  /** エネルギー最大で加わる最高上昇速度（半径スケール倍される） */
  riseEnergySpeed: number;
  /** 釣り合い高度より上にいる時の最高沈下速度 */
  maxSinkSpeed: number;
  /** 軸方向の加速度（半径スケール倍される） */
  axialAccel: number;
  /** バニラ重力（1tickあたり。全成分を打ち消すのに使う） */
  gravityPerTick: number;

  // ---- 目・大砲 ----
  /** 目の半径の最小値（小さい台風の目） */
  minEyeRadius: number;
  /** 目の半径の下限 = 帰着半径 × この比率（台風が大きいほど目も大きい） */
  eyeHomeRatio: number;
  /** 目に入ったとみなす、回転半径の目の半径に対する許容倍率 */
  eyeEntryTolerance: number;
  /** 大砲の軸方向加速度（半径スケール倍される） */
  cannonAccel: number;
  /** 大砲の軸方向最高速度 = 確定時の接線速度 × この倍率 */
  cannonSpeedMultiplier: number;
  /** 大砲の軸方向最高速度の絶対上限 */
  cannonSpeedCap: number;
  /** 風柱のこの割合の高さから、大砲の回転を 0 へ減衰させる */
  cannonSpinFadeRatio: number;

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
  vortexParticleId: string;
  spiralTurns: number;
  /** 渦の螺旋1周あたりの点数の上限 */
  maxPointsPerTurn: number;
  /** 渦の螺旋1周あたりの点数の下限 */
  minPointsPerTurn: number;
  /** 円周1ブロックあたりの点数（点数 = 円周 × これ、上下限で制限） */
  pointsPerBlock: number;
  /** 渦の上端が広がる割合（1.0 で円柱） */
  vortexTopFlare: number;
  /** 旋回中は釣り合い高度、大砲中は回転の減衰開始高度に描画するリングのパーティクルID */
  columnTopParticleId: string;
}

export interface CycloneSoundConfig {
  hitSoundId: string;
  missSoundId: string;
  /** 遠心力が保持力を超えて外へ飛び出した時のSE */
  flingSoundId: string;
  /** 壁にエネルギーを奪われ尽くして解除された時のSE */
  wallDrainSoundId: string;
  blockBrokenSoundId: string;
  whirlSoundId: string;
  /** 風切りSEの再生間隔（余裕がある時 → 限界ぎりぎりの時） */
  whirlSlowIntervalTicks: number;
  whirlFastIntervalTicks: number;
  /** 風切りSEのピッチ範囲（限界までの近さ 0 → 1） */
  whirlMinPitch: number;
  whirlMaxPitch: number;
  /** 風切りSEの音量範囲（エネルギー割合 0 → 1） */
  whirlMinVolume: number;
  whirlMaxVolume: number;
  /** 目に到達して大砲が確定した瞬間のSE */
  cannonFireSoundId: string;
  /** 大砲が風柱の上端に届く前に勢いを失った時のSE */
  cannonStallSoundId: string;
  /** 大砲として風柱を突き抜けた時のSE */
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
  /** 角運動量（内部エネルギー）。接線速度 = min(上限, L / 半径) */
  angularMomentum: number;
  /** 目標回転半径 */
  targetRadius: number;
  /** 帰着半径（Shift を離すと戻る半径。風柱の高さ・半径スケールの基準） */
  homeRadius: number;
  /** 保持力（遠心加速度の許容上限） */
  grip: number;
  /** 直近tickで意図した接線速度（壁との接触判定用） */
  lastIntendedSwirl: number;
  /** 大砲確定時の目の半径 */
  cannonRadius: number;
  /** 大砲確定時の接線速度 */
  cannonSwirlSpeed: number;
  /** 大砲確定時の半径スケール */
  cannonRadiusScale: number;
  /** 大砲フェーズの経過tick数 */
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
