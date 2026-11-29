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

    baseMin: 0.05,
    baseMax: 3.2,
    omegaScale: 0.015,
    omegaExponent: 0.5,

    critSpeed: 4.5,
    eyeMinRadius: 1.5,
    eyeRatio: 0.3,
    minRadius: 0.5,

    shrinkRatio: 0.03,
    relaxRatio: 0.01,
    radiusSpring: 0.25,
    maxRadialSpeed: 1.5,

    shiftSpeedRate: 0.15,
    shiftRelaxRatio: 0.05,

    maxOmega: 0.5,
    minCalcRadius: 0.4,

    launchPerMomentum: 0.042,
    launchSpeedCap: 4.5,
    cannonSpinHoldRatio: 0.5,
    spinBrakeDistance: 10,

    columnBaseHeight: 50,
    columnRadiusRatio: 1.0,
    balanceMinRatio: 0.4,
    balanceMaxRatio: 0.9,
    balanceSpring: 0.08,
    riseBaseSpeed: 0.35,
    riseEnergySpeed: 0.6,
    maxSinkSpeed: 0.25,
    axialAccel: 0.06,
    gravityPerTick: 0.08,

    wallContactRatio: 0.6,
    wallDrainRate: 0.15,
    wallDetachSpeed: 0.03,

    slingRefSpeed: 1.75,
    slingMinSwirlRatio: 0.4,
    slingMaxTicks: 24,
    slingMinTicks: 6,
    slingMaxRetentionXZ: 0.985,
  },
  cycloneRender: {
    vortexParticleId: "various_hookshot_addon:cyclone_vortex",
    vortexDangerParticleId: "various_hookshot_addon:cyclone_vortex_danger",
    vortexWeakParticleId: "various_hookshot_addon:cyclone_vortex_weak",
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
    whirlMinVolume: 0.25,
    whirlMaxVolume: 1.0,
    cannonFireSoundId: "breeze_wind_charge.burst",
    cannonStallSoundId: "mob.breeze.slide",
    cannonExitSoundId: "mob.breeze.idle_air",
    slingReleaseSoundId: "mob.breeze.jump",
  },
};
