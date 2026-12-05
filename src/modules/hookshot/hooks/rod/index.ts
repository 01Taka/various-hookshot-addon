import { motionSystem, TemporaryLevitationManager } from "../../../../lib/addon-utils";
import { MOTION_OWNERS } from "../../../motion-owners";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import {
  applyPoleSnap,
  getPoleSnapDetach,
  markPoleSnap,
  recordPoleStress,
  renderPoleWire,
  tickPoleStress,
} from "../../system/pole-snap";
import { rodHookshotConfig } from "./config";
import { ROD_HOOKSHOT_ID, RodHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";

const ROD_OUTSIDE_STRENGTH = 0.5;
const rodLevitation = new TemporaryLevitationManager();
let motionRegistered = false;

export function initRodHookshot(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  motionSystem.register(MOTION_OWNERS.rod, {
    order: 0,
    contribute: (player, _snapshot, out) => {
      const state = getActiveState(player);
      if (!state || state.hookshotId !== ROD_HOOKSHOT_ID || !isStateAnchored(state)) {
        return;
      }
      if (player.dimension.id !== state.anchor.dimensionId) return;
      out.constraint({
        shape: {
          kind: "sphereInside",
          center: state.anchor,
          radius: state.currentLength,
        },
        strength: rodHookshotConfig.baumgarteFactor ?? 0.15,
      });
      out.constraint({
        shape: {
          kind: "sphereOutside",
          center: state.anchor,
          radius: state.currentLength,
        },
        strength: ROD_OUTSIDE_STRENGTH,
      });
    },
  });
}

/**
 * 棒（minecraft:stick）を使用した内側にも縮まない剛体棒フックショットの定義
 * 空中ジャンプ入力で短く（shorten）、シフト入力で長く（extend）
 */
export const rodHookshotDefinition: RodHookshotDefinition = {
  ...rodHookshotConfig,
  calculateImpulse: () => ({ x: 0, y: 0, z: 0 }),
  // 動径方向に速すぎる速度で刺すと折れる（即時解除＋クールタイム＋落下ダメージの蓄積リセット）
  onAttach: (player, state) => {
    markPoleSnap(player, state, rodHookshotConfig.snap);
    recordPoleStress(player, state, rodHookshotConfig.snap);
  },
  onTick: (player, state, _reel, ctx) => {
    if (isStateAnchored(state)) {
      rodLevitation.apply(player, { durationTicks: 1 });
    }
    tickPoleStress(player, state, rodHookshotConfig.snap, ctx);
  },
  onDetach: (player) => {
    rodLevitation.clear(player);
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
