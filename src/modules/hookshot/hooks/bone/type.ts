import { Vector3 } from "@minecraft/server";
import { PoleSnapState } from "../../system/pole-snap";
import {
  BaseHookshotDefinition,
  BaseHookshotState,
  HoldRaycastCapable,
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
  /** これまでに適用した回転角 (rad) */
  appliedAngle: number;
  /** 適用済みのステップ数 */
  stepsDone: number;
  /** 次の tick の先端の予測位置（プレイヤーの追従目標。回転し終えたら先端と同じ） */
  nextTip: Vector3;
  /** 直近ステップ後に予測した、次の tick の先端の移動量（衝突判定の期待値） */
  expectedStep: Vector3;
  /** 直近ステップ時のプレイヤー位置 */
  lastPlayerPos: Vector3;
  /** 進みが足りない tick の連続数 */
  lowProgressTicks: number;
}

export interface BoneHookshotState
  extends BaseHookshotState<typeof BONE_HOOKSHOT_ID>,
    PoleSnapState {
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
  /** 固定状態で次に回転する関節インデックス (1: J1 〜 boneCount-1: 先端関節) */
  nextRotateJoint: number;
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
  /** 着弾時に即展開した骨の分で、残っている展開音の再生回数 */
  remainingDeploySounds?: number;
  /** 次の即展開音が何本目の骨に当たるか（音程に使う） */
  nextDeploySoundBone?: number;
  /** 次の展開音を鳴らす Tick */
  nextDeploySoundTick?: number;
}

export type BoneHookshotDefinition = BaseHookshotDefinition<
    typeof BONE_HOOKSHOT_ID,
  BoneHookshotState,
    "custom",
    "point"
  > &
  RetractCapable &
  HoldRaycastCapable & {
    baumgarteFactor: number;
  };
