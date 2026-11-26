import {
  REDSTONE_CHARGED_WIRE_STYLE,
  REDSTONE_CONFIRMED_WIRE_STYLE,
  REDSTONE_FLYING_WIRE_STYLE,
} from "../../../render";
import { REDSTONE_HOOKSHOT_ID, RedstoneHookshotDefinition } from "./type";

export const REDSTONE_ITEM_ID = "various_hookshot_addon:redstone_hookshot";

/** 壁反射時の法線方向への微小押し出し距離 (blocks) */
export const REDSTONE_RAY_EPSILON = 0.025;

/** 境界接触時のトンネリング防止用バックオフセット距離 (blocks, EPSILONより小さくして反射壁への再突入を防ぐ) */
export const REDSTONE_RAY_BACK_OFFSET = 0.02;

/** 3回目地面着弾時の埋まり防止リフト高さ (blocks) */
export const REDSTONE_GROUND_STOP_LIFT_Y = 1.65;

/** 3回目地面着弾時の埋まり防止最大巻き戻し距離 (blocks) */
export const REDSTONE_GROUND_STOP_MAX_REWIND = 2.0;

export const redstoneHookshotConfig: Omit<
  RedstoneHookshotDefinition,
  "calculateImpulse"
> = {
  id: REDSTONE_HOOKSHOT_ID,
  itemTypeId: REDSTONE_ITEM_ID,
  maxDistance: 240,
  maxSegmentDistance: 80,
  bulletSpeed: 8.0,
  maxBounces: 2,
  conductionSpeed: 1.5,
  conductionBoostSpeed: 8.0,
  originRadiusLimit: 3.0,
  tetherMaxDistance: 30.0,
  cancelPenaltyTicks: 10,
  tpInitialSpeed: 0.75,
  consumeDurabilityOnDetach: false,
  cooldownCategory: "redstone_hookshot",
  wireStyle: REDSTONE_CONFIRMED_WIRE_STYLE,
  flyingWireStyle: REDSTONE_FLYING_WIRE_STYLE,
  chargedWireStyle: REDSTONE_CHARGED_WIRE_STYLE,
  shotSoundId: "crossbow.shoot",
  bounceSoundId: "hit.amethyst_block",
  endHitSoundId: "place.amethyst_block",
  confirmSoundId: "random.click",
  detachSoundId: "note.bass",
  tpSoundId: "mob.endermen.portal",
  penaltySoundId: "random.break",
  conductionSound: {
    soundId: "note.hat",
    intervalTicks: 2,
  },
};
