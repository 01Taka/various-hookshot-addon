import { boneHookshotConfig } from "./config";
import { calculateBoneImpulse } from "./math";
import {
  formatBoneHudText,
  handleBoneCustomShot,
  handleBoneTick,
  renderBoneHookshot,
} from "./runtime";
import { BoneHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";
export * from "./mode";

/**
 * 骨のフックショット v2（1:1:1 の3節剛体ロッド・関節固定スタック・段階展開）の定義
 */
export const boneHookshotDefinition: BoneHookshotDefinition = {
  ...boneHookshotConfig,
  canHandleReelInput: () => false,
  customShot: (player, ctx) => handleBoneCustomShot(player, ctx),
  onTick: (player, state, _info, ctx) => handleBoneTick(player, state, ctx),
  // 設置中に解除しても、展開済みの骨の本数だけ回収する（本数が少ないほど回収が短い）
  getRetractStepCount: (state) => state.deployedBones,
  calculateImpulse: (player, state) =>
    calculateBoneImpulse(
      player,
      state,
      boneHookshotConfig.baumgarteFactor ?? 0.2,
    ),
  render: (player, state) => renderBoneHookshot(player, state),
  formatHudText: (player, state, distance) =>
    formatBoneHudText(player, state, distance),
};
