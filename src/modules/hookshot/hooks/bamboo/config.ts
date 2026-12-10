import { BAMBOO_WIRE_STYLE } from "../../../../core/render";
import { BAMBOO_HOOKSHOT_ID, BambooHookshotDefinition } from "./type";

export const BAMBOO_ITEM_ID = "various_hookshot_addon:bamboo_hookshot";

export const bambooHookshotConfig: BambooHookshotDefinition = {
  id: BAMBOO_HOOKSHOT_ID,
  elytraJumpLock: "fixed",
  itemTypeId: BAMBOO_ITEM_ID,
  // フックブレースで持ち替え中: 持ち替え中は伸縮しない。Shift 長押しで解除
  brace: { input: { jump: false, sneak: false }, release: "sneakHold" },
  shotType: "stance",
  placementType: "point",
  maxDistance: 30,
  reel: {
    mode: "step",
    stepLength: 2.0,
    initialIntervalTicks: 7,
    minIntervalTicks: 2,
    intervalDecayTicks: 1,
    soundId: "block.bamboo.place",
  },
  reelMode: "extend",
  minRopeLength: 2.0,
  cooldownCategory: "bamboo_hookshot",
  cooldownBlockedSoundId: "random.break",
  shotSoundId: "block.bamboo.step",
  detachSoundId: "block.bamboo.break",
  airProbing: {
    initialLength: 2.0,
    extend: {
      mode: "step",
      stepLength: 4.0,
      intervalTicks: 1,
      soundId: "block.bamboo.place",
    },
    minHitDistance: 1.5,
    hitSoundId: "block.bamboo.place",
  },
  retract: {
    mode: "step",
    stepLength: 2.0,
    intervalTicks: 1,
    soundId: "block.bamboo.place",
  },
  wireStyle: BAMBOO_WIRE_STYLE,
  physics: {
    // 圧縮時（r < naturalLength）のしなり反発
    compression: {
      flexibility: 1.0,
      baseStiffnessFactor: 0.14,
      maxCompression: 5.0,
      bottomOutBaumgarteFactor: 0.2,
      tangentTransferRatio: 0.7,
      damping: 0.02,
      maxAcceleration: 12,
    },
    // 上向き反発の減衰
    upwardDecay: {
      threshold: 0.5,
      minScale: 0.25,
      exponent: 1.5,
    },
  },
  airUse: {
    // 着地後1回目の使用（棒高跳び）
    first: {
      speedFlexBonus: {
        factorXZ: 14.0,
        factorY: 1.0,
        maxBonus: 10.0,
        maxDistanceRatio: 1.5,
      },
      compression: {
        horizontalPushScale: 0.35,
        disableUpwardDecay: true,
      },
      stretch: {
        // 1段目: 0〜2.0 は conversion、2段目: 2.0〜4.0 は brake、3段目: 4.0〜 で解除
        conversion: {
          distance: 2.0,
          radialDecel: 0.1,
          radialDecelRatio: 0.15,
          toTangentRatio: 0.7,
        },
        brake: {
          outwardRetention: 0.55,
          horizontalRetention: 0.9,
        },
        detachOverstretchDistance: 4.0,
      },
    },
    // 空中での2回目以降の使用
    repeat: {
      speedFlexBonus: {
        factorXZ: 8.0,
        factorY: 0.5,
        maxBonus: 6.0,
        maxDistanceRatio: 1.5,
      },
      stretch: {
        // 変換範囲なし（0〜2.5 は brake、2.5〜 で解除）
        brake: {
          outwardRetention: 0.55,
          horizontalRetention: 0.88,
        },
        detachOverstretchDistance: 2.5,
      },
    },
  },
  snap: {
    // 突入時の実効速度。真下（verticalWeight: 1.4）なら約2.21 blocks/tick 以上でしなり切り時に折れる
    radialSpeedThreshold: 3.1,
    horizontalWeight: 0.5,
    verticalWeight: 1.4,
    cooldownTicks: 60,
    breakSoundId: "random.break",
    materialSoundId: "block.bamboo.break",
    fragment: {
      particleId: "various_hookshot_addon:pole_fragment",
      color: { r: 0.45, g: 0.82, b: 0.2 },
      maxLength: 12,
      perBlock: 2,
    },
    stressWarning: {
      minRatio: 0.5,
      criticalColor: { r: 1.0, g: 0.06, b: 0.06, a: 1.0 },
      maxColorWeight: 0.65,
      fadeTicks: 8,
      soundId: "block.bamboo.hit",
      minPitch: 0.65,
      maxPitch: 1.15,
      volume: 1.5,
    },
  },
  tautSound: {
    soundId: "block.bamboo.hit",
    pitch: 1.5,
    volume: 2.5,
  },
};
