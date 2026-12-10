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

/** 圧縮フェーズ（r < naturalLength）の基本物理設定 */
export interface BambooCompressionConfig {
  flexibility: number;
  baseStiffnessFactor: number;
  compressionStiffness?: number;
  maxCompression?: number;
  bottomOutBaumgarteFactor: number;
  tangentTransferRatio: number;
  damping: number;
  maxAcceleration: number;
}

/** 圧縮反発の上向き成分に対する減衰設定 */
export interface BambooUpwardDecayConfig {
  threshold: number;
  minScale: number;
  exponent: number;
}

/** 伸長フェーズ（r >= naturalLength）の減速ブレーキ設定 */
export interface BambooStretchBrakeConfig {
  outwardRetention: number;
  horizontalRetention: number;
}

export interface BambooPhysicsConfig {
  compression: BambooCompressionConfig;
  upwardDecay: BambooUpwardDecayConfig;
}

/** 初回使用時の圧縮フェーズ補正設定 */
export interface BambooFirstCompressionConfig {
  /** 圧縮・底打ち時の水平押し出し倍率 (0〜1) */
  horizontalPushScale: number;
  /** 上向き成分に対する減衰（upwardDecay）を無効化するか */
  disableUpwardDecay: boolean;
}

/** 伸長フェーズの方向変換（1段目）設定 */
export interface BambooStretchConversionConfig {
  /** 方向変換を行う超過伸長距離の上限 (blocks)。これ以降は brake の減衰範囲へ移行する */
  distance: number;
  /** 1Tickあたり外向き動径速度から削る固定量 (blocks/tick) */
  radialDecel: number;
  /** 外向き動径速度に比例して追加で削る割合 (例: 0.15 = 15%) */
  radialDecelRatio: number;
  /** 実際に削った動径速度のうち接線方向へ変換する割合 (例: 0.7 = 70%) */
  toTangentRatio: number;
}

/** 伸長フェーズの3段構成設定（変換範囲 → 減衰範囲 → 解除距離） */
export interface BambooAirUseStretchConfig {
  /** 変換範囲（1段目）の設定。未指定時は即座に brake の減衰範囲になる */
  conversion?: BambooStretchConversionConfig;
  /** 減衰範囲（2段目）のブレーキ設定 */
  brake: BambooStretchBrakeConfig;
  /** 自動解除までの最大超過伸長距離 (blocks) */
  detachOverstretchDistance: number;
}

export interface BambooPhysicsParams extends BambooPhysicsConfig {
  naturalLength: number;
  surfaceNormal?: Vector3;
  firstCompression?: BambooFirstCompressionConfig;
  stretch: BambooAirUseStretchConfig;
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
export interface BambooSpeedFlexBonusConfig {
  /** アンカーへ向かう水平速度 (blocks/tick) 1あたりのボーナス長 (blocks) */
  factorXZ: number;
  /** アンカーへ向かう垂直速度 (blocks/tick) 1あたりのボーナス長 (blocks) */
  factorY: number;
  /** ボーナス長の上限 (blocks) */
  maxBonus: number;
  /** ボーナス加算後の自然長を「刺した距離 × この倍率」までに制限する */
  maxDistanceRatio?: number;
}

/** 使用回数フェーズ（初回 / 連続空中）ごとの挙動設定 */
export interface BambooAirUseProfile {
  speedFlexBonus: BambooSpeedFlexBonusConfig;
  compression?: BambooFirstCompressionConfig;
  stretch: BambooAirUseStretchConfig;
}

/** 着地後の使用回数（初回か連続空中か）に応じた挙動の設定 */
export interface BambooAirUseConfig {
  /** 着地後1回目の使用（棒高跳び） */
  first: BambooAirUseProfile & { compression: BambooFirstCompressionConfig };
  /** 着地せずに2回目以降の使用 */
  repeat: BambooAirUseProfile;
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
  /** 初回使用（airUses === 0）か（棒高跳び用の水平押し出し抑制に使う） */
  isFirstVault?: boolean;
}

export interface BambooHookshotDefinition
  extends BaseHookshotDefinition<
    typeof BAMBOO_HOOKSHOT_ID,
      BambooHookshotState,
    "stance",
    "point"
  >,
    ReelCapable,
    AirProbingCapable,
    RetractCapable {
  detachSoundId: string;
  physics: BambooPhysicsConfig;
  airUse: BambooAirUseConfig;
  tautSound: BambooTautSoundConfig;
  cooldownCategory: string;
  /** 高速着弾で折れる設定 */
  snap: PoleSnapConfig;
}
