import { BONE_WIRE_STYLE } from "../../../../core/render";
import { PoleSnapConfig } from "../../system/pole-snap";
import { BONE_HOOKSHOT_ID, BoneHookshotDefinition } from "./type";

export const BONE_ITEM_ID = "various_hookshot_addon:bone_hookshot";

/** 最大射程 (m) */
export const BONE_MAX_DISTANCE = 60;

/** 基本の骨の本数 */
export const BONE_COUNT = 3;

export const boneHookshotConfig: Omit<BoneHookshotDefinition, "customShot"> = {
  id: BONE_HOOKSHOT_ID,
  elytraJumpLock: "fixed",
  itemTypeId: BONE_ITEM_ID,
  cooldownCategory: "bone_hookshot",
  // フックブレースで持ち替え中: 持ち替え中も固定・回転を操作できる。Shift 長押しで固定解除→再度長押しで解除
  brace: { input: { jump: true, sneak: true }, release: "stagedSneakHold" },
  shotType: "custom",
  placementType: "point",
  maxDistance: BONE_MAX_DISTANCE,
  baumgarteFactor: 0.2,
  wireStyle: BONE_WIRE_STYLE,
  levitation: { mode: "whenLaggy" },
  holdRaycast: true,
  shotSoundId: "place.bone_block",
  detachSoundId: "dig.bone_block",
  missSoundId: "dig.bone_block",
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
  /** この距離 (m) 以上で撃つと骨が 4 本になる */
  fourBoneMinDistance: 40,
  /** 設置中、次の骨を伸ばすまでの間隔 (ticks) */
  deployIntervalTicks: 5,
  /** 着弾時に即展開した骨の本数分の展開音を鳴らす間隔 (ticks) */
  instantDeploySoundIntervalTicks: 2,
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
  /** 完全固定時の位置保持ゲイン */
  holdGain: 0.5,
  /** 骨の先端位置からこの距離 (m) 以上離れたら強制解除する（回転中は無効） */
  maxTipDistance: 2.0,
  /** 固定状態中の 1 回の操作で先端を回転移動させる目標弧長 (m) */
  lockedRotateDistance: 7.5,
  /** 固定状態中の 1 回の回転の最大角度 (rad, 135°) */
  lockedRotateMaxAngleRad: (135 * Math.PI) / 180,
  /** 固定状態中の 1 回の回転にかける時間 (ticks) */
  lockedRotateDurationTicks: 10,
  /** 回転中の追従：今の先端との誤差を詰めるゲイン（先読みに足す） */
  rotateTrackGain: 0.8,
  /** 回転中の追従：速さの上限 (blocks/tick)。開始 tick は 2 ステップ分を詰めるため余裕を持たせる */
  rotateTrackMaxSpeed: 3.0,
  /** 回転開始後、衝突判定をしない tick 数（加速中の誤判定を避ける） */
  rotateBlockGraceTicks: 1,
  /** 期待した移動量に対する実際の進みの割合がこれ未満なら「進みが足りない」 */
  rotateBlockProgressRatio: 0.5,
  /** 進みが足りない tick がこの数続いたら回転を止める */
  rotateBlockTicks: 2,
  /** プレイヤーと先端の予測位置がこれ以上離れたら即座に回転を止める (m) */
  rotateBlockMaxGap: 1.5,
  /** Jump 入力後のクールタイム (ticks) */
  jumpCooldownTicks: 5,
  /** 全体振り子への Shift リセット後の Shift クールタイム (ticks) */
  shiftCooldownTicks: 20,
  /** 全体振り子への Shift リセット後の Jump クールタイム (ticks) */
  shiftToJumpCooldownTicks: 10,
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
  /** 高速着弾による破損（rod / bamboo と共通の pole-snap） */
  snap: {
    radialSpeedThreshold: 1.8,
    cooldownTicks: 24,
    brake: { ticks: 4, ratioPerTick: 0.25 },
    breakSoundId: "random.break",
    materialSoundId: "dig.bone_block",
    fragment: {
      particleId: "various_hookshot_addon:pole_fragment",
      color: { r: 0.94, g: 0.91, b: 0.8 },
      maxLength: 12,
      perBlock: 2,
    },
    stressWarning: {
      minRatio: 0.5,
      criticalColor: { r: 1.0, g: 0.06, b: 0.06, a: 1.0 },
      maxColorWeight: 0.65,
      fadeTicks: 8,
      soundId: "hit.bone_block",
      minPitch: 0.7,
      maxPitch: 1.3,
      volume: 1.5,
    },
  } satisfies PoleSnapConfig,
} as const;
