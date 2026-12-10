import { ROD_WIRE_STYLE } from "../../../../core/render";
import { HookshotId } from "../../types";
import { ROD_HOOKSHOT_ID, RodHookshotDefinition } from "./type";

export const ROD_ITEM_ID = "various_hookshot_addon:rod_hookshot";

export function createRodHookshotConfig<TId extends HookshotId>(
  id: TId,
  itemTypeId: string,
): RodHookshotDefinition<TId> {
  return {
    // 基本設定
    id,
  elytraJumpLock: "fixed",
    itemTypeId,
  // フックブレースで持ち替え中: 持ち替え中は伸縮しない。Shift 長押しで解除
  brace: { input: { jump: false, sneak: false }, release: "sneakHold" },
  shotType: "stance",
  placementType: "point",
  maxDistance: 30,
  minRopeLength: 2.0,

  // クールダウン・効果音・見た目
  cooldownCategory: "rod_hookshot",
  cooldownBlockedSoundId: "random.break",
  shotSoundId: "step.wood",
  wireStyle: ROD_WIRE_STYLE,
  levitation: { mode: "whenLaggy" },

  // 伸縮・空中伸ばし・収納
  reelMode: "extend",
  reel: {
    mode: "step",
    stepLength: 2.0,
    initialIntervalTicks: 7,
    minIntervalTicks: 2,
    intervalDecayTicks: 1,
    soundId: "place.wood",
  },
  reelLengthDiffLimit: {
    outward: 4.0,
    inward: 4.0,
  },
  airProbing: {
    initialLength: 2.0,
    extend: {
      mode: "step",
      stepLength: 4.0,
      intervalTicks: 1,
      soundId: "place.wood",
    },
    minHitDistance: 1.5,
    hitSoundId: "place.wood",
  },
  retract: {
    mode: "step",
    stepLength: 2.0,
    intervalTicks: 1,
    soundId: "place.wood",
  },

  // 物理挙動
  physics: {
    insideStrength: 0.3,
    outsideStrength: 0.3,
    staticFriction: 0.015,
    kineticFriction: 0.004,
  },

  // 高速着弾による破損
  snap: {
    // 約8ブロックの自由落下の速さ（約1.0 blocks/tick）
    radialSpeedThreshold: 1.2,
    cooldownTicks: 24,
    // 4tickで25%ずつ、着弾時の近づく速さをすべて打ち消す
    brake: { ticks: 4, ratioPerTick: 0.25 },
    breakSoundId: "random.break",
    materialSoundId: "dig.wood",
    fragment: {
      particleId: "various_hookshot_addon:pole_fragment",
      color: { r: 0.58, g: 0.36, b: 0.16 },
      maxLength: 12,
      perBlock: 2,
    },
    stressWarning: {
      minRatio: 0.5,
      criticalColor: { r: 1.0, g: 0.06, b: 0.06, a: 1.0 },
      maxColorWeight: 0.65,
      fadeTicks: 8,
      soundId: "hit.wood",
      minPitch: 0.7,
      maxPitch: 1.3,
      volume: 1.5,
    },
  },
  };
}

export const rodHookshotConfig: RodHookshotDefinition =
  createRodHookshotConfig(ROD_HOOKSHOT_ID, ROD_ITEM_ID);
