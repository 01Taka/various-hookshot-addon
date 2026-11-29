import {
  antiGravityHookshotDefinition,
  initAntiGravityFallProtection,
} from "./hooks/anti-gravity";
import {
  bambooHookshotDefinition,
  initBambooHookshotTracking,
} from "./hooks/bamboo";
import { boneHookshotDefinition } from "./hooks/bone";
import {
  cycloneHookshotDefinition,
  initCycloneHookshotTracking,
} from "./hooks/cyclone";
import { elasticHookshotDefinition } from "./hooks/elastic";
import { magnetHookshotDefinition } from "./hooks/magnet";
import {
  initOrbitHookshotTracking,
  orbitHookshotDefinition,
} from "./hooks/orbit";
import { redstoneHookshotDefinition } from "./hooks/redstone";
import { rigidHookshotDefinition } from "./hooks/rigid";
import { rodHookshotDefinition } from "./hooks/rod";
import { springHookshotDefinition } from "./hooks/spring";
import { ziplineHookshotDefinition } from "./hooks/zipline";
import { HookshotSystem } from "./hookshot-system";

export * from "./constants";
export * from "./types";
export * from "./hookshot-system";

export * from "./hooks/anti-gravity";
export * from "./hooks/bamboo";
export * from "./hooks/bone";
export * from "./hooks/cyclone";
export * from "./hooks/elastic";
export * from "./hooks/magnet";
export * from "./hooks/orbit";
export * from "./hooks/redstone";
export * from "./hooks/rigid";
export * from "./hooks/rod";
export * from "./hooks/spring";
export * from "./hooks/zipline";

export * from "./math/steering-math";
export * from "./math/physics-utils";

/**
 * フックショットシステムを標準定義とともに初期化します。
 */
export function initHookshotSystem(): void {
  initBambooHookshotTracking();
  initOrbitHookshotTracking();
  initCycloneHookshotTracking();
  initAntiGravityFallProtection();
  HookshotSystem.register(antiGravityHookshotDefinition);
  HookshotSystem.register(bambooHookshotDefinition);
  HookshotSystem.register(boneHookshotDefinition);
  HookshotSystem.register(cycloneHookshotDefinition);
  HookshotSystem.register(elasticHookshotDefinition);
  HookshotSystem.register(magnetHookshotDefinition);
  HookshotSystem.register(orbitHookshotDefinition);
  HookshotSystem.register(redstoneHookshotDefinition);
  HookshotSystem.register(rigidHookshotDefinition);
  HookshotSystem.register(rodHookshotDefinition);
  HookshotSystem.register(springHookshotDefinition);
  HookshotSystem.register(ziplineHookshotDefinition);
  HookshotSystem.init();
}
