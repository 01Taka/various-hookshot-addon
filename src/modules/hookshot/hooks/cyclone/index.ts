import { cycloneHookshotConfig } from "./config";
import {
  customCycloneShot,
  formatCycloneHudText,
  isWithinCycloneCaptureRadius,
  onCycloneTick,
  registerCycloneMotion,
  renderCycloneVortex,
} from "./runtime";
import {
  initCycloneHookshotTracking as initTracking,
  onCycloneBeforeDetach,
} from "./post-release";
import { CycloneHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

export function initCycloneHookshotTracking(): void {
  initTracking();
  registerCycloneMotion();
}

/**
 * 魂の焚き火（minecraft:soul_campfire）と風（minecraft:wind_charge）を使用した
 * 上昇気流・台風型（6方向軸）フックショットの定義
 */
export const cycloneHookshotDefinition: CycloneHookshotDefinition = {
  ...cycloneHookshotConfig,
  validateTarget: (player, _hit, anchor) =>
    isWithinCycloneCaptureRadius(player, anchor),
  customShot: (player, ctx) => customCycloneShot(player, ctx),
  onTick: (player, state, info, ctx) => onCycloneTick(player, state, info, ctx),
  onBeforeDetach: (player, state, options, ctx) => {
    onCycloneBeforeDetach(player, state, options, ctx);
  },
  calculateImpulse: () => ({ x: 0, y: 0, z: 0 }),
  render: (player, state) => renderCycloneVortex(player, state),
  formatHudText: (player, state, distance) =>
    formatCycloneHudText(player, state, distance),
};
