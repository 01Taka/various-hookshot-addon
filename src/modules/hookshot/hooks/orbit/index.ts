import { orbitHookshotConfig } from "./config";
import {
  calculateOrbitImpulse,
  customApplyOrbitLengthDelta,
  customOrbitShot,
  formatOrbitHudText,
  isOrbitReelBlocked,
  onOrbitDetach,
  onOrbitTick,
  onOrbitToggleWhileActive,
  renderOrbitRing,
  shouldOrbitDetach,
} from "./runtime";
import { OrbitHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";
export { initOrbitHookshotTracking } from "./runtime";

/**
 * 風（minecraft:wind_charge）と焚き火（minecraft:campfire）を使用した
 * 短射程・ワンショット・コミット型公転フックショットの定義
 */
export const orbitHookshotDefinition: OrbitHookshotDefinition = {
  ...orbitHookshotConfig,
  customShot: (player, ctx) => customOrbitShot(player, ctx),
  onToggleWhileActive: (player, state, ctx) =>
    onOrbitToggleWhileActive(player, state, ctx),
  onDetach: (player, state, ctx) => onOrbitDetach(player, state, ctx),
  isReelBlocked: (player, state, mode) =>
    isOrbitReelBlocked(player, state, mode),
  customApplyLengthDelta: (player, state, mode, delta) =>
    customApplyOrbitLengthDelta(player, state, mode, delta),
  onTick: (player, state, info, ctx) => onOrbitTick(player, state, info, ctx),
  shouldDetach: (player, state, distance) =>
    shouldOrbitDetach(player, state, distance),
  calculateImpulse: (player, state) => calculateOrbitImpulse(player, state),
  render: (player, state) => renderOrbitRing(player, state),
  formatHudText: (player, state, distance) =>
    formatOrbitHudText(player, state, distance),
};
