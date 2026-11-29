import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import { antiGravityHookshotConfig } from "./config";
import { calculateAntiGravityVelocity } from "./math";
import {
  formatAntiGravityHudText,
  getAntiGravityDir,
  onAntiGravityAttach,
  onAntiGravityTick,
  shouldAntiGravityDetach,
} from "./runtime";
import { AntiGravityHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";
export { initAntiGravityFallProtection } from "./runtime";

/**
 * 着弾面の法線方向（面から離れる向き）が接続中の重力方向になる、
 * 短射程・加速機能なしの剛体ワイヤーフックショットの定義。
 * 「撃った面が天井になる」スイングのみを提供する。
 */
export const antiGravityHookshotDefinition: AntiGravityHookshotDefinition = {
  ...antiGravityHookshotConfig,
  calculateImpulse: (player, state) => {
    const velocity = calculateAntiGravityVelocity({
      playerLocation: player.location,
      currentVelocity: player.getVelocity(),
      anchor: state.anchor,
      ropeLength: state.currentLength,
      gravityDir: getAntiGravityDir(state),
      baumgarteFactor: antiGravityHookshotConfig.baumgarteFactor ?? 0.18,
      physics: antiGravityHookshotConfig.physics,
    });
    return convertTargetVelocityToImpulse(player, velocity);
  },
  onAttach: (player, state, _info, ctx) =>
    onAntiGravityAttach(player, state, ctx),
  shouldDetach: (player, state) => shouldAntiGravityDetach(player, state),
  onTick: (player, state, _info, ctx) => {
    onAntiGravityTick(player, state, ctx);
  },
  formatHudText: (_player, state, distance) =>
    formatAntiGravityHudText(state, distance),
};
