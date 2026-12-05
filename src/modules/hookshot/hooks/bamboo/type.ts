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

/** 棒高跳び挙動（水平押し出し抑制・伸長側方向変換）の設定 */
export interface BambooVaultConfig {
  /** 圧縮・底打ち時の水平押し出し倍率 (0〜1) */
  horizontalPushScale: number;
  /** 上向き成分に対する減衰（upwardDecay）を無効化するか */
  disableUpwardDecay: boolean;
  /** 伸長側（r >= naturalLength）で方向変換を行う距離の上限 (blocks)。これ以降は通常の減衰範囲へ移行する */
  stretchConversionDistance?: number;
  /** 伸長側（r >= naturalLength）で1Tickあたり外向き動径速度から削る固定量 (blocks/tick) */
  stretchRadialDecel?: number;
  /** 伸長側で外向き動径速度に比例して追加で削る割合 (例: 0.15 = 15%) */
  stretchRadialDecelRatio?: number;
  /** 伸長側で実際に削った動径速度のうち接線方向へ変換する割合 (例: 0.85 = 85%) */
  stretchRadialToTangentRatio?: number;
  /** 棒高跳び時の自動解除までの最大超過伸長距離 (blocks)。未指定時は共通の maxOverstretchDistance を使う */
  maxOverstretchDistance?: number;
}

export interface BambooPhysicsParams extends BambooPhysicsConfig {
  naturalLength: number;
  surfaceNormal?: Vector3;
  firstVault?: BambooVaultConfig;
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
}

/** 使用回数フェーズ（初回 / 連続空中）ごとの挙動設定 */
export interface BambooAirUseProfile {
  speedFlexBonus: BambooSpeedFlexBonusConfig;
  vault?: BambooVaultConfig;
}

/** 着地後の使用回数（初回か連続空中か）に応じた挙動の設定 */
export interface BambooAirUseConfig {
  /** 着地後1回目の使用 */
  first: BambooAirUseProfile & { vault: BambooVaultConfig };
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
      BambooHookshotState
    >,
    ReelCapable,
    AirProbingCapable,
    RetractCapable {
  maxOverstretchDistance: number;
  detachSoundId: string;
  physics: BambooPhysicsConfig;
  airUse: BambooAirUseConfig;
  tautSound: BambooTautSoundConfig;
  cooldownCategory: string;
  /** 高速着弾で折れる設定 */
  snap: PoleSnapConfig;
}
