import { ROD_WIRE_STYLE } from "../../../render";
import { CYCLONE_HOOKSHOT_ID, CycloneHookshotDefinition } from "./type";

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
    minAngleGuardRad: 0.12,
    attenuationStartAngleRad: 0.55,
    cutoffAngleRad: 0.98,
    swirlMaxSpeedGain: 0.24,
    swirlAccelGain: 0.045,
    maxSwirlSpeedCap: 1.35,
    maxSwirlAccelCap: 0.16,
    axialMaxSpeedRatio: 0.62,
    axialAccelRatio: 0.14,
    maxAxialSpeedCap: 0.85,
    maxAxialAccelCap: 0.15,
    excessSpeedDecay: 0.12,
    defaultCentripetal: 0.085,
    minCentripetal: 0.01,
    maxCentripetal: 0.26,
    jumpCentripetalRate: 0.012,
    shiftCentripetalRate: 0.014,
    centripetalReturnRate: 0.008,
    minCentrifugalRadius: 0.8,
    tangentSpinDeadzone: 0.04,
  },
  cycloneRender: {
    vortexParticleId: "various_hookshot_addon:cyclone_vortex",
    spiralTurns: 2.5,
    pointsPerTurn: 12,
    vortexHeight: 14,
    minConeAngleRad: 0.22,
  },
  sounds: {
    hitSoundId: "mob.breeze.inhale",
    missSoundId: "mob.breeze.deflect",
    cutoffDetachSoundId: "mob.breeze.slide",
    blockBrokenSoundId: "wind_charge.burst",
    whirlSoundId: "mob.breeze.whirl",
    whirlSoundIntervalTicks: 10,
  },
};
