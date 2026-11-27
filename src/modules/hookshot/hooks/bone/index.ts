import { BONE_ITEM_ID, boneHookshotConfig } from "./config";
import { calculateBoneImpulse } from "./math";
import {
  formatBoneHudText,
  handleBoneBeforeDetach,
  handleBoneCustomShot,
  handleBoneTick,
  handleBoneToggleWhileActive,
  readBoneInput,
  renderBoneHookshot,
} from "./runtime";
import { BoneHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

/**
 * 骨のフックショット（3節固定・Z字/コの字ハイブリッド）の定義
 */
export const boneHookshotDefinition: BoneHookshotDefinition = {
  ...boneHookshotConfig,
  canHandleReelInput: () => false,
  customShot: (player, ctx) => handleBoneCustomShot(player, ctx, BONE_ITEM_ID),
  onToggleWhileActive: (player, state, ctx) =>
    handleBoneToggleWhileActive(player, state, ctx),
  onBeforeDetach: (player, state, _options, ctx) =>
    handleBoneBeforeDetach(player, state, ctx),
  onTick: (player, state, _info, ctx) =>
    handleBoneTick(player, state, ctx, BONE_ITEM_ID),
  calculateImpulse: (player, state) =>
    calculateBoneImpulse(
      player,
      state,
      readBoneInput(player),
      boneHookshotConfig.baumgarteFactor,
    ),
  render: (player, state) => renderBoneHookshot(player, state),
  formatHudText: (player, state, distance) =>
    formatBoneHudText(player, state, distance),
};
