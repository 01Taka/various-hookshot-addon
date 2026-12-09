import { Player, Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const MAGNET_HOOKSHOT_ID = "magnet";

export type MagnetForceMode = "none" | "attract" | "repel";
export interface MagnetPhysicsConfig {
  fullEffectDistance: number;
  zeroEffectDistance: number;
  /**
   * 着地での自動解除を有効にする効果の割合のしきい値。
   * 吸引・反発の入力中に効果の割合がこれを超えたら（実際に効果を受けたら）有効にする
   */
  autoDetachArmEffectRatio: number;
  attractInitialSpeed: number;
  attractAccel: number;
  attractMaxSpeed: number;
  attractGravityCancelStart: number;
  attractGravityCancelRampTicks: number;
  repelBurstSpeed: number;
  repelSustainAccel: number;
  repelRefDistance: number;
  repelBurstCooldownTicks: number;
  repelSustainDelayTicks: number;
  repelSlowFallMinImpulseY: number;
}

export interface MagnetContactAxis {
  dir: Vector3;
  surfaceDist: number;
}

export interface MagnetHookshotState
  extends BaseHookshotState<typeof MAGNET_HOOKSHOT_ID> {
  blockPos: Vector3;
  activeMode: MagnetForceMode;
  isModeEntryTick?: boolean;
  canAutoDetachOnGround?: boolean;
  isStuck?: boolean;
  /** center の吸着の、今までの固定位置（面に触れる位置。離れたら吸着をやめる判定に使う） */
  stuckLocation?: Vector3;
  stuckContactDir?: Vector3;
  lastActiveSoundTick?: number;
  lastRepelBurstTick?: number;
  attractHoldTicks?: number;
  repelHoldTicks?: number;
}

export interface MagnetHookshotDefinition
  extends BaseHookshotDefinition<
    typeof MAGNET_HOOKSHOT_ID,
    MagnetHookshotState
  > {
  hitSoundId: string;
  missSoundId: string;
  detachSoundId: string;
  activeSound: {
    soundId: string;
    intervalTicks: number;
  };
  physics: MagnetPhysicsConfig;
}

export type MagnetSoundPlayer = (
  player: Player,
  soundId: string,
  pitch?: number,
) => void;
