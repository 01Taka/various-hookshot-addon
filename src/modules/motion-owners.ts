import { motionOwner } from "../lib/addon-utils";

/**
 * MotionSystem に要求を出す・インパルスを加える機能の名前（owner）の一覧。
 * 移す計画：note/docs/hold-control/motion-migration-plan.md
 */
export const MOTION_OWNERS = {
  /** フックショットの毎 tick のインパルス（hookshot-system の calculateImpulse） */
  hookshot: motionOwner("hookshot"),
  antiGravity: motionOwner("hookshot/anti-gravity"),
  cyclone: motionOwner("hookshot/cyclone"),
  elastic: motionOwner("hookshot/elastic"),
  redstone: motionOwner("hookshot/redstone"),
  inertiaFlight: motionOwner("inertia-flight"),
  burstCharge: motionOwner("burst-charge"),
} as const;
