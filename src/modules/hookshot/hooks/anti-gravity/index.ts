import { antiGravityHookshotConfig } from "./config";
import { shootAntiGravityAnchor } from "./runtime";
import { AntiGravityHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";
export { initAntiGravityFieldTracking } from "./runtime";

/**
 * 反重力フックショット（v4 反発重力場・ラグ切り替え方式）の定義。
 * - 右クリック: アンカーを撃つ。刺した瞬間に、刺したブロックから見て自分がいる側へ押し出す
 *   重力の向きが確定し、ラグの後に切り替わる。
 * - 重力の強さはアンカーから離れると弱まり、バニラ重力が混ざる。
 * - ワイヤー・ロッドはなく、エンジンのアクティブ状態は作らない（customShot で完結）。
 */
export const antiGravityHookshotDefinition: AntiGravityHookshotDefinition = {
  ...antiGravityHookshotConfig,
  calculateImpulse: () => ({ x: 0, y: 0, z: 0 }),
  customShot: (player, ctx) => shootAntiGravityAnchor(player, ctx),
};
