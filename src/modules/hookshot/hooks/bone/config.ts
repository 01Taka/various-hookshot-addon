import { BONE_WIRE_STYLE } from "../../../render";
import { BONE_HOOKSHOT_ID, BoneHookshotDefinition } from "./type";

export const BONE_ITEM_ID = "various_hookshot_addon:bone_hookshot";

/** 最大射程 (m) */
export const BONE_MAX_DISTANCE = 80;

/** 着弾時の最小全長ガード (m) */
export const BONE_MIN_TOTAL_LEN = 1.0;

/** 3節の分割比率 (1 : 2 : 1) */
export const BONE_SEG1_RATIO = 0.25;
export const BONE_SEG2_RATIO = 0.5;
export const BONE_SEG3_RATIO = 0.25;

export const boneHookshotConfig: Omit<
  BoneHookshotDefinition,
  "calculateImpulse"
> = {
  id: BONE_HOOKSHOT_ID,
  itemTypeId: BONE_ITEM_ID,
  maxDistance: BONE_MAX_DISTANCE,
  baumgarteFactor: 0.2,
  wireStyle: BONE_WIRE_STYLE,
  shotSoundId: "block.bone_block.place",
  detachSoundId: "block.bone_block.break",
  consumeDurabilityOnDetach: true,
};

export const BONE_PHYSICS_CONFIG = {
  /** 急激な反発が立ち上がる全長比閾値 (55%) */
  repulsionThresholdRatio: 0.55,
  /** Jump時のZ字目標全長比 (92.5%) */
  zJumpTargetRatio: 0.925,
  /** 無入力時・閾値未満での急激な反発剛性 */
  reboundStiffness: 0.14,
  /** Z字Jump時の強い反発剛性 */
  zJumpStiffness: 0.18,
  /** 最大反発加速度 (blocks/tick) */
  maxRepulsionSpeed: 2.2,
  /** コの字Shift時の曲げる力（エネルギー蓄積速度） */
  uShiftChargeRate: 0.08,
  /** コの字の最大蓄積エネルギー */
  uMaxStoredEnergy: 1.8,
  /** コの字無入力時の自然解放（開き）速度 */
  uPassiveReleaseRate: 0.02,
  /** コの字Jump時の接線加速倍率 */
  uJumpTangentialBoost: 1.45,
  /** コの字Jump時の外向き開き推力 */
  uJumpOpenBoost: 0.55,
  /** 段階1〜3の壁沿い3D時の関節回転推力 */
  wallRodTorqueBoost: 0.28,
  /** 空中復帰時にZ字とみなすジグザグ内積閾値 */
  zigzagRestoreThreshold: -0.35,
  /** 段階間のヒステリシス余裕 (blocks) */
  wallPlaneTolerance: 0.15,
} as const;
