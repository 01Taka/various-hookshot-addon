import { motionOwner } from "../lib/addon-utils";

/**
 * MotionSystem に要求を出す・インパルスを加える機能の名前（owner）の一覧。
 * 移す計画：note/docs/hold-control/motion-migration-plan.md
 */
export const MOTION_OWNERS = {
  /** フックショットの毎 tick のインパルス（hookshot-system の calculateImpulse） */
  hookshot: motionOwner("hookshot"),
  antiGravity: motionOwner("hookshot/anti-gravity"),
  magnet: motionOwner("hookshot/magnet"),
  rod: motionOwner("hookshot/rod"),
  bone: motionOwner("hookshot/bone"),
  rigid: motionOwner("hookshot/rigid"),
  zipline: motionOwner("hookshot/zipline"),
  bamboo: motionOwner("hookshot/bamboo"),
  spring: motionOwner("hookshot/spring"),
  elastic: motionOwner("hookshot/elastic"),
  cyclone: motionOwner("hookshot/cyclone"),
  redstone: motionOwner("hookshot/redstone"),
  inertiaFlight: motionOwner("inertia-flight"),
  burstCharge: motionOwner("burst-charge"),
} as const;
