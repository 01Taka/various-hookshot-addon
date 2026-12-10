import { Vector3 } from "@minecraft/server";
import { WireStyle } from "../../../../core/render/types";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const REDSTONE_HOOKSHOT_ID = "redstone" as const;

export type RedstoneHookshotPhase = "flying" | "confirmed";
export type RedstoneConductionMode = "none" | "forward";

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
  /** 事前計算された折れ線の頂点列（[0]=発射起点、末尾=現在探索済み区間の先端） */
  waypoints: Vector3[];
  /** 現在の探索済み区間が反射点で終わっている場合の、次区間レイキャスト開始情報 */
  pendingBounce?: {
    origin: Vector3;
    direction: Vector3;
  };
  /** 飛行中の現在表示長 (0〜totalLength, blocks) */
  displayLength: number;
  /** 通電中にSEを鳴らすための各反射点の累積距離リスト (blocks) */
  bounceDistances: number[];
  /** 最終末端がブロックに着弾して終了したかどうか（空中80m途切れと区別するSE用） */
  didHitEndBlock?: boolean;
  /** 発射時の1本目レイキャストで反射が発生することが確定しているかどうか（縦5m制限の即時解除判定用） */
  hasBounce: boolean;
  /** これまで表示上到達した反射回数 (0〜maxBounces) */
  bouncesUsed: number;
  /** 導線の最終総長 (blocks) */
  totalLength: number;
  /** 通電モード（未通電 / 順方向 / 逆方向） */
  conductionMode: RedstoneConductionMode;
  /** 導線上の通電先端距離 (0〜totalLength) */
  conductionDistance: number;
  /** テザー区間（現在位置→発射地点）の通電距離 (blocks) */
  tetherConductionDistance: number;
  /** テザー区間が発射地点に到達し通電完了したかどうか */
  tetherCompleted: boolean;
  /** 直近の通電効果音再生Tick */
  lastConductionSoundTick?: number;
}

/**
 * レッドストーン跳弾フックの定義型
 */
export interface RedstoneHookshotDefinition
  extends BaseHookshotDefinition<
    typeof REDSTONE_HOOKSHOT_ID,
    RedstoneHookshotState,
    "custom",
    "custom"
  > {
  /** 弾速 (blocks/tick) */
  bulletSpeed: number;
  /** 1セグメント（反射ごと）の最大射程 (blocks) */
  maxSegmentDistance: number;
  /** 最大反射回数 */
  maxBounces: number;
  /** 低速通電速度（Shift単体, blocks/tick） */
  conductionSpeed: number;
  /** 高速通電速度（Shift + Jump, blocks/tick） */
  conductionBoostSpeed: number;
  /** 飛行中かつ未反射時の発射地点からの縦方向許容距離 (blocks) */
  originVerticalLimit: number;
  /** テザー最大距離 (blocks) */
  tetherMaxDistance: number;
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
  /** 末端ブロック着弾時の効果音ID */
  endHitSoundId?: string;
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
