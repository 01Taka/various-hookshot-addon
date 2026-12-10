import {
  REDSTONE_CHARGED_WIRE_STYLE,
  REDSTONE_CONFIRMED_WIRE_STYLE,
  REDSTONE_FLYING_WIRE_STYLE,
} from "../../../../core/render";
import { REDSTONE_HOOKSHOT_ID, RedstoneHookshotDefinition } from "./type";

export const REDSTONE_ITEM_ID = "various_hookshot_addon:redstone_hookshot";

/** 壁反射時の法線方向への微小押し出し距離 (blocks) */
export const REDSTONE_RAY_EPSILON = 0.025;

export const redstoneHookshotConfig: Omit<RedstoneHookshotDefinition, "customShot"> = {
  id: REDSTONE_HOOKSHOT_ID,
  elytraJumpLock: "fixed",
  itemTypeId: REDSTONE_ITEM_ID,
  // フックブレースで持ち替え中: 持ち替え中も通電・加速を操作できる。Shift では解除しない
  brace: { input: { jump: true, sneak: true }, release: "none" },
  shotType: "custom",
  placementType: "custom",
  maxDistance: 180,
  maxSegmentDistance: 60,
  bulletSpeed: 8.0,
  maxBounces: 2,
  conductionSpeed: 1.5,
  conductionBoostSpeed: 8.0,
  originVerticalLimit: 5.0,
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
  cooldownBlockedSoundId: "random.break",
  conductionSound: {
    soundId: "note.hat",
    intervalTicks: 2,
  },
};
