import { Vector3 } from "@minecraft/server";
import { setMotionMode } from "../../../../lib/addon-utils";
import { magnetHookshotConfig } from "./config";
import { magnetStickStrategyOf } from "./stick-strategy";
import { renderMagnetHookshot } from "./runtime-render";
import { onMagnetShot, onMagnetToggleWhileActive } from "./runtime-shot";
import {
  formatMagnetHudText,
  onMagnetDetach,
  onMagnetImpulseApplied,
  queueMagnetMotion,
  registerMagnetMotion,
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

export function initMagnetHookshot(): void {
  setMotionMode("magnet", "system");
  registerMagnetMotion();
}

export const magnetHookshotDefinition: MagnetHookshotDefinition = {
  ...magnetHookshotConfig,
  calculateImpulse: (player, state): Vector3 => {
    if (state.activeMode === "attract" && state.isStuck) {
      // 計測で差し替えたレガシー方式があれば、そちらを優先する
      const strategy = magnetStickStrategyOf(player);
      if (strategy) return strategy.impulse(player);
    }
    queueMagnetMotion(player, state, magnetHookshotConfig.physics);
    return { x: 0, y: 0, z: 0 };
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
