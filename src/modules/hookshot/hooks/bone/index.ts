import { Vector3Utils } from "@minecraft/math";
import {
  motionSystem,
  proportional,
  track,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { HOOKSHOT_AIR_DRAG_SPEC } from "../../constants";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import { registerVanillaElytraCheck } from "../../system/glide-boost";
import { applyPoleSnap, getPoleSnapDetach } from "../../system/pole-snap";
import { BONE_CONFIG, boneHookshotConfig } from "./config";
import { getBonePivot } from "./math";
import {
  formatBoneHudText,
  handleBoneCustomShot,
  handleBoneTick,
  isBoneFullyLocked,
  renderBoneHookshot,
  unlockBoneToPendulum,
} from "./runtime";
import { BONE_HOOKSHOT_ID, BoneHookshotDefinition, BoneHookshotState } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

let motionRegistered = false;

export function initBoneHookshot(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  registerVanillaElytraCheck(BONE_HOOKSHOT_ID, (player) => {
    const state = getActiveState(player);
    return !(
      state &&
      state.hookshotId === BONE_HOOKSHOT_ID &&
      isStateAnchored(state) &&
      player.dimension.id === state.anchor.dimensionId
    );
  });
  motionSystem.register(MOTION_OWNERS.bone, {
    order: 0,
    contribute: (player, _snapshot, out) => {
      const state = getActiveState(player);
      if (!state || state.hookshotId !== BONE_HOOKSHOT_ID || !isStateAnchored(state)) {
        return;
      }
      if (player.dimension.id !== state.anchor.dimensionId) return;
      const boneState = state as BoneHookshotState;
      const pivot = getBonePivot(boneState);
      if (pivot) {
        out.drag(HOOKSHOT_AIR_DRAG_SPEC, "active");
        out.constraint({
          shape: {
            kind: "sphereSurface",
            center: pivot,
            radius: boneState.chord,
          },
          strength: boneHookshotConfig.baumgarteFactor,
        });
      } else if (boneState.activeRotation) {
        // 回転中：次の tick の先端位置を先読みして追う（遅れなし）
        out.target({
          axes: "xyz",
          approach: track(boneState.tip, boneState.activeRotation.nextTip, {
            gain: BONE_CONFIG.rotateTrackGain,
            maxSpeed: BONE_CONFIG.rotateTrackMaxSpeed,
          }),
        });
      } else {
        out.target({
          axes: "xyz",
          approach: proportional(boneState.tip, { gain: BONE_CONFIG.holdGain }),
        });
      }
    },
  });
}

/**
 * 骨のフックショット（距離連動 3〜4 節剛体リンク・段階展開・関節回転）の定義
 */
export const boneHookshotDefinition: BoneHookshotDefinition = {
  ...boneHookshotConfig,
  // フックブレース（brace.release: "stagedSneakHold"）の固定判定と固定解除
  braceStage: {
    isLocked: (state) => isBoneFullyLocked(state),
    unlock: (player, state, ctx) => unlockBoneToPendulum(player, state, ctx),
  },
  canHandleReelInput: () => false,
  customShot: (player, ctx) => handleBoneCustomShot(player, ctx),
  onTick: (player, state, _info, ctx) => {
    handleBoneTick(player, state, ctx);
  },
  shouldDetach: (player, state) => {
    const snapDetach = getPoleSnapDetach(state, BONE_CONFIG.snap);
    if (snapDetach) return snapDetach;

    if (
      isStateAnchored(state) &&
      !state.isDeploying &&
      !state.activeRotation &&
      Vector3Utils.distance(player.location, state.tip) >=
        BONE_CONFIG.maxTipDistance
    ) {
      return { detach: true };
    }
    return { detach: false };
  },
  onBeforeDetach: (player, state, _options, ctx) => {
    applyPoleSnap(player, state, BONE_HOOKSHOT_ID, BONE_CONFIG.snap, ctx);
  },
  // 設置中に解除しても、展開済みの骨の本数だけ回収する（本数が少ないほど回収が短い）
  getRetractStepCount: (state) => state.deployedBones,
  render: (player, state) => renderBoneHookshot(player, state),
  formatHudText: (player, state, distance) =>
    formatBoneHudText(player, state, distance),
};
