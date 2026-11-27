import { boneHookshotConfig } from "./config";
import { calculateBoneImpulse } from "./math";
import {
  formatBoneHudText,
  handleBoneCustomShot,
  handleBoneTick,
  readBoneInput,
  renderBoneHookshot,
} from "./runtime";
import { BoneHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

/**
 * 骨のフックショット（3節固定・即着弾・1:2:1動的分割・Z字/コの字ハイブリッド）の定義
 */
export const boneHookshotDefinition: BoneHookshotDefinition = {
  ...boneHookshotConfig,
  canHandleReelInput: () => false,
  customShot: (player, ctx) => handleBoneCustomShot(player, ctx),
  onTick: (player, state, _info, ctx) => handleBoneTick(player, state, ctx),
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
