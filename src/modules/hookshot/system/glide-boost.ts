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

export type HookshotInfluencePredicate = (
  player: Player,
  snapshot: MotionSnapshot,
) => boolean;

const influencePredicates = new Map<string, HookshotInfluencePredicate>();

/** フックショットがプレイヤーに影響を与えているかどうかの判定関数を登録します。 */
export function registerHookshotInfluence(
  id: string,
  predicate: HookshotInfluencePredicate,
): void {
  influencePredicates.set(id, predicate);
}

/** 登録済みのいずれかのフックショットがプレイヤーに影響を与えているかを返します。 */
export function isPlayerUnderHookshotInfluence(
  player: Player,
  snapshot: MotionSnapshot,
): boolean {
  for (const predicate of influencePredicates.values()) {
    try {
      if (predicate(player, snapshot)) return true;
    } catch {}
  }
  return false;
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
      const influencing = isPlayerUnderHookshotInfluence(player, snapshot);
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
