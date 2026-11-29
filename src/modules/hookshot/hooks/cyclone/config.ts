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

    autoTicks: 10,
    autoShrinkRatio: 0.9,
    autoLiftHeight: 3,

    critSpeed: 3.5,
    holdRatio: 0.25,
    holdEyeMargin: 1.5,
    eyeRatio: 0.1,
    eyeMinRadius: 1.5,
    eyeMaxRadius: 3.0,
    minRadius: 0.5,
    eyeEntryTolerance: 1.1,

    shrinkRatio: 0.02,
    relaxRatio: 0.01,
    jumpLiftRate: 0.25,
    radiusSpring: 0.25,
    maxRadialSpeed: 1.5,

    downCancelMax: 2.0,
    bottomBreachDepth: 2,

    maxOmega: 0.8,
    minCalcRadius: 0.4,

    launchMultiplier: 1.0,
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

    wallContactRatio: 0.6,
    wallDrainRate: 0.15,
    wallDetachSpeed: 0.3,

    slingRefSpeed: 2.5,
    slingMinSwirlRatio: 0.4,
    slingMaxTicks: 24,
    slingMinTicks: 6,
    slingMaxRetentionXZ: 0.985,
  },
  cycloneRender: {
    vortexParticleId: "various_hookshot_addon:cyclone_vortex",
    vortexDangerParticleId: "various_hookshot_addon:cyclone_vortex_danger",
    vortexWeakParticleId: "various_hookshot_addon:cyclone_vortex_weak",
    weakSpeedRatio: 0.4,
    spiralTurns: 2.5,
    maxPointsPerTurn: 48,
    minPointsPerTurn: 12,
    pointsPerBlock: 0.5,
    funnelFlowSpeed: 0.025,
    vortexTopFlare: 1.3,
    columnTopParticleId: "various_hookshot_addon:cyclone_column_top",
  },
  sounds: {
    hitSoundId: "mob.breeze.inhale",
    missSoundId: "mob.breeze.deflect",
    flingSoundId: "wind_charge.burst",
    wallDrainSoundId: "mob.breeze.land",
    bottomBreachSoundId: "mob.breeze.deflect",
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
