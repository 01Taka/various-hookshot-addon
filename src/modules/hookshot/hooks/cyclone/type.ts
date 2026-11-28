import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const CYCLONE_HOOKSHOT_ID = "cyclone";

export interface CyclonePhysicsConfig {
  minAngleGuardRad: number;
  attenuationStartAngleRad: number;
  cutoffAngleRad: number;
  swirlMaxSpeedGain: number;
  swirlAccelGain: number;
  maxSwirlSpeedCap: number;
  maxSwirlAccelCap: number;
  axialMaxSpeedRatio: number;
  axialAccelRatio: number;
  maxAxialSpeedCap: number;
  maxAxialAccelCap: number;
  excessSpeedDecay: number;
  defaultCentripetal: number;
  minCentripetal: number;
  maxCentripetal: number;
  jumpCentripetalRate: number;
  shiftCentripetalRate: number;
  centripetalReturnRate: number;
  minCentrifugalRadius: number;
  tangentSpinDeadzone: number;
  /** 風柱が全力で働く法線方向距離（これを超えると減衰開始） */
  columnFullHeight: number;
  /** 風柱の上限となる法線方向距離（ここで風がゼロになり自動解除） */
  columnMaxHeight: number;
  /** 減衰帯で法線方向速度がこの値以下なら「失速」とみなす */
  columnStallSpeed: number;
  /** 減衰帯で失速が何tick続いたら風柱から放り出されるか */
  columnStallDetachTicks: number;
  /** 半径方向速度の減衰率（1tickあたり、風の減衰係数で比例） */
  radialDamping: number;
  /** バニラ重力（1tickあたりの速度変化量） */
  gravityPerTick: number;
  /** ブレーキ中の法線方向速度の減衰率（1tickあたり） */
  brakeAxialDecay: number;
  /** ブレーキ中の旋回最高速度の倍率 */
  brakeSwirlScale: number;
  /** ブレーキの浮力を全力で保てるtick数 */
  hoverHoldTicks: number;
  /** ブレーキの浮力が完全に尽きるtick数 */
  hoverMaxTicks: number;
  /** ブレーキを離している間の浮力回復速度（tick/tick） */
  hoverRecoverRate: number;
  /** 浮力が風の減衰係数に比例して弱まり始める閾値（これ以上なら全力） */
  hoverWindThreshold: number;
  /** 渦の目の外壁角度（これより内側で旋回→法線方向への変換が始まる） */
  eyeOuterAngleRad: number;
  /** 渦の目の中心角度（これより内側で変換が最大になる） */
  eyeCoreAngleRad: number;
  /** 渦の目での法線方向最高速度の上限 */
  eyeAxialSpeedCap: number;
  /** 渦の目での法線方向加速度の上限 */
  eyeAxialAccelCap: number;
  /** 渦の目で旋回の最高速度を削る割合（削った分が遠心力の低下＝吸い込みになる） */
  eyeSwirlConversion: number;
  /** 手動解除で「風の余韻」が付き始める旋回速度の割合（旋回上限に対する比） */
  slingMinSwirlRatio: number;
  /** 風の余韻の最大持続tick（旋回が上限の時） */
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
  vortexHeight: number;
  minConeAngleRad: number;
  /** 風柱の減衰開始高度に描画するリングのパーティクルID */
  columnTopParticleId: string;
  /** リングの分割数 */
  columnTopRingPoints: number;
  /** 渦の目に入っている間に描画する芯の螺旋の半径 */
  eyeCoreRadius: number;
  /** 芯の螺旋の点数 */
  eyeCorePoints: number;
}

export interface CycloneSoundConfig {
  hitSoundId: string;
  missSoundId: string;
  cutoffDetachSoundId: string;
  blockBrokenSoundId: string;
  whirlSoundId: string;
  whirlSoundIntervalTicks: number;
  /** 風切りSEのピッチ範囲（旋回速度 0 → 上限） */
  whirlMinPitch: number;
  whirlMaxPitch: number;
  /** 風切りSEの音量範囲（風の減衰係数 0 → 1） */
  whirlMinVolume: number;
  whirlMaxVolume: number;
  /** 風柱の頂上で失速・上限超過して放り出された時のSE */
  columnExitSoundId: string;
  /** ブレーキの浮力が弱まり始めた時のSE */
  hoverFadeSoundId: string;
  /** 渦の目に入った瞬間のSE */
  eyeEnterSoundId: string;
  /** 大砲として高速で風柱を突き抜けた時のSE */
  cannonExitSoundId: string;
  /** この法線方向速度以上で風柱を抜けたら大砲扱い */
  cannonExitSpeed: number;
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
  /** 現在の向心力 */
  centripetalForce: number;
  /** 接続後の経過Tick数 */
  ticksActive: number;
  /** 風切りSEの直近再生Tick */
  lastWhirlSoundTick?: number;
  /** 風柱の減衰帯で失速している連続tick数 */
  stallTicks: number;
  /** Shift によるブレーキ中か */
  isBraking: boolean;
  /** ブレーキで消費した浮力tick（離すと徐々に回復） */
  brakeTicks: number;
  /** 渦の目に入っているか（入った瞬間のSE用） */
  inEye: boolean;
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
