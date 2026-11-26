import { Vector3 } from "@minecraft/server";
import { WireStyle } from "../../../render/types";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const REDSTONE_HOOKSHOT_ID = "redstone" as const;

export type RedstoneHookshotPhase = "flying" | "confirmed";
export type RedstoneConductionMode = "none" | "forward" | "reverse";

/**
 * レッドストーン跳弾フックのランタイム状態
 */
export interface RedstoneHookshotState
  extends BaseHookshotState<typeof REDSTONE_HOOKSHOT_ID> {
  /** 現在のフェーズ（弾の飛行中 / 導線確定済み） */
  phase: RedstoneHookshotPhase;
  /** 発射時のプレイヤー足元座標（半径3m制限の基準） */
  originFoot: Vector3;
  /** 発射時のプレイヤー目線高さ（TP時に通電点へ目線を合わせるオフセット） */
  eyeHeight: number;
  /** 折れ線の頂点列（[0]=発射起点、末尾=現在の先端） */
  waypoints: Vector3[];
  /** 弾の現在進行方向（単位ベクトル） */
  currentDirection: Vector3;
  /** これまでに反射した回数 (0〜maxBounces) */
  bouncesUsed: number;
  /** 現在のセグメント（直近の起点または反射点から先端まで）の長さ (blocks) */
  segmentLength: number;
  /** 現在の導線総長 (blocks) */
  totalLength: number;
  /** 通電モード（未通電 / 順方向 / 逆方向） */
  conductionMode: RedstoneConductionMode;
  /** 導線上の通電先端距離 (0〜totalLength) */
  conductionDistance: number;
  /** 直近の通電効果音再生Tick */
  lastConductionSoundTick?: number;
}

/**
 * レッドストーン跳弾フックの定義型
 */
export interface RedstoneHookshotDefinition
  extends BaseHookshotDefinition<
    typeof REDSTONE_HOOKSHOT_ID,
    RedstoneHookshotState
  > {
  /** 弾速 (blocks/tick) */
  bulletSpeed: number;
  /** 1セグメント（反射ごと）の最大射程 (blocks) */
  maxSegmentDistance: number;
  /** 最大反射回数 */
  maxBounces: number;
  /** 通電速度 (blocks/tick) */
  conductionSpeed: number;
  /** 発射地点からの許容半径 (blocks) */
  originRadiusLimit: number;
  /** 確定前キャンセル／圏外時のクールダウンペナルティ (ticks) */
  cancelPenaltyTicks: number;
  /** TP時に付与する接線方向の初速 (blocks/tick) */
  tpInitialSpeed: number;
  /** アイテムクールダウンカテゴリ名 */
  cooldownCategory: string;
  /** 飛行中のワイヤースタイル */
  flyingWireStyle: WireStyle;
  /** 通電中ハイライトのワイヤースタイル */
  chargedWireStyle: WireStyle;
  /** 壁反射時の効果音ID */
  bounceSoundId?: string;
  /** 導線確定時の効果音ID */
  confirmSoundId?: string;
  /** TP発動時の効果音ID */
  tpSoundId?: string;
  /** 硬直ペナルティ付与時の効果音ID */
  penaltySoundId?: string;
  /** 通電中の継続効果音設定 */
  conductionSound?: {
    soundId: string;
    intervalTicks: number;
  };
}
