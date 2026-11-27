import { BONE_WIRE_STYLE } from "../../../render";
import { BONE_HOOKSHOT_ID, BoneHookshotDefinition } from "./type";

export const BONE_ITEM_ID = "various_hookshot_addon:bone_hookshot";

/** 3節の固定長 (m) */
export const BONE_SEG1_LEN = 20;
export const BONE_SEG2_LEN = 40;
export const BONE_SEG3_LEN = 20;
export const BONE_TOTAL_LEN = BONE_SEG1_LEN + BONE_SEG2_LEN + BONE_SEG3_LEN;

/** 段階展開・回収のTick数 (0〜8 ticks = 9 ticks, 3 ticksごとに1本) */
export const BONE_PHASE_TICKS = 9;
export const BONE_TICKS_PER_SEGMENT = 3;

export const boneHookshotConfig: Omit<
  BoneHookshotDefinition,
  "calculateImpulse"
> = {
  id: BONE_HOOKSHOT_ID,
  itemTypeId: BONE_ITEM_ID,
  maxDistance: BONE_TOTAL_LEN,
  baumgarteFactor: 0.2,
  wireStyle: BONE_WIRE_STYLE,
  shotSoundId: "block.bone_block.place",
  detachSoundId: "block.bone_block.break",
  consumeDurabilityOnDetach: true,
};

export const BONE_PHYSICS_CONFIG = {
  /** 急激な反発が立ち上がる全長比閾値 (55% = 44m) */
  repulsionThresholdRatio: 0.55,
  /** Jump時のZ字目標全長比 (92.5% = 74m) */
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
