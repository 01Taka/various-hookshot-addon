import { MINECRAFT_GRAVITY } from "../../../../lib/addon-utils";
import { ANTI_GRAVITY_WIRE_STYLE } from "../../../render";
import {
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityHookshotDefinition,
} from "./type";

export const ANTI_GRAVITY_ITEM_ID =
  "various_hookshot_addon:anti_gravity_hookshot";

/** 反重力アンカー G をプレイヤーごとに保存するキー */
export const ANTI_GRAVITY_GENERATOR_KEY = "anti_gravity_generator";

export const antiGravityHookshotConfig: Omit<
  AntiGravityHookshotDefinition,
  "calculateImpulse"
> = {
  id: ANTI_GRAVITY_HOOKSHOT_ID,
  itemTypeId: ANTI_GRAVITY_ITEM_ID,
  // ワイヤーアンカー W の射程
  maxDistance: 40,
  minRopeLength: 1.5,
  baumgarteFactor: 0.18,
  raycastGraceTicks: 0,
  shotSoundId: "crossbow.shoot",
  hitSoundId: "place.chain",
  missSoundId: "dig.chain",
  gravityShiftSoundId: "mob.shulker.shoot",
  wireStyle: ANTI_GRAVITY_WIRE_STYLE,
  physics: {
    gravityMagnitude: MINECRAFT_GRAVITY,
    radialCorrectionGain: 0.7,
  },
  extend: {
    speed: 0.5,
    maxLength: 80,
    maxSlack: 1.0,
    soundId: "step.chain",
    soundIntervalTicks: 4,
  },
  generator: {
    maxDistance: 100,
    residualHoldTicks: 10,
    residualFadeTicks: 10,
    missSoundId: "dig.chain",
    markerParticleId: "various_hookshot_addon:wire_anti_gravity",
    markerIntervalTicks: 2,
  },
  indicator: {
    particleId: "various_hookshot_addon:wire_anti_gravity",
    intervalTicks: 2,
    dotCount: 3,
    dotSpacing: 0.3,
    startOffset: 0.5,
  },
};
