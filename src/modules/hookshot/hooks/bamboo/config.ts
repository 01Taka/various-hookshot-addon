import { BAMBOO_WIRE_STYLE } from "../../../render";
import { BAMBOO_HOOKSHOT_ID, BambooHookshotDefinition } from "./type";

export const BAMBOO_ITEM_ID = "various_hookshot_addon:bamboo_hookshot";

export const bambooHookshotConfig: Omit<
  BambooHookshotDefinition,
  "calculateImpulse"
> = {
  id: BAMBOO_HOOKSHOT_ID,
  itemTypeId: BAMBOO_ITEM_ID,
  maxDistance: 40,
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
  maxOverstretchDistance: 2.5,
  detachOnAnchorBroken: true,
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
    flexibility: 1.0,
    baseStiffnessFactor: 0.14,
    maxCompression: 5.0,
    bottomOutBaumgarteFactor: 0.2,
    tangentTransferRatio: 0.7,
    damping: 0.02,
    maxAcceleration: 12,
    upwardDecayThreshold: 0.5,
    upwardMinScale: 0.25,
    upwardDecayExponent: 1.5,
    stretchOutwardRetention: 0.55,
    stretchHorizontalRetention: 0.88,
  },
  airUse: {
    first: {
      speedFlexBonus: {
        factorXZ: 16.0,
        factorY: 1.0,
        maxBonus: 12.0,
      },
      vault: {
        horizontalPushScale: 0.3,
        disableUpwardDecay: true,
        stretchConversionDistance: 2.5,
        stretchRadialDecel: 0.08,
        stretchRadialDecelRatio: 0.15,
        stretchRadialToTangentRatio: 0.85,
        maxOverstretchDistance: 5.0,
      },
    },
    repeat: {
      speedFlexBonus: {
        factorXZ: 8.0,
        factorY: 0.5,
        maxBonus: 6.0,
      },
    },
  },
  snap: {
    // 突入時の実効速度。真下（verticalWeight: 1.5）なら約2.07（約45m落下）以上でしなり切り時に折れる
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
