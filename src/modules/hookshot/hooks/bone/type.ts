import { Vector3 } from "@minecraft/server";
import {
  BaseHookshotDefinition,
  BaseHookshotState,
  RetractCapable,
} from "../../types";

export const BONE_HOOKSHOT_ID = "bone" as const;

/** 根元から空間に固定された骨の本数 (0〜3) */
export type BoneLockCount = 0 | 1 | 2 | 3;

/** 骨の関節識別子 */
export type BoneJointId = "j1" | "j2" | "anchor";

/** 完全固定 (k=3) 中に時間経過で進める回転アニメーション状態 */
export interface BoneActiveRotation {
  joint: BoneJointId;
  axis: Vector3;
  anglePerTick: number;
  remainingTicks: number;
}

export interface BoneHookshotState
  extends BaseHookshotState<typeof BONE_HOOKSHOT_ID> {
  /** 骨1本の長さ b = max(d, M) / 3 */
  boneLength: number;
  /** 展開済みの骨の本数 (1〜3) */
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
  /** 固定数 k */
  lockCount: BoneLockCount;
  /** 完全固定 (k=3) 中の関節回転段階 (0〜3) */
  rotateStage: number;
  /** 完全固定 (k=3) 中に実際に回転した骨 (0:A-J1, 1:J1-J2, 2:J2-tip) */
  rotatedBones: [boolean, boolean, boolean];
  /** 時間経過で進行中の関節回転（なければ null） */
  activeRotation: BoneActiveRotation | null;
  /** 次に Jump で関節固定できる Tick */
  nextJumpLockTick: number;
  /** 次に k=0 で Shift 即固定 (0→3) できる Tick */
  nextShiftInstantLockTick: number;
  /** 第1関節 J1（1本目の先） */
  j1: Vector3;
  /** 第2関節 J2（2本目の先） */
  j2: Vector3;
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
