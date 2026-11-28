import { Vector3 } from "@minecraft/server";
import {
  BaseHookshotDefinition,
  BaseHookshotState,
  ContinuousReelState,
  ReelCapable,
} from "../../types";

export const ORBIT_HOOKSHOT_ID = "orbit";

export type OrbitDetachReason = "manual" | "centrifugal" | "sag";

export interface OrbitLaunchBonusState {
  hasUsedSinceGrounded: boolean;
  hasBeenAirborne: boolean;
}

export interface OrbitPostDetachEffectState {
  gravityRemainingTicks: number;
  gravityTotalTicks: number;
  initialGravityCancelFactor: number;
  dragRemainingTicks: number;
  dragTotalTicks: number;
  initialRetentionXZ: number;
}

export interface OrbitPhysicsConfig {
  minRadius: number;
  maxOrbitRadius: number;
  entrySpeedDeadzone: number;
  tangentDeadzone: number;
  maxRadialCancel: number;
  maxTransitionTicks: number;
  maxTransitionAnglePerTick: number;
  transitionMinAngleRad: number;
  radialConversionEfficiency: number;
  verticalDominanceRatio: number;
  verticalAnchorThreshold: number;
  maxEllipticity: number;
  ellipticityScale: number;
  verticalMoveRatio: number;
  maxVerticalOffset: number;
  verticalOrbitLatitudeThreshold: number;
  launchBonusSpeed: number;
  launchBonusMaxCentrifugal: number;
  detachCentrifugalThreshold: number;
  autoExpandTicks: number;
  maxAutoExpandSpeedPerTick: number;
  maxSagDistance: number;
  manualDetachBoostSpeed: number;
  postDetachGravityTicks: number;
  postDetachDragTicks: number;
  postDetachInitialRetentionXZ: number;
  momentumExponent: number;
  lowCentrifugalThreshold: number;
  restorationCentrifugalThreshold: number;
  restorationGain: number;
  maxRestorationAccel: number;
  radialSpringGain: number;
  maxOutwardVisualOffset: number;
  collisionMinOrbitSpeed: number;
  collisionSpeedDropRatio: number;
  collisionBounceRestitution: number;
  collisionCooldownTicks: number;
  collisionLookaheadStableTicks: number;
  collisionLookaheadMinDist: number;
  collisionLookaheadSpeedScale: number;
  collisionDownwardTangentThreshold: number;
  collisionDownwardExtraDist: number;
}

export interface OrbitRenderConfig {
  ringParticleId: string;
  warnParticleId: string;
  dangerParticleId: string;
  windBeamParticleId: string;
  windBeamIntervalTicks: number;
  warnCentrifugalRatio: number;
  dangerCentrifugalRatio: number;
  minRingPoints: number;
  maxRingPoints: number;
  pointSpacing: number;
  maxPointSpacing: number;
  spacingRadiusFactor: number;
  ringLaneHalfWidth: number;
}

export interface OrbitSoundConfig {
  hitSoundId: string;
  missSoundId: string;
  snapSoundId: string;
  centrifugalDetachSoundId: string;
  sagDetachSoundId: string;
  collisionBounceSoundId: string;
}

export interface OrbitHookshotState
  extends BaseHookshotState<typeof ORBIT_HOOKSHOT_ID>,
    ContinuousReelState {
  /** アンカーとして固定したベースブロックの座標 */
  blockPos: Vector3;
  /** 3D公転軌道面の単位法線ベクトル（回転方向はこの法線と動径の外積で固定） */
  orbitNormal: Vector3;
  /** 楕円軌道の長軸方向単位ベクトル */
  ellipseAxisA: Vector3;
  /** 楕円軌道の短軸方向単位ベクトル（orbitNormal × ellipseAxisA） */
  ellipseAxisB: Vector3;
  /** 楕円の長半径 a (blocks) */
  semiMajorAxis: number;
  /** 楕円の短半径 b (blocks) */
  semiMinorAxis: number;
  /** 突入時（移行／自動拡張完了時）の基準平均半径（Shift 戻しの上限） */
  initialMeanRadius: number;
  /** アンカー基準の上下高さオフセット (blocks, 0〜+maxVerticalOffset) */
  heightOffset: number;
  /** 軌道面上の直近の単位動径ベクトル */
  lastPlaneRadialDir: Vector3;
  /** 平均半径 (a+b)/2 における基準周回速度 (blocks/tick) */
  orbitSpeed: number;
  /** 過遠心力緩衝（6 ticks 自動拡張）の残りTick数 */
  autoExpandRemainingTicks: number;
  /** 自動拡張の 1 tick あたり半径増加量 (blocks/tick) */
  autoExpandSpeedPerTick: number;
  /** 接続後の経過Tick数 */
  ticksActive: number;
  /** 半径・高さ変化が止まってからの経過Tick数 */
  ticksSinceRadiusChange: number;
  /** 衝突反転後の再判定クールダウン残りTick数 */
  collisionCooldownTicks?: number;
  /** 突入カーブ（Slerp移行フェーズ）の残りTick数 */
  transitionRemainingTicks: number;
  /** 突入カーブ中の現在の進行方向単位ベクトル */
  transitionVelDir?: Vector3;
  /** Jump/Shift による軌道変化に追従するための現在Tickのシフト速度 */
  pendingOrbitShiftVel?: Vector3;
  /** 強制／手動解除の理由 */
  detachReason?: OrbitDetachReason;
}

export interface OrbitHookshotDefinition
  extends BaseHookshotDefinition<typeof ORBIT_HOOKSHOT_ID, OrbitHookshotState>,
    ReelCapable {
  physics: OrbitPhysicsConfig;
  orbitRender: OrbitRenderConfig;
  sounds: OrbitSoundConfig;
}
