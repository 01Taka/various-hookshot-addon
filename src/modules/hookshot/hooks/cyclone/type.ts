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
}

export interface CycloneRenderConfig {
  vortexParticleId: string;
  spiralTurns: number;
  pointsPerTurn: number;
  vortexHeight: number;
  minConeAngleRad: number;
}

export interface CycloneSoundConfig {
  hitSoundId: string;
  missSoundId: string;
  cutoffDetachSoundId: string;
  blockBrokenSoundId: string;
  whirlSoundId: string;
  whirlSoundIntervalTicks: number;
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
