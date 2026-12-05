import {
  applyPoleSnap,
  getPoleSnapDetach,
  markPoleSnap,
  recordPoleStress,
  renderPoleWire,
} from "../../system/pole-snap";
import { rodHookshotConfig } from "./config";
import { calculateRodHookshot } from "./math";
import { RodHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

/**
 * 棒（minecraft:stick）を使用した内側にも縮まない剛体棒フックショットの定義
 * 空中ジャンプ入力で短く（shorten）、シフト入力で長く（extend）
 */
export const rodHookshotDefinition: RodHookshotDefinition = {
  ...rodHookshotConfig,
  calculateImpulse: (player, state) => {
    return calculateRodHookshot(
      player,
      state.anchor,
      state.currentLength,
      rodHookshotConfig.baumgarteFactor ?? 0.15,
    );
  },
  // 動径方向に速すぎる速度で刺すと折れる（即時解除＋クールタイム＋落下ダメージの蓄積リセット）
  onAttach: (player, state) => {
    markPoleSnap(player, state, rodHookshotConfig.snap);
    recordPoleStress(player, state, rodHookshotConfig.snap);
  },
  render: (player, state) => renderPoleWire(player, state, rodHookshotConfig),
  shouldDetach: (_player, state) =>
    getPoleSnapDetach(state, rodHookshotConfig.snap) ?? { detach: false },
  onBeforeDetach: (player, state, _options, ctx) => {
    applyPoleSnap(
      player,
      state,
      rodHookshotConfig.id,
      rodHookshotConfig.snap,
      ctx,
    );
  },
};
