import { MINECRAFT_GRAVITY } from "../../../../lib/addon-utils";
import { ANTI_GRAVITY_WIRE_STYLE } from "../../../render";
import {
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityHookshotDefinition,
} from "./type";

export const ANTI_GRAVITY_ITEM_ID =
  "various_hookshot_addon:anti_gravity_hookshot";

/** 反重力の状態をプレイヤーごとに保存するキー */
export const ANTI_GRAVITY_STATE_KEY = "anti_gravity_field";

export const antiGravityHookshotConfig: Omit<
  AntiGravityHookshotDefinition,
  "calculateImpulse"
> = {
  id: ANTI_GRAVITY_HOOKSHOT_ID,
  itemTypeId: ANTI_GRAVITY_ITEM_ID,
  // 重力の効く範囲が実質の射程になるため、射程自体は長くしても強さに影響しない
  maxDistance: 150,
  wireStyle: ANTI_GRAVITY_WIRE_STYLE,
  shotSoundId: "crossbow.shoot",
  hitSoundId: "place.chain",
  field: {
    lagTicks: 10,
    reverseConeDeg: 15,
    fullStrengthRadius: 12,
    fadeDistance: 24,
    gravityMagnitude: MINECRAFT_GRAVITY,
    drag: 0.98,
  },
  cooldown: {
    category: "anti_gravity_hookshot",
    ticks: 20,
  },
  effects: {
    particleId: "various_hookshot_addon:wire_anti_gravity",
    chargeSoundId: "note.pling",
    chargeSoundIntervalTicks: 2,
    chargePitchFrom: 0.6,
    chargePitchTo: 1.6,
    switchSoundId: "mob.shulker.shoot",
    switchBurstCount: 12,
    fieldRenderIntervalTicks: 2,
    indicatorDotCount: 3,
    indicatorDotSpacing: 0.3,
    indicatorStartOffset: 0.5,
  },
};
