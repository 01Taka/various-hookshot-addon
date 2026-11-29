import { ROD_WIRE_STYLE } from "../../../render";
import { CYCLONE_HOOKSHOT_ID, CycloneHookshotDefinition } from "./type";

export const CYCLONE_POST_RELEASE_KEY = "cycloneHookshotPostRelease";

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

    initialSpeedMin: 1.5,
    entrySpeedGain: 1.0,
    initialSpeedMax: 3.5,

    autoTicks: 10,
    autoShrinkRatio: 0.9,
    autoLiftHeight: 3,

    critSpeed: 4.5,
    eyeMinRadius: 1.5,
    eyeRatio: 0.3,
    minRadius: 0.5,
    eyeEntryTolerance: 1.1,

    shrinkRatio: 0.03,
    relaxRatio: 0.01,
    jumpLiftRate: 0.25,
    radiusSpring: 0.25,
    maxRadialSpeed: 1.5,

    brakeRate: 0.04,
    brakeMin: 0.3,
    brakeRecoverRate: 0.03,

    maxOmega: 0.8,
    minCalcRadius: 0.4,

    launchMultiplier: 1.0,
    launchSpeedCap: 5.0,
    sizeRefRadius: 20,
    sizeMinFactor: 0.6,
    sizeMaxFactor: 1.5,
    cannonSpinHoldRatio: 0.5,
    spinBrakeDistance: 10,

    columnBaseHeight: 50,
    columnRadiusRatio: 1.0,
    heightSpring: 0.2,
    maxRiseSpeed: 0.6,
    maxSinkSpeed: 0.25,
    axialAccel: 0.15,
    gravityPerTick: 0.08,

    wallContactRatio: 0.6,
    wallDrainRate: 0.15,
    wallDetachSpeed: 0.3,

    slingRefSpeed: 3.0,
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
    blockBrokenSoundId: "wind_charge.burst",
    whirlSoundId: "mob.breeze.whirl",
    whirlSlowIntervalTicks: 10,
    whirlFastIntervalTicks: 3,
    whirlMinPitch: 0.7,
    whirlMaxPitch: 1.8,
    whirlMinVolume: 0.35,
    whirlMaxVolume: 1.0,
    cannonFireSoundId: "breeze_wind_charge.burst",
    cannonStallSoundId: "mob.breeze.slide",
    cannonExitSoundId: "mob.breeze.idle_air",
    slingReleaseSoundId: "mob.breeze.jump",
  },
};
