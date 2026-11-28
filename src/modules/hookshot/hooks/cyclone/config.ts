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
  maxDistance: 50,
  wireStyle: ROD_WIRE_STYLE,
  shotSoundId: "mob.breeze.shoot",
  detachSoundId: "mob.breeze.slide",
  consumeDurabilityOnDetach: true,
  physics: {
    entryMaxRadius: 8,
    entryMinAxialDist: -0.5,
    tangentSpinDeadzone: 0.04,

    baseRadius: 4,
    minRadius: 0.6,
    shrinkRate: 0.12,
    relaxRate: 0.04,
    radiusSpring: 0.25,
    maxRadialSpeed: 0.6,
    radiusScaleExponent: 0.5,
    minRadiusScale: 0.6,
    maxRadiusScale: 1.6,

    windAngularMomentum: 0.35,
    jumpAngularRate: 0.22,
    angularDecay: 0.97,
    maxAngularMomentum: 12,
    minCalcRadius: 0.4,

    baseGrip: 0.8,
    entryGripGain: 0.35,
    maxGrip: 1.2,

    balanceMinRatio: 0.4,
    balanceMaxRatio: 0.9,
    balanceSpring: 0.08,
    riseBaseSpeed: 0.35,
    riseEnergySpeed: 0.6,
    maxSinkSpeed: 0.25,
    axialAccel: 0.06,
    gravityPerTick: 0.08,

    eyeRadius: 1.2,
    cannonAccel: 0.12,
    cannonSpeedMultiplier: 3.0,
    cannonSpeedCap: 4.0,

    columnHeight: 50,
    cannonFadeStartRatio: 0.7,

    slingRefSpeed: 1.75,
    slingMinSwirlRatio: 0.4,
    slingMaxTicks: 24,
    slingMinTicks: 6,
    slingMaxRetentionXZ: 0.985,
  },
  cycloneRender: {
    vortexParticleId: "various_hookshot_addon:cyclone_vortex",
    spiralTurns: 2.5,
    pointsPerTurn: 12,
    vortexTopFlare: 1.3,
    columnTopParticleId: "various_hookshot_addon:cyclone_column_top",
    columnTopRingPoints: 20,
    cannonCoreRadius: 0.3,
    cannonCorePoints: 16,
  },
  sounds: {
    hitSoundId: "mob.breeze.inhale",
    missSoundId: "mob.breeze.deflect",
    flingSoundId: "wind_charge.burst",
    blockBrokenSoundId: "wind_charge.burst",
    whirlSoundId: "mob.breeze.whirl",
    whirlSlowIntervalTicks: 10,
    whirlFastIntervalTicks: 3,
    whirlMinPitch: 0.7,
    whirlMaxPitch: 1.8,
    whirlMinVolume: 0.25,
    whirlMaxVolume: 1.0,
    cannonFireSoundId: "mob.breeze.shoot",
    cannonStallSoundId: "mob.breeze.slide",
    cannonExitSoundId: "breeze_wind_charge.burst",
    slingReleaseSoundId: "mob.breeze.jump",
  },
};
