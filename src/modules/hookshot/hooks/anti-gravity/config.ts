import { MINECRAFT_GRAVITY } from "../../../../lib/addon-utils";
import { ANTI_GRAVITY_WIRE_STYLE } from "../../../render";
import {
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityHookshotDefinition,
} from "./type";

export const ANTI_GRAVITY_ITEM_ID =
  "various_hookshot_addon:anti_gravity_hookshot";

export const antiGravityHookshotConfig: Omit<
  AntiGravityHookshotDefinition,
  "calculateImpulse"
> = {
  id: ANTI_GRAVITY_HOOKSHOT_ID,
  anchorMode: "blockCenter",
  cooldownCategory: "anti_gravity_hookshot",
  cooldownTicks: 10,
  itemTypeId: ANTI_GRAVITY_ITEM_ID,
  maxDistance: 150,
  wireStyle: ANTI_GRAVITY_WIRE_STYLE,
  shotSoundId: "crossbow.shoot",
  hitSoundId: "place.chain",
  field: {
    lagTicks: 10,
    durationTicks: 120,
    residualHoldTicks: 10,
    residualFadeTicks: 20,
    cylinderRadiusMin: 3,
    cylinderRadiusMax: 10,
    cylinderLength: 200,
    gravityMagnitude: MINECRAFT_GRAVITY,
    dragAlongGravity: 0.98,
    dragAcrossGravity: 0.91,
  },
  hover: {
    heightVertical: 1.5,
    heightHorizontal: 2,
    heightMax: 4,
    heightStep: 0.1,
    spring: 0.05,
    damping: 0.3,
    maxAccel: MINECRAFT_GRAVITY * 2,
    probeExtra: 3,
    lookAheadDistance: 0.5,
    probeInset: 0.05,
  },
  redirect: {
    ticks: 3,
    holdTicks: 10,
    fadeTicks: 20,
  },
  brake: {
    height: 6,
    speed: 0.6,
    ratio: 0.5,
  },
  effects: {
    particleId: "various_hookshot_addon:wire_anti_gravity",
    ringParticleId: "various_hookshot_addon:anti_gravity_ring",
    displayLength: 16,
    lineSpacing: 1,
    lineIntervalTicks: 2,
    ringSpacing: 4,
    ringPointCount: 20,
    ringIntervalTicks: 4,
    chargeSoundId: "note.pling",
    chargeSoundIntervalTicks: 2,
    chargePitchFrom: 0.6,
    chargePitchTo: 1.6,
    switchSoundId: "mob.shulker.shoot",
    redirectSoundId: "mob.shulker.bullet.hit",
    brakeSoundId: "mob.shulker.bullet.hit",
    brakeSoundPitch: 0.6,
    cancelSoundId: "mob.shulker.close",
    indicatorDotCount: 3,
    indicatorDotSpacing: 0.3,
    indicatorStartOffset: 0.5,
    indicatorIntervalTicks: 2,
  },
};
