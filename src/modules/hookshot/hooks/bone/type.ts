import { Vector3 } from "@minecraft/server";
import {
  BaseHookshotDefinition,
  BaseHookshotState,
  RetractCapable,
} from "../../types";

export const BONE_HOOKSHOT_ID = "bone" as const;

/** 回転中に残す残像の 1 点 */
export interface BoneAfterimage {
  pos: Vector3;
  ttl: number;
}

/** 固定状態中に時間経過で進める回転アニメーション状態 */
export interface BoneActiveRotation {
  /** 回転する関節インデックス (0: anchor, 1: J1, 2: J2, ...) */
  jointIndex: number;
  axis: Vector3;
  anglePerTick: number;
  remainingTicks: number;
}

export interface BoneHookshotState
  extends BaseHookshotState<typeof BONE_HOOKSHOT_ID> {
  /** 骨の総本数 (3 または 4) */
  boneCount: number;
  /** 骨1本の長さ b = max(d, M) / boneCount */
  boneLength: number;
  /** 展開済みの骨の本数 (1〜boneCount) */
  deployedBones: number;
  /**
   * 設置中（全展開して実距離が追いつくまで）かどうか。
   * 設置中も通常どおり解除でき、解除した時点で展開をやめて展開済みの骨だけを回収する
   */
  isDeploying: boolean;
  /** 直近で骨を伸ばしたTick */
  lastDeployTick: number;
  /** 前Tickのアンカー〜プレイヤー実距離 */
  lastDistance: number;
  /** 詰まり（未到達かつ前進なし）の連続Tick数 */
  stuckTicks: number;
  /** 固定数 k（0〜boneCount、boneCount で全固定） */
  lockCount: number;
  /** 固定状態中の関節回転段階 */
  rotateStage: number;
  /** 固定状態中に実際に回転した骨 (index: 0..boneCount-1) */
  rotatedBones: boolean[];
  /** 時間経過で進行中の関節回転（なければ null） */
  activeRotation: BoneActiveRotation | null;
  /** 回転中の残像ポイント */
  afterimages: BoneAfterimage[];
  /** 次に Jump を受け付ける Tick */
  nextJumpTick: number;
  /** 次に Shift を受け付ける Tick */
  nextShiftTick: number;
  /** 中間関節 [J1, J2 (, J3)] */
  joints: Vector3[];
  /** 骨の先端（プレイヤー側の端） */
  tip: Vector3;
  /** 支点 J_k 〜 先端の弦長（剛体ロッド長） */
  chord: number;
}

export type BoneHookshotDefinition = BaseHookshotDefinition<
  typeof BONE_HOOKSHOT_ID,
  BoneHookshotState
> &
  RetractCapable;
