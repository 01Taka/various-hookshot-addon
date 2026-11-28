import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const CYCLONE_HOOKSHOT_ID = "cyclone";

/** 旋回フェーズ（段階A: 目の外）か、大砲フェーズ（段階B: 目に到達して発射確定）か */
export type CyclonePhase = "swirl" | "cannon";

export interface CyclonePhysicsConfig {
  // ---- 射撃・接続 ----
  /** 接続できる中心軸からの最大垂直距離（これより外からは接続できない） */
  entryMaxRadius: number;
  /** 接続できる最小の法線方向距離（面の裏側からの接続を防ぐ） */
  entryMinAxialDist: number;
  /** 突入時の接線速度がこの値以下なら視線方向で回転方向を決める */
  tangentSpinDeadzone: number;

  // ---- 半径（Shift で絞る） ----
  /** 基本の目標回転半径 */
  baseRadius: number;
  /** 絞れる最小の目標回転半径 */
  minRadius: number;
  /** Shift 押下中に目標半径を絞る速度（1tickあたり） */
  shrinkRate: number;
  /** Shift を離している間、基本半径へ戻る速度（1tickあたり） */
  relaxRate: number;
  /** 実際の半径を目標半径へ引き寄せるバネ係数 */
  radiusSpring: number;
  /** バネによる半径方向速度の上限 */
  maxRadialSpeed: number;
  /** 半径スケール（基本半径 / 目標半径）に掛ける指数 */
  radiusScaleExponent: number;
  /** 半径スケールの下限・上限 */
  minRadiusScale: number;
  maxRadiusScale: number;

  // ---- エネルギー（Jump で角運動量を加算） ----
  /** 風が常に供給する最低限の角運動量（無入力でもゆるく回る） */
  windAngularMomentum: number;
  /** Jump 押下中に加算する角運動量（1tickあたり） */
  jumpAngularRate: number;
  /** 風の供給量を超えた分の角運動量の時間減衰率（1tickあたり残す割合） */
  angularDecay: number;
  /** 角運動量の上限 */
  maxAngularMomentum: number;
  /** 遠心力・接線速度計算に使う最小半径（0除算防止） */
  minCalcRadius: number;

  // ---- 保持力（グリップ） ----
  /** 基本の保持力（遠心加速度がこれを超えると外へ飛び出す） */
  baseGrip: number;
  /** 突入時の接線速度に掛けて保持力へ加算する係数 */
  entryGripGain: number;
  /** 保持力の上限 */
  maxGrip: number;

  // ---- 法線方向（上昇） ----
  /** 旋回に関係なく風が与える法線方向の最高速度 */
  axialBaseSpeed: number;
  /** 接線速度に比例して加わる法線方向最高速度の係数（半径スケール倍される） */
  axialSpeedRatio: number;
  /** 法線方向最高速度の上限（半径スケール倍される） */
  axialSpeedCap: number;
  /** 法線方向の加速度（半径スケール倍される） */
  axialAccel: number;
  /** 最高速度超過分の減衰率（風の強さに比例） */
  excessSpeedDecay: number;

  // ---- 目・大砲 ----
  /** この半径以下に到達したら大砲が確定する */
  eyeRadius: number;
  /** 大砲フェーズの法線方向加速度（半径スケール倍される） */
  cannonAccel: number;
  /** 大砲の最高速度 = 確定時の速さ × この倍率 */
  cannonSpeedMultiplier: number;
  /** 大砲の最高速度の絶対上限 */
  cannonSpeedCap: number;

  // ---- 風柱 ----
  /** 風柱が全力で働く法線方向距離（半径スケール倍される） */
  columnFullHeight: number;
  /** 風柱の上限となる法線方向距離（半径スケール倍される） */
  columnMaxHeight: number;
  /** 減衰帯で法線方向速度がこの値以下なら「失速」とみなす */
  columnStallSpeed: number;
  /** 減衰帯で失速が何tick続いたら風柱から放り出されるか */
  columnStallDetachTicks: number;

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
  pointsPerTurn: number;
  /** 渦の上端が広がる割合（1.0 で円柱） */
  vortexTopFlare: number;
  /** 風柱の減衰開始高度に描画するリングのパーティクルID */
  columnTopParticleId: string;
  /** リングの分割数 */
  columnTopRingPoints: number;
  /** 大砲フェーズで描画する芯の螺旋の半径 */
  cannonCoreRadius: number;
  /** 芯の螺旋の点数 */
  cannonCorePoints: number;
}

export interface CycloneSoundConfig {
  hitSoundId: string;
  missSoundId: string;
  /** 遠心力が保持力を超えて外へ飛び出した時のSE */
  flingSoundId: string;
  blockBrokenSoundId: string;
  whirlSoundId: string;
  /** 風切りSEの再生間隔（余裕がある時 → 限界ぎりぎりの時） */
  whirlSlowIntervalTicks: number;
  whirlFastIntervalTicks: number;
  /** 風切りSEのピッチ範囲（限界までの近さ 0 → 1） */
  whirlMinPitch: number;
  whirlMaxPitch: number;
  /** 風切りSEの音量範囲（風の減衰係数 0 → 1） */
  whirlMinVolume: number;
  whirlMaxVolume: number;
  /** 風柱の頂上で失速・上限超過して放り出された時のSE */
  columnExitSoundId: string;
  /** 目に到達して大砲が確定した瞬間のSE */
  cannonFireSoundId: string;
  /** 大砲として風柱を突き抜けた時のSE */
  cannonExitSoundId: string;
  /** 風の余韻付きで手動解除（スリング）した時のSE */
  slingReleaseSoundId: string;
}

export interface CycloneHookshotState
  extends BaseHookshotState<typeof CYCLONE_HOOKSHOT_ID> {
  /** 支点ブロックの座標 */
  blockPos: Vector3;
  /** 渦の中心軸 N（着弾面の外向き単位法線ベクトル） */
  axisNormal: Vector3;
  /** 回転方向符号 (+1 または -1) */
  spinSign: number;
  /** 中心軸に直交する直近の単位動径ベクトル */
  lastPerpDir: Vector3;
  /** 現在のフェーズ */
  phase: CyclonePhase;
  /** 角運動量（エネルギー）。接線速度 = L / 半径 */
  angularMomentum: number;
  /** 目標回転半径 */
  targetRadius: number;
  /** 保持力（遠心加速度の許容上限） */
  grip: number;
  /** 大砲確定時の半径スケール（大砲フェーズ中は固定） */
  cannonRadiusScale: number;
  /** 大砲確定時の速さ（確定tickの次に法線方向へ変換する） */
  cannonEntrySpeed: number;
  /** 大砲フェーズの経過tick数 */
  cannonTicks: number;
  /** 接続後の経過Tick数 */
  ticksActive: number;
  /** 風切りSEの直近再生Tick */
  lastWhirlSoundTick?: number;
  /** 風柱の減衰帯で失速している連続tick数 */
  stallTicks: number;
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
