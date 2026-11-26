import { redstoneHookshotConfig } from "./config";
import { renderRedstoneHookshot } from "./runtime-render";
import { shotRedstone } from "./runtime-shot";
import {
  formatRedstoneHudText,
  onRedstoneBeforeDetach,
  onRedstoneTick,
} from "./runtime-tick";
import { RedstoneHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";
export * from "./debug";

export const redstoneHookshotDefinition: RedstoneHookshotDefinition = {
  ...redstoneHookshotConfig,
  calculateImpulse: () => ({ x: 0, y: 0, z: 0 }),
  customShot: (player, ctx) =>
    shotRedstone(player, redstoneHookshotConfig, ctx),
  onBeforeDetach: (player, state, _options, ctx) =>
    onRedstoneBeforeDetach(player, state, redstoneHookshotConfig, ctx),
  onTick: (player, state, _info, ctx) =>
    onRedstoneTick(player, state, redstoneHookshotConfig, ctx),
  render: (player, state) =>
    renderRedstoneHookshot(player, state, redstoneHookshotConfig),
  formatHudText: (player, state) =>
    formatRedstoneHudText(player, state, redstoneHookshotConfig),
};
