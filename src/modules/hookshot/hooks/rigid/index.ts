import { Vector3Utils } from "@minecraft/math";
import {
  motionSystem,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import { registerVanillaElytraCheck } from "../../system/glide-boost";
import { rigidHookshotConfig } from "./config";
import {
  contributeRigidMotion,
  formatRigidHudText,
  isRigidReelBlocked,
  modifyRigidReelSpeed,
  onRigidLengthChanged,
  onRigidTick,
} from "./runtime";
import { RIGID_HOOKSHOT_ID, RigidHookshotDefinition, RigidHookshotState } from "./type";

export * from "./type";
export * from "./config";

let motionRegistered = false;

export function initRigidHookshot(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  registerVanillaElytraCheck(RIGID_HOOKSHOT_ID, (player, snapshot) => {
    const raw = getActiveState(player);
    if (
      !raw ||
      raw.hookshotId !== RIGID_HOOKSHOT_ID ||
      !isStateAnchored(raw) ||
      player.dimension.id !== raw.anchor.dimensionId
    ) {
      return true;
    }
    const state = raw as RigidHookshotState;
    if (state.isReelingIn) return false;
    const r = Vector3Utils.magnitude(
      Vector3Utils.subtract(snapshot.position, state.anchor),
    );
    return r < state.currentLength - rigidHookshotConfig.physics.tautMargin;
  });
  motionSystem.register(MOTION_OWNERS.rigid, {
    order: 0,
    contribute: (player, snapshot, out) => {
      const state = getActiveState(player);
      if (!state || state.hookshotId !== RIGID_HOOKSHOT_ID || !isStateAnchored(state)) {
        return;
      }
      if (player.dimension.id !== state.anchor.dimensionId) return;
      contributeRigidMotion(player, state as RigidHookshotState, snapshot, out);
    },
  });
}

/**
 * 糸（minecraft:string）を使用した伸びがない（剛体ロープ）フックショットの定義
 */
export const rigidHookshotDefinition: RigidHookshotDefinition = {
  ...rigidHookshotConfig,
  onAttach: (_player, state) => {
    state.autoTakeUpRemainingTicks =
      rigidHookshotConfig.autoTakeUp.ticks > 0
        ? rigidHookshotConfig.autoTakeUp.ticks
        : 0;
  },
  isReelBlocked: (player, state, mode, ctx) =>
    isRigidReelBlocked(player, state, mode, ctx),
  modifyReelSpeed: (player, state, mode, baseSpeed) =>
    modifyRigidReelSpeed(player, state, mode, baseSpeed),
  onLengthChanged: (player, state, mode, prevLength, nextLength) =>
    onRigidLengthChanged(player, state, mode, prevLength, nextLength),
  onTick: (player, state, { activeReelMode }, ctx) =>
    onRigidTick(player, state, activeReelMode, ctx),
  formatHudText: (player, state, distance) =>
    formatRigidHudText(player, state, distance),
};
