import { cycloneHookshotConfig } from "./config";
import {
  formatCycloneHudText,
  onCycloneBallisticLand,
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
  // 発射はコアが山なりに撃つ（shotType: "ballistic"）。着弾したら onCycloneBallisticLand で置く
  onBallisticLand: (player, target, ctx) =>
    onCycloneBallisticLand(player, target, ctx),
  onTick: (player, state, info, ctx) => onCycloneTick(player, state, info, ctx),
  onBeforeDetach: (player, state, options, ctx) => {
    onCycloneBeforeDetach(player, state, options, ctx);
  },
  render: (player, state) => renderCycloneVortex(player, state),
  formatHudText: (player, state, distance) =>
    formatCycloneHudText(player, state, distance),
};
