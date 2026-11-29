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
  itemTypeId: ANTI_GRAVITY_ITEM_ID,
  maxDistance: 8,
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
    tautMargin: 0.25,
    radialCorrectionGain: 0.7,
  },
  indicator: {
    particleId: "various_hookshot_addon:wire_anti_gravity",
    intervalTicks: 2,
    dotCount: 3,
    dotSpacing: 0.3,
    startOffset: 0.5,
  },
};
