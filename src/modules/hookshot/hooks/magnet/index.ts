import { magnetHookshotConfig } from "./config";
import { isMagnetStickLevitationActive } from "./hold-stick";
import { renderMagnetHookshot } from "./runtime-render";
import {
  onMagnetBallisticLand,
  onMagnetFlightTick,
  onMagnetShot,
  onMagnetToggleWhileActive,
  retrieveMagnetIfReleasedInFlight,
} from "./runtime-shot";
import {
  formatMagnetHudText,
  onMagnetDetach,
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
export { magnetStickProbe } from "./stick-probe";
export type { MagnetStickEvent } from "./stick-probe";

export function initMagnetHookshot(): void {
  registerMagnetMotion();
}

export const magnetHookshotDefinition: MagnetHookshotDefinition = {
  ...magnetHookshotConfig,
  // 山なり発射なので、視線の先までの距離は着弾点と一致しない。HUD には出さない
  previewAnchor: () => null,
  levitation: {
    mode: "whenLaggy",
    shouldApply: (player) => isMagnetStickLevitationActive(player),
  },
  customShot: (player, ctx) => onMagnetShot(player, ctx),
  onBallisticLand: (player, target, ctx) =>
    onMagnetBallisticLand(player, target, ctx),
  onBallisticFlightTick: (player) => onMagnetFlightTick(player),
  onToggleWhileActive: (player, state, ctx) =>
    onMagnetToggleWhileActive(player, state, ctx),
  onTick: (player, state, _info, ctx) => {
    if (retrieveMagnetIfReleasedInFlight(player, state, ctx)) return false;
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
    queueMagnetMotion(player, state, magnetHookshotConfig.physics);
  },
  onDetach: (player) => onMagnetDetach(player),
  render: (player, state) => renderMagnetHookshot(player, state),
  formatHudText: (player, state, distance) =>
    formatMagnetHudText(player, state, distance),
};
