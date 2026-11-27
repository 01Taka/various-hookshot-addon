import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const BONE_HOOKSHOT_ID = "bone" as const;

export type BoneMode = "z" | "u";
export type BonePhase = "deploying" | "active" | "retracting";
export type BoneRodStage = 0 | 1 | 2 | 3;

export interface BoneJoints {
  /** プレイヤー側手元（終端） */
  p: Vector3;
  /** 第2関節（2本目と3本目の間） */
  j2: Vector3;
  /** 第1関節（1本目と2本目の間） */
  j1: Vector3;
  /** アンカー側（始点） */
  a: Vector3;
}

export interface BoneHookshotState
  extends BaseHookshotState<typeof BONE_HOOKSHOT_ID> {
  phase: BonePhase;
  /** deploying / retracting 中の経過Tick (0〜8) */
  phaseTick: number;
  /** 発射時に80m以内の着弾予定点が確定したか */
  hasTarget: boolean;
  /** 空振り時や仮ターゲットなしの直線展開方向（単位ベクトル） */
  probingDirection: Vector3;
  /** 現在のモード ("z": Z字, "u": コの字) */
  mode: BoneMode;
  /** コの字モードにおける着弾平面スタック段階 (0〜3) */
  rodStage: BoneRodStage;
  /** 折れ曲がり平面の法線（単位ベクトル） */
  bendPlaneNormal: Vector3;
  /** コの字モードの膨らむ向き符号 (1 または -1) */
  uBendSign: 1 | -1;
  /** コの字モードで蓄えた曲がりエネルギー */
  storedEnergy: number;
  /** 前Tickで伸びきり状態（d >= 80m）だったか */
  wasTaut: boolean;
  /** 段階1〜3における1本目の着弾平面上単位ベクトル (A -> J1) */
  j1Direction?: Vector3;
  /** 段階2〜3における2本目の着弾平面上単位ベクトル (J1 -> J2) */
  j2Direction?: Vector3;
  /** 展開中に再生したステップ番号（重複SE防止用） */
  lastStageSoundStep?: number;
}

export type BoneHookshotDefinition = BaseHookshotDefinition<
  typeof BONE_HOOKSHOT_ID,
  BoneHookshotState
>;
