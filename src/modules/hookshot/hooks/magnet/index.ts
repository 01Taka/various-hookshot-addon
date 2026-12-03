import { Vector3 } from "@minecraft/server";
import { magnetHookshotConfig } from "./config";
import { updateMagnetHold } from "./hold-stick";
import { magnetStickStrategyOf } from "./stick-strategy";
import { calculateMagnetHookshot } from "./math";
import { renderMagnetHookshot } from "./runtime-render";
import { onMagnetShot, onMagnetToggleWhileActive } from "./runtime-shot";
import {
  formatMagnetHudText,
  onMagnetDetach,
  onMagnetImpulseApplied,
  stepMagnetState,
} from "./runtime-tick";
import { MagnetHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";
export { createMagnetState } from "./runtime-shot";
export { stepMagnetState } from "./runtime-tick";
export { renderMagnetHookshot } from "./runtime-render";
export {
  getMagnetStickStrategyName,
  setMagnetStickStrategy,
} from "./stick-strategy";
export type { MagnetStickStrategy, MagnetStickTickContext } from "./stick-strategy";
export { magnetStickProbe } from "./stick-probe";
export type { MagnetStickEvent } from "./stick-probe";

export const magnetHookshotDefinition: MagnetHookshotDefinition = {
  ...magnetHookshotConfig,
  calculateImpulse: (player, state): Vector3 => {
    if (state.activeMode === "attract" && state.isStuck) {
      // 吸着中：center（点保持）。計測で差し替えた方式があれば、そちら
      const strategy = magnetStickStrategyOf(player);
      return strategy ? strategy.impulse(player) : updateMagnetHold(player);
    }
    return calculateMagnetHookshot(
      player,
      state.anchor,
      state.activeMode,
      !!state.isModeEntryTick,
      state.attractHoldTicks ?? 0,
      state.repelHoldTicks ?? 0,
      magnetHookshotConfig.physics,
    );
  },
  customShot: (player, ctx) => onMagnetShot(player, ctx),
  onToggleWhileActive: (player, _state, ctx) =>
    onMagnetToggleWhileActive(player, ctx),
  onTick: (player, state, _info, ctx) => {
    const keep = stepMagnetState(
      player,
      state,
      magnetHookshotConfig,
      (p, id, pitch) => ctx.playSound(p, id, pitch),
    );
    if (!keep) {
      ctx.unhook(player);
      return false;
    }
    ctx.setActiveState(player, state);
  },
  onDetach: (player) => onMagnetDetach(player),
  onImpulseApplied: (player, state, impulse) =>
    onMagnetImpulseApplied(player, state, impulse),
  render: (player, state) => renderMagnetHookshot(player, state),
  formatHudText: (player, state, distance) =>
    formatMagnetHudText(player, state, distance),
};
