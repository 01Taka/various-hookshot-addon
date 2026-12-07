import {
  antiGravityHookshotDefinition,
  initAntiGravityHookshot,
} from "./hooks/anti-gravity";
import { bambooHookshotDefinition, initBambooHookshot } from "./hooks/bamboo";
import { boneHookshotDefinition, initBoneHookshot } from "./hooks/bone";
import {
  cycloneHookshotDefinition,
  initCycloneHookshotTracking,
} from "./hooks/cyclone";
import { elasticHookshotDefinition, initElasticHookshot } from "./hooks/elastic";
import { initMagnetHookshot, magnetHookshotDefinition } from "./hooks/magnet";
import { redstoneHookshotDefinition } from "./hooks/redstone";
import { initRigidHookshot, rigidHookshotDefinition } from "./hooks/rigid";
import { initRodHookshot, rodHookshotDefinition } from "./hooks/rod";
import { rodTutorialHookshotDefinition } from "./hooks/rod-tutorial";
import { initSpringHookshot, springHookshotDefinition } from "./hooks/spring";
import { initZiplineHookshot, ziplineHookshotDefinition } from "./hooks/zipline";
import { HookshotSystem } from "./hookshot-system";
import { initGlideBoost } from "./system/glide-boost";

export * from "./constants";
export * from "./types";
export * from "./hookshot-system";
export {
  countAirAttaches,
  getConsecutiveAttaches,
  hasAirEvent,
} from "./system/air-use";
export type { InputLockOwner } from "../../core/input-lock";
export {
  getInwardRadialSpeed,
  type PoleSnapConfig,
} from "./system/pole-snap";

export * from "./hooks/anti-gravity";
export * from "./hooks/bamboo";
export * from "./hooks/bone";
export * from "./hooks/cyclone";
export * from "./hooks/elastic";
export * from "./hooks/magnet";
export * from "./hooks/redstone";
export * from "./hooks/rigid";
export * from "./hooks/rod";
export * from "./hooks/rod-tutorial";
export * from "./hooks/spring";
export * from "./hooks/zipline";

export * from "./math/steering-math";
export * from "./math/physics-utils";

/**
 * フックショットシステムを標準定義とともに初期化します。
 */
export function initHookshotSystem(): void {
  HookshotSystem.init();
  initCycloneHookshotTracking();
  initAntiGravityHookshot();
  initMagnetHookshot();
  initRodHookshot();
  initBoneHookshot();
  initRigidHookshot();
  initZiplineHookshot();
  initBambooHookshot();
  initSpringHookshot();
  initElasticHookshot();
  initGlideBoost();
  HookshotSystem.register(antiGravityHookshotDefinition);
  HookshotSystem.register(bambooHookshotDefinition);
  HookshotSystem.register(boneHookshotDefinition);
  HookshotSystem.register(cycloneHookshotDefinition);
  HookshotSystem.register(elasticHookshotDefinition);
  HookshotSystem.register(magnetHookshotDefinition);
  HookshotSystem.register(redstoneHookshotDefinition);
  HookshotSystem.register(rigidHookshotDefinition);
  HookshotSystem.register(rodHookshotDefinition);
  HookshotSystem.register(rodTutorialHookshotDefinition);
  HookshotSystem.register(springHookshotDefinition);
  HookshotSystem.register(ziplineHookshotDefinition);
}
