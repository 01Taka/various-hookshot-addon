import { ROD_WIRE_STYLE } from "../../../render";
import { CYCLONE_HOOKSHOT_ID, CycloneHookshotDefinition } from "./type";

export const CYCLONE_POST_RELEASE_KEY = "cycloneHookshotPostRelease";
export const CYCLONE_LAUNCH_KEY = "cycloneHookshotLaunch";

export const cycloneHookshotConfig: Omit<
  CycloneHookshotDefinition,
  | "calculateImpulse"
  | "customShot"
  | "onTick"
  | "render"
  | "formatHudText"
> = {
  id: CYCLONE_HOOKSHOT_ID,
  itemTypeId: "various_hookshot_addon:cyclone_hookshot",
  maxDistance: 80,
  wireStyle: ROD_WIRE_STYLE,
  shotSoundId: "mob.breeze.shoot",
  detachSoundId: "mob.breeze.slide",
  consumeDurabilityOnDetach: true,
  physics: {
    captureMaxRadius: 80,
    tangentSpinDeadzone: 0.04,

    initialSpeedMin: 1.05,
    entrySpeedGain: 0.7,
    initialSpeedMax: 2.45,

    startupBrakeRatio: 0.25,
    startupBrakeFixed: 0.25,
    startupBrakeMaxTicks: 10,
    startupStopSpeed: 0.05,
    startupSettleTicks: 3,
    startupSpinUpTicks: 10,
    autoShrinkRatio: 0.9,
    autoShrinkMaxPerTick: 0.3,
    autoLiftHeight: 3,

    critSpeed: 3.5,
    eyeRatio: 0.1,
    eyeMinRadius: 1.5,
    eyeMaxRadius: 3.0,
    minRadius: 0.5,
    eyeEntryTolerance: 1.5,

    shrinkRatio: 0.02,
    relaxRatio: 0.01,
    jumpLiftRate: 0.25,
    radiusSpring: 0.25,
    radiusIntegralGain: 0.02,
    radiusIntegralLeak: 0.98,
    radiusIntegralMaxSpeed: 0.8,
    maxRadialSpeed: 1.5,

    bottomBreachDepth: 2,

    maxOmega: 0.6,
    minCalcRadius: 0.4,

    launchMultiplier: 1.0,
    launchExponent: 1.5,
    launchSpeedCap: 5.0,
    sizeRefRadius: 15,
    sizeCapRadius: 30,
    sizeExponent: 0.2,
    sizeMinFactor: 0.75,
    cannonHoldTicks: 25,
    cannonSpinFadeTicks: 5,
    antiGravityStart: 1.0,
    antiGravityHoldTicks: 0,
    antiGravityDecayTicks: 5,
    antiDragXZStart: 1.0,
    antiDragXZHoldTicks: 10,
    antiDragXZDecayTicks: 25,
    antiDragYStart: 1.0,
    antiDragYHoldTicks: 0,
    antiDragYDecayTicks: 5,
    cannonCollisionRatio: 0.5,
    vanillaDragXZ: 0.91,
    vanillaDragY: 0.98,

    columnMinHeight: 10,
    columnRadiusRatio: 1.25,
    heightSpring: 0.2,
    maxRiseSpeed: 0.6,
    maxSinkSpeed: 0.25,
    axialAccel: 0.15,
    gravityPerTick: 0.08,
    swirlImpulseGain: 0.1,

    wallContactRatio: 0.6,
    wallDrainRate: 0.15,
    wallDetachSpeed: 0.3,

    slingRefSpeed: 2.5,
    slingMinSwirlRatio: 0.4,
    slingMaxTicks: 24,
    slingMinTicks: 6,
    slingMaxRetentionXZ: 0.985,
  },
  airRing: {
    fallCatchSpeed: 1.0,
    delayTicks: 4,
    // 40 b/s: 30 ブロック上昇するのに 0.75 秒
    riseSpeed: 2.0,
    maxHeight: 30,
    radius: 3.0,
    // 1 を超えると少し跳ね上がり、その頂点から落ち直す分だけ落下ダメージが増える
    reactionImpulseRatio: 1.6,
    slowFallingTicks: 1,
    cooldownTicks: 60,
    cooldownCategory: "cyclone_hookshot",
    ringPoints: 20,
    innerRingCount: 2,
    particleId: "various_hookshot_addon:cyclone_vortex",
    color: { r: 0.85, g: 0.97, b: 1.0, a: 0.9 },
    catchFailSoundId: "mob.breeze.deflect",
    launchSoundId: "mob.breeze.shoot",
    rescueSoundId: "wind_charge.burst",
  },
  cycloneRender: {
    vortexParticleId: "various_hookshot_addon:cyclone_vortex",
    // 閾値までの近さ（HUD の閾値%）: 余裕（灰）→ 通常（水色）→ 注意（黄）→ 吹き飛ぶ直前（赤）
    vortexColorStops: [
      { ratio: 0.0, r: 0.7, g: 0.8, b: 0.85, a: 0.45 },
      { ratio: 0.4, r: 0.22, g: 0.85, b: 1.0, a: 0.9 },
      { ratio: 0.8, r: 1.0, g: 0.85, b: 0.25, a: 0.9 },
      { ratio: 1.0, r: 1.0, g: 0.35, b: 0.2, a: 0.95 },
    ],
    weakSpeedRatio: 0.4,
    spiralTurns: 2.5,
    maxPointsPerTurn: 24,
    minPointsPerTurn: 6,
    pointsPerBlock: 0.25,
    funnelFlowSpeed: 0.025,
    vortexTopFlare: 1.3,
    columnTopParticleId: "various_hookshot_addon:cyclone_column_top",
  },
  debug: {
    physicsReadout: false,
    readoutIntervalTicks: 20,
    cannonTimingReadout: false,
    cannonTimingTriggerRatio: 3.0,
    airRingReadout: true,
  },
  sounds: {
    hitSoundId: "mob.breeze.inhale",
    missSoundId: "mob.breeze.deflect",
    flingSoundId: "wind_charge.burst",
    wallDrainSoundId: "mob.breeze.land",
    bottomBreachSoundId: "mob.breeze.deflect",
    startupFailSoundId: "mob.breeze.deflect",
    blockBrokenSoundId: "wind_charge.burst",
    whirlSoundId: "mob.breeze.whirl",
    whirlSlowIntervalTicks: 10,
    whirlFastIntervalTicks: 3,
    whirlMinPitch: 0.7,
    whirlMaxPitch: 1.8,
    whirlMinVolume: 0.35,
    whirlMaxVolume: 1.0,
    cannonFireSoundId: "breeze_wind_charge.burst",
    slingReleaseSoundId: "mob.breeze.jump",
  },
};
