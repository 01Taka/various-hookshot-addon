import { Vector3 } from "@minecraft/server";
import {
  AirProbingCapable,
  AirProbingState,
  BaseHookshotDefinition,
  BaseHookshotState,
  ReelCapable,
  RetractCapable,
  StepReelState,
} from "../../types";
import { PoleSnapConfig, PoleSnapState } from "../../system/pole-snap";

export const BAMBOO_HOOKSHOT_ID = "bamboo";

export interface BambooPhysicsConfig {
  flexibility: number;
  baseStiffnessFactor: number;
  compressionStiffness?: number;
  maxCompression?: number;
  bottomOutBaumgarteFactor: number;
  tangentTransferRatio: number;
  damping: number;
  maxAcceleration: number;
  upwardDecayThreshold: number;
  upwardMinScale: number;
  upwardDecayExponent: number;
  stretchOutwardRetention: number;
  stretchHorizontalRetention: number;
}

export interface BambooPhysicsParams extends BambooPhysicsConfig {
  naturalLength: number;
  surfaceNormal?: Vector3;
  forcedTransferRatio?: number;
  skipUpwardDecay?: boolean;
  dropBackwardRadial?: boolean;
}

/** 地上1回目の助走付き使用を棒高跳び（ヴォルト）として扱う設定 */
export interface BambooVaultConfig {
  /** ヴォルトが発動するアンカー方向水平速度の下限 (blocks/tick) */
  minEntrySpeed: number;
  /** 接線方向へのエネルギー配分が最大になる水平速度 (blocks/tick) */
  fullEntrySpeed: number;
  /** 速度が minEntrySpeed のときの接線配分率 (0〜1) */
  minTransferRatio: number;
  /** 速度が fullEntrySpeed 以上のときの接線配分率 (0〜1) */
  maxTransferRatio: number;
  /** 対象とするアンカー面法線Yの下限（床・地面のみを対象にする） */
  minAnchorNormalY: number;
  /** アンカーから見たプレイヤーの仰角がこの角度（度）を超えたら終了する */
  endElevationDeg: number;
  /** 安全のための最大継続Tick数 */
  maxTicks: number;
  /** 残りの動径方向反発から手前向きの水平成分を除去するか */
  dropBackwardRadial: boolean;
}

/** 地上1回目の棒高跳び（ヴォルト）状態 */
export interface BambooVaultState {
  active: boolean;
  transferRatio: number;
  ticks: number;
}

/** 圧縮から伸び切り（ピンと張った状態）への移行を検出するための状態 */
export interface BambooTautState {
  hasCompressed: boolean;
  isTaut: boolean;
}

/**
 * 着弾時の速度しなりボーナス（アンカーへ向かう速度に応じて、着弾時のポール長を伸ばす）の設定。
 * 伸ばした結果のポール長は maxDistance を超えない。
 */
export interface BambooAirChainBonusConfig {
  /** アンカーへ向かう水平速度 (blocks/tick) 1あたりのボーナス長 (blocks) */
  speedFlexBonusFactorXZ: number;
  /** アンカーへ向かう垂直速度 (blocks/tick) 1あたりのボーナス長 (blocks) */
  speedFlexBonusFactorY: number;
  /** ボーナス長の上限 (blocks) */
  maxSpeedFlexBonus: number;
  /**
   * 着地せずに2回目以降の着弾をしたときに、ボーナス長に掛ける倍率 (0〜1)。
   * 2回目以降は回数によらず一律でこの倍率になる（3回目以降にさらに減ることはない）。
   */
  repeatAirHookBonusMultiplier: number;
}

export interface BambooTautSoundConfig {
  soundId: string;
  pitch: number;
  volume: number;
}

export interface BambooHookshotState
  extends BaseHookshotState<typeof BAMBOO_HOOKSHOT_ID>,
    AirProbingState,
    StepReelState,
    PoleSnapState {
  /** ピン張り効果音の状態（着弾時に初期化する） */
  taut?: BambooTautState;
  /** 地上1回目の棒高跳び（ヴォルト）状態 */
  vault?: BambooVaultState;
}

export interface BambooHookshotDefinition
  extends BaseHookshotDefinition<
      typeof BAMBOO_HOOKSHOT_ID,
      BambooHookshotState
    >,
    ReelCapable,
    AirProbingCapable,
    RetractCapable {
  maxOverstretchDistance: number;
  detachSoundId: string;
  physics: BambooPhysicsConfig;
  airChainBonus: BambooAirChainBonusConfig;
  vault: BambooVaultConfig;
  tautSound: BambooTautSoundConfig;
  cooldownCategory: string;
  /** 高速着弾で折れる設定 */
  snap: PoleSnapConfig;
}
