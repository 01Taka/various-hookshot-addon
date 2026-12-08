import { Vector3Utils } from "@minecraft/math";
import { Player } from "@minecraft/server";
import { type MotionSnapshot, motionSystem } from "../../../core";
import { MOTION_OWNERS } from "../../../core/motion-owners";
import { EPSILON, INPUT_DEADZONE } from "../constants";
import {
  createGlideBoostState,
  GLIDE_BOOST_HYSTERESIS_TICKS,
  GLIDE_BOOST_IMPULSE,
  type GlideBoostState,
  stepGlideBoostState,
} from "./glide-boost-state";

export {
  createGlideBoostState,
  GLIDE_BOOST_HYSTERESIS_TICKS,
  GLIDE_BOOST_IMPULSE,
  type GlideBoostState,
  stepGlideBoostState,
};

export type VanillaElytraCheck = (
  player: Player,
  snapshot: MotionSnapshot,
) => boolean;

const vanillaElytraChecks = new Map<string, VanillaElytraCheck>();

/**
 * 滑空中にバニラ状態のエリトラ挙動へ戻すべきかを判定する関数を登録します。
 * 判定関数は「このフックが影響しておらずバニラ状態でよいなら true、影響中なら false」を返します。
 */
export function registerVanillaElytraCheck(
  id: string,
  check: VanillaElytraCheck,
): void {
  vanillaElytraChecks.set(id, check);
}

/**
 * 登録済みの全フックが「バニラ状態でよい（true）」と返した場合に true を返します。
 * 1 つでも影響中（false）のフックがあれば false になります。
 */
export function shouldUseVanillaElytra(
  player: Player,
  snapshot: MotionSnapshot,
): boolean {
  for (const check of vanillaElytraChecks.values()) {
    try {
      if (!check(player, snapshot)) return false;
    } catch {}
  }
  return true;
}

const playerStates = new Map<string, GlideBoostState>();
let registered = false;

/**
 * 滑空中のフック接続時 W キー視線方向加速を MotionSystem に登録します。
 */
export function initGlideBoost(): void {
  if (registered) return;
  registered = true;
  motionSystem.register(MOTION_OWNERS.glideBoost, {
    order: 10,
    contribute: (player, snapshot, out) => {
      let state = playerStates.get(player.id);
      if (!state) {
        state = createGlideBoostState();
        playerStates.set(player.id, state);
      }
      const isGliding = !!snapshot.medium.gliding;
      if (!isGliding) {
        stepGlideBoostState(state, false, false);
        return;
      }
      const influencing = !shouldUseVanillaElytra(player, snapshot);
      const active = stepGlideBoostState(state, influencing, true);
      if (!active) return;

      let forwardInput = 0;
      try {
        forwardInput = player.inputInfo.getMovementVector().y;
      } catch {}
      if (forwardInput <= INPUT_DEADZONE) return;

      let viewDir;
      try {
        viewDir = player.getViewDirection();
      } catch {
        return;
      }
      const len = Vector3Utils.magnitude(viewDir);
      if (len <= EPSILON) return;

      out.addVelocity(
        Vector3Utils.scale(viewDir, GLIDE_BOOST_IMPULSE / len),
      );
    },
  });
}
