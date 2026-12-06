import {
  motionSystem,
  proportional,
  TemporaryLevitationManager,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { HOOKSHOT_AIR_DRAG_SPEC } from "../../constants";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import { BONE_CONFIG, boneHookshotConfig } from "./config";
import { getBonePivot } from "./math";
import { boneHookshotSettings } from "./mode";
import {
  formatBoneHudText,
  handleBoneCustomShot,
  handleBoneTick,
  renderBoneHookshot,
} from "./runtime";
import { BONE_HOOKSHOT_ID, BoneHookshotDefinition, BoneHookshotState } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

const boneLevitation = new TemporaryLevitationManager();
let motionRegistered = false;

export function initBoneHookshot(): void {
  if (motionRegistered) return;
  motionRegistered = true;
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
  canHandleReelInput: () => false,
  customShot: (player, ctx) => handleBoneCustomShot(player, ctx),
  onTick: (player, state, _info, ctx) => {
    const levMode = boneHookshotSettings.levitationMode;
    const durationTicks =
      levMode === "off"
        ? 0
        : levMode === "1tick"
          ? 1
          : levMode === "6tick"
            ? 6
            : motionSystem.getLagLevel(player) === 0
              ? 0
              : 6;
    if (
      durationTicks > 0 &&
      isStateAnchored(state) &&
      !player.isOnGround &&
      !player.isInWater
    ) {
      boneLevitation.apply(player, { durationTicks });
    } else {
      boneLevitation.clear(player);
    }
    handleBoneTick(player, state, ctx);
  },
  onDetach: (player) => {
    boneLevitation.clear(player);
  },
  // 設置中に解除しても、展開済みの骨の本数だけ回収する（本数が少ないほど回収が短い）
  getRetractStepCount: (state) => state.deployedBones,
  render: (player, state) => renderBoneHookshot(player, state),
  formatHudText: (player, state, distance) =>
    formatBoneHudText(player, state, distance),
};
