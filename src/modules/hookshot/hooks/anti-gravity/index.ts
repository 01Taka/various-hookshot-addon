import { antiGravityHookshotConfig } from "./config";
import {
  advanceAntiGravityRedirect,
  calculateAntiGravityImpulse,
  formatAntiGravityHudText,
  renderAntiGravity,
  shootAntiGravityAnchor,
  stepAntiGravityState,
} from "./runtime";
import { AntiGravityHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

/**
 * 反重力フックショット（v4 反発重力場・ラグ切り替え方式）の定義。
 * - 右クリック: アンカーを撃つ。刺した瞬間に、刺したブロックから見て自分がいる側へ押し出す
 *   重力の向きが確定し、ラグの後に切り替わる。接続中の右クリックは次のアンカーを撃つ。
 * - 重力の強さはアンカーから離れると弱まり、バニラ重力が混ざる。
 * - 重力場はエンジンのアクティブ状態として保持し、他のフックショットと同じ流れで
 *   毎Tick更新（onTick）・インパルス適用（calculateImpulse）・描画（render）・解除する。
 *   持ち替え・ディメンション移動・他のフックショットの使用で解除される。
 * - 耐久値はアンカーを撃つたびに消費し、解除時には消費しない。
 */
export const antiGravityHookshotDefinition: AntiGravityHookshotDefinition = {
  ...antiGravityHookshotConfig,
  consumeDurabilityOnDetach: false,
  customShot: (player, ctx) => shootAntiGravityAnchor(player, null, ctx),
  onToggleWhileActive: (player, state, ctx) => {
    shootAntiGravityAnchor(player, state, ctx);
    return true;
  },
  onTick: (player, state, _info, ctx) => {
    if (!stepAntiGravityState(player, state)) {
      ctx.unhook(player);
      return false;
    }
    ctx.setActiveState(player, state);
  },
  calculateImpulse: (player, state) => calculateAntiGravityImpulse(player, state),
  onImpulseApplied: (_player, state) => advanceAntiGravityRedirect(state),
  render: (player, state) => renderAntiGravity(player, state),
  formatHudText: (_player, _state, distance) =>
    formatAntiGravityHudText(distance),
};
