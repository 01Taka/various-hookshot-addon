import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import { antiGravityHookshotConfig } from "./config";
import { calculateAntiGravityVelocity } from "./math";
import {
  formatAntiGravityHudText,
  getAntiGravityDir,
  onAntiGravityAttach,
  onAntiGravityDetach,
  onAntiGravityTick,
  shouldAntiGravityDetach,
} from "./runtime";
import { AntiGravityHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";
export { initAntiGravityGeneratorTracking } from "./generator";

/**
 * 反重力フックショット（v3 ハイブリッド方式）の定義。
 * - 右クリック: ワイヤーアンカー W を刺す・外す（フックショットのアクティブ状態）
 * - W 接続中の Space: 重力アンカー G を視線の先の面に設置・移動する
 * - G があれば重力は「G を置いた面に向かう」一方向。G がなければバニラ重力の剛体ワイヤー。
 */
export const antiGravityHookshotDefinition: AntiGravityHookshotDefinition = {
  ...antiGravityHookshotConfig,
  calculateImpulse: (player, state) => {
    const velocity = calculateAntiGravityVelocity({
      playerLocation: player.location,
      currentVelocity: player.getVelocity(),
      anchor: state.anchor,
      ropeLength: state.currentLength,
      gravityDir: getAntiGravityDir(player, state),
      baumgarteFactor: antiGravityHookshotConfig.baumgarteFactor ?? 0.18,
      physics: antiGravityHookshotConfig.physics,
    });
    return convertTargetVelocityToImpulse(player, velocity);
  },
  onAttach: (player, state, _info, ctx) =>
    onAntiGravityAttach(player, state, ctx),
  onDetach: (player, state) => onAntiGravityDetach(player, state),
  shouldDetach: (player, state) => shouldAntiGravityDetach(player, state),
  onTick: (player, state, _info, ctx) => {
    onAntiGravityTick(player, state, ctx);
  },
  formatHudText: (player, state, distance) =>
    formatAntiGravityHudText(player, state, distance),
};
