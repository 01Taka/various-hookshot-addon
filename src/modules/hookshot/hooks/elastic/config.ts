import { ELASTIC_WIRE_STYLE, WireColor } from "../../../../core/render";
import { ELASTIC_HOOKSHOT_ID, ElasticHookshotDefinition } from "./type";

export const ELASTIC_ITEM_ID = "various_hookshot_addon:elastic_hookshot";

/** chargeMilestoneSound の各段階に同期したゴム色（通常 -> 第1音..第6音） */
export const ELASTIC_CHARGE_COLORS: ReadonlyArray<WireColor> = [
  { r: 1.0, g: 0.68, b: 0.15, a: 1.0 }, // 0〜15m: 通常（黄褐色）
  { r: 1.0, g: 0.58, b: 0.13, a: 1.0 }, // 15〜30m: 第1音
  { r: 1.0, g: 0.47, b: 0.11, a: 1.0 }, // 30〜45m: 第2音
  { r: 1.0, g: 0.36, b: 0.09, a: 1.0 }, // 45〜60m: 第3音
  { r: 1.0, g: 0.25, b: 0.08, a: 1.0 }, // 60〜75m: 第4音
  { r: 1.0, g: 0.15, b: 0.07, a: 1.0 }, // 75〜90m: 第5音
  { r: 1.0, g: 0.06, b: 0.06, a: 1.0 }, // 90m〜: 第6音（断線警告・赤）
];

export const elasticHookshotConfig: ElasticHookshotDefinition = {
  id: ELASTIC_HOOKSHOT_ID,
  elytraJumpLock: "allowDeploy",
  itemTypeId: ELASTIC_ITEM_ID,
  cooldownCategory: "elastic_hookshot",
  // フックブレースで持ち替え中: 持ち替え中も Jump で巻き取れる。Shift で即解除
  brace: { input: { jump: true, sneak: false }, release: "sneakTap" },
  shotType: "instant",
  placementType: "point",
  maxDistance: 180,
  reel: {
    mode: "continuous",
    speed: 1.8,
    initialDelta: 0.0,
    soundId: "step.cloth",
    soundIntervalTicks: 4,
  },
  slackReelSpeed: 4.5,
  reelMode: "shorten",
  minRopeLength: 1.5,
  baumgarteFactor: 0.15,
  maxOverstretchDistance: 105.0,
  overstretchSoundId: "various_hookshot_addon.elastic_break",
  distanceReelSpeed: {
    minDistance: 20.0,
    maxDistance: 120.0,
    maxSpeed: 4.0,
  },
  chargeSpeedBoost: {
    airChainMinSpeed: 4.5,
    airChainMaxSpeed: 5.2,
  },
  holdRaycast: true,
  shotSoundId: "armor.equip_leather",
  hitSoundId: "leashknot.place",
  missSoundId: "leashknot.break",
  physics: {
    minConstraintLength: 250,
    constraintLengthMultiplier: 1.5,
    hangElasticity: 0.65,
    minHangDenominator: 18.0,
    maxHangDenominator: 120.0,
    chargeStiffness: 0.003,
    damping: 0.001,
    chargeDamping: 0.085,
    maxAcceleration: 1.35,
    inputChargeControl: {
      enabled: true,
      forwardGainNormal: 0.5,
      forwardGainBoosted: 1.2,
      backwardMinMultiplierNormal: 0.65,
      backwardMinMultiplierBoosted: 0.3,
    },
  },
  release: {
    soundId: "random.bow",
    minStretch: 5.0,
    referenceStretch: 90.0,
    minLaunchSpeed: 1.45,
    maxLaunchSpeed: 4.0,
    launchSpeedExponent: 1.6,
    boostedStretchMultiplier: 1.3,
    upwardBias: 0.22,
    maxLateralAngleDeg: 6,
    minFlightTicks: 4,
    stallApproachSpeed: 0.4,
    maxStallTicks: 5,
    maxReleaseTicks: 60,
  },
  chargeMilestoneSound: {
    soundId: "note.guitar",
    step: 15,
    maxStretch: 90,
    hysteresis: 5,
    pitches: [0.65, 0.85, 1.1, 1.35, 1.65, 1.95],
  },
  wireStyle: ELASTIC_WIRE_STYLE,
};
