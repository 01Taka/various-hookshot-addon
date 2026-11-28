import {
  AERO_VEST_INERTIA_CONFIGS,
  PHANTOM_AERO_VEST_ITEM_ID,
} from "../../../sub-items/aero-vest/config";
import { ROD_WIRE_STYLE } from "../../../render";
import { ORBIT_HOOKSHOT_ID, OrbitHookshotDefinition } from "./type";

export const ORBIT_LAUNCH_BONUS_KEY = "orbitHookshotLaunchBonus";
export const ORBIT_POST_DETACH_EFFECT_KEY = "orbitHookshotPostDetachEffect";

export const orbitHookshotConfig: Omit<
  OrbitHookshotDefinition,
  | "calculateImpulse"
  | "customShot"
  | "onToggleWhileActive"
  | "onDetach"
  | "isReelBlocked"
  | "customApplyLengthDelta"
  | "onTick"
  | "render"
  | "formatHudText"
> = {
  id: ORBIT_HOOKSHOT_ID,
  itemTypeId: "various_hookshot_addon:orbit_hookshot",
  maxDistance: 80,
  // プレイヤー〜アンカー間のワイヤーは描画せず、独自renderで円周軌道パーティクルのみ描画する
  wireStyle: ROD_WIRE_STYLE,
  shotSoundId: "mob.breeze.shoot",
  detachSoundId: "mob.breeze.slide",
  consumeDurabilityOnDetach: true,
  reelMode: "shorten",
  minRopeLength: 2.0,
  reel: {
    mode: "continuous",
    speed: {
      shorten: 0.35,
      extend: 0.45,
    },
    soundId: "mob.breeze.whirl",
    soundIntervalTicks: 6,
  },
  physics: {
    minRadius: 2.0,
    maxOrbitRadius: 100.0,
    entrySpeedDeadzone: 0.04,
    tangentDeadzone: 0.03,
    maxRadialCancel: 2.5,
    maxTransitionTicks: 6,
    maxTransitionAnglePerTick: Math.PI / 8,
    transitionMinAngleRad: 0.15,
    radialConversionEfficiency: 0.85,
    verticalDominanceRatio: 1.5,
    verticalAnchorThreshold: 0.85,
    maxEllipticity: 0.28,
    ellipticityScale: 0.4,
    verticalMoveRatio: 0.75,
    maxVerticalOffset: 9.0,
    verticalOrbitLatitudeThreshold: 0.35,
    launchBonusSpeed: 0.75,
    launchBonusMaxCentrifugal: 0.25,
    detachCentrifugalThreshold: 0.53,
    autoExpandTicks: 6,
    maxAutoExpandSpeedPerTick: 0.85,
    maxSagDistance: 4.0,
    manualDetachBoostSpeed: 0.45,
    postDetachGravityTicks: 20,
    postDetachDragTicks: 10,
    postDetachInitialRetentionXZ:
      AERO_VEST_INERTIA_CONFIGS[PHANTOM_AERO_VEST_ITEM_ID].retentionXZ ?? 0.988,
    momentumExponent: 0.9,
    lowCentrifugalThreshold: 0.02,
    restorationCentrifugalThreshold: 0.04,
    restorationGain: 0.18,
    maxRestorationAccel: 0.16,
    radialSpringGain: 0.25,
    maxOutwardVisualOffset: 1.5,
    collisionMinOrbitSpeed: 0.25,
    collisionSpeedDropRatio: 0.45,
    collisionBounceRestitution: 0.85,
    collisionCooldownTicks: 5,
    collisionLookaheadStableTicks: 5,
    collisionLookaheadMinDist: 1.0,
    collisionLookaheadSpeedScale: 1.35,
    collisionDownwardTangentThreshold: 0.15,
    collisionDownwardExtraDist: 1.4,
  },
  orbitRender: {
    ringParticleId: "various_hookshot_addon:orbit_ring",
    warnParticleId: "various_hookshot_addon:orbit_ring_warn",
    dangerParticleId: "various_hookshot_addon:orbit_ring_danger",
    windBeamParticleId: "various_hookshot_addon:orbit_wind_beam",
    windBeamIntervalTicks: 8,
    warnCentrifugalRatio: 0.72,
    dangerCentrifugalRatio: 0.9,
    minRingPoints: 8,
    maxRingPoints: 32,
    pointSpacing: 2.2,
    maxPointSpacing: 5.0,
    spacingRadiusFactor: 0.14,
    ringLaneHalfWidth: 1.125,
  },
  sounds: {
    hitSoundId: "mob.breeze.jump",
    missSoundId: "mob.breeze.deflect",
    snapSoundId: "wind_charge.burst",
    centrifugalDetachSoundId: "wind_charge.burst",
    sagDetachSoundId: "mob.breeze.land",
    collisionBounceSoundId: "mob.breeze.deflect",
  },
};
