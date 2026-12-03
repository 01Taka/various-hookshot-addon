import { MAGNET_GUIDE_WIRE_STYLE } from "../../../render";
import { MAGNET_HOOKSHOT_ID, MagnetHookshotDefinition } from "./type";

export const MAGNET_ITEM_ID = "various_hookshot_addon:magnet_hookshot";

export const MAGNET_STICK_RAY_EXTRA_DISTANCE = 0.25;
export const MAGNET_HEAD_STICK_RADIUS = 1.0;
export const MAGNET_STICK_DAMPING_SPEED_THRESHOLD = 0.25;
export const MAGNET_STICK_ALIGN_GAIN = 0.8;
export const MAGNET_STICK_ALIGN_MAX_SPEED = 0.7;
export const MAGNET_STICK_ALIGN_TIMEOUT_TICKS = 12;
export const MAGNET_STICK_LOCK_RADIUS = 0.2;
export const MAGNET_STICK_LOCK_PRESS_SPEED = 0.04;
/**
 * 吸着中にジャンプの入力を止めるときの、共通の入力ロックでの持ち主の名前。
 * 吸引のためにジャンプを押し続けるので、床に吸着すると着地のたびにジャンプして跳ねていた。
 */
export const MAGNET_JUMP_LOCK_OWNER = "magnet.stick";
/** center の吸着：目標との差がこれより大きく位置が変わらない軸を、面に当たっているとみなす (blocks) */
export const MAGNET_CENTER_CONTACT_ERROR = 0.3;
/** 点保持（center）での吸着：誤差の基準の点からこれ以上離れ、くっつく条件も外れたら吸着をやめる (blocks) */
export const MAGNET_HOLD_RELEASE_RADIUS = 1.5;
export const MAGNET_ARRIVAL_STOP_OFFSET = 0.8;
export const MAGNET_ARRIVAL_MIN_SPEED = 0.5;
export const MAGNET_CHARGE_PARTICLE_ID = "various_hookshot_addon:magnet_charge";
export const MAGNET_CHARGE_INTERVAL_TICKS = 4;
export const MAGNET_STICK_SOUND_ID = "random.click";

export const magnetHookshotConfig: Omit<
  MagnetHookshotDefinition,
  "calculateImpulse"
> = {
  id: MAGNET_HOOKSHOT_ID,
  anchorMode: "blockCenter",
  itemTypeId: MAGNET_ITEM_ID,
  maxDistance: 100,
  consumeDurabilityOnDetach: false,
  wireStyle: MAGNET_GUIDE_WIRE_STYLE,
  shotSoundId: "crossbow.shoot",
  hitSoundId: "block.lodestone.place",
  missSoundId: "note.bass",
  detachSoundId: "beacon.deactivate",
  activeSound: {
    soundId: "beacon.ambient",
    intervalTicks: 10,
  },
  physics: {
    fullEffectDistance: 50,
    zeroEffectDistance: 80,
    attractInitialSpeed: 1.6,
    attractAccel: 0.2,
    attractMaxSpeed: 3.0,
    attractGravityCancelStart: 0.35,
    attractGravityCancelRampTicks: 20,
    repelBurstSpeed: 2.2,
    repelSustainAccel: 0.2,
    repelRefDistance: 10.0,
    repelBurstCooldownTicks: 10,
    repelSustainDelayTicks: 5,
    repelSlowFallMinImpulseY: 0.4,
  },
};
