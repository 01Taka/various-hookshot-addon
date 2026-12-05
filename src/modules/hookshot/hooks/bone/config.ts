import { BONE_WIRE_STYLE } from "../../../render";
import { BONE_HOOKSHOT_ID, BoneHookshotDefinition } from "./type";

export const BONE_ITEM_ID = "various_hookshot_addon:bone_hookshot";

/** 最大射程 (m) */
export const BONE_MAX_DISTANCE = 80;

/** 骨の本数 */
export const BONE_COUNT = 3;

export const boneHookshotConfig: Omit<
  BoneHookshotDefinition,
  "calculateImpulse"
> = {
  id: BONE_HOOKSHOT_ID,
  itemTypeId: BONE_ITEM_ID,
  maxDistance: BONE_MAX_DISTANCE,
  baumgarteFactor: 0.2,
  wireStyle: BONE_WIRE_STYLE,
  detachOnAnchorBroken: true,
  shotSoundId: "place.bone_block",
  detachSoundId: "dig.bone_block",
  consumeDurabilityOnDetach: true,
  // 骨1本あたり 2tick の巻き取り × 3本 = 6tick の硬直
  retract: {
    mode: "step",
    stepLength: 1,
    stepCount: BONE_COUNT,
    intervalTicks: 2,
    soundId: "hit.bone_block",
  },
};

export const BONE_CONFIG = {
  /** 最小射程 M (m)。これ未満で撃つと骨1本 = M/3 で段階的に押し出す */
  minRange: 9,
  /** 設置中、次の骨を伸ばすまでの間隔 (ticks) */
  deployIntervalTicks: 5,
  /** 「未到達」とみなすロッド長と実距離の差 (m) */
  stuckGap: 0.5,
  /** 「前進なし」とみなす1tickあたりの実距離の増加量 (m) */
  stuckProgress: 0.05,
  /** 詰まりがこのtick数連続したら骨が折れる */
  stuckTicksToBreak: 3,
  /** 骨を伸ばした直後、押し出しが反映されるまで詰まり判定をしないtick数 */
  stuckGraceTicks: 1,
  /** 固定・解除後の支点〜先端の最小弦長 (m)。これ未満になる操作は無視する */
  minChord: 1.5,
  /** 完全固定 (k=3) 時の位置保持ゲイン */
  holdGain: 0.5,
  /** 完全固定 (k=3) 時に 1 回の操作で先端を回転移動させる関節ごとの目標弧長 (m) */
  lockedRotateDistances: {
    anchor: 4.5,
    j1: 7.5,
    j2: 7.5,
  },
  /** 完全固定 (k=3) 時の 1 回の回転の最大角度 (rad, 135°) */
  lockedRotateMaxAngleRad: (135 * Math.PI) / 180,
  /** 完全固定 (k=3) 時の 1 回の回転にかける時間 (ticks) */
  lockedRotateDurationTicks: 6,
  /** 関節固定 (k < 3) 1回あたりのクールタイム (ticks) */
  jumpLockCooldownTicks: 8,
  /** 回転終了で k=0 に戻ったあと、Shift 即固定 (0→3) に追加されるラグ (ticks) */
  shiftInstantLockExtraCooldownTicks: 6,
  /** 支点ハイライトのパーティクル */
  highlightParticleId: "minecraft:villager_happy",
  /** 骨折れ時のパーティクル */
  breakParticleId: "minecraft:critical_hit_emitter",
  /** 骨を伸ばしたときの効果音 */
  deploySoundId: "place.bone_block",
  /** 関節を固定したときの効果音 */
  lockSoundId: "hit.bone_block",
  /** 関節の固定を解除したときの効果音 */
  unlockSoundId: "step.bone_block",
  /** 骨折れ時の効果音 */
  breakSoundId: "random.break",
} as const;
