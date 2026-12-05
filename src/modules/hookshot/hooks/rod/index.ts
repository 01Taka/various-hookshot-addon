import { Player } from "@minecraft/server";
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
import { HookshotState } from "../../types";
import { rodHookshotConfig } from "./config";
import { ROD_HOOKSHOT_ID, RodHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";

const ROD_OUTSIDE_STRENGTH = 0.5;
const ROD_LEVITATION_MAX_ANGLE_COS = Math.cos(Math.PI / 6);
const VANILLA_GRAVITY_Y = -0.08;
const VANILLA_AIR_DRAG = { y: 0.98, xz: 0.91 } as const;

const rodLevitation = new TemporaryLevitationManager();
let motionRegistered = false;

function shouldApplyRodLevitation(player: Player, state: HookshotState): boolean {
  if (!isStateAnchored(state)) return false;
  if (player.isOnGround || player.isInWater) return false;
  const dx = player.location.x - state.anchor.x;
  const dy = player.location.y - state.anchor.y;
  const dz = player.location.z - state.anchor.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= 1e-6) return false;
  return Math.abs(dy) / dist >= ROD_LEVITATION_MAX_ANGLE_COS;
}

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
      out.gravity(
        {
          kind: "situational",
          gravity: { levitation: { kind: "y", value: VANILLA_GRAVITY_Y } },
          fallback: { kind: "vanilla" },
        },
        "ambient",
      );
      out.drag(
        {
          kind: "situational",
          drag: { levitation: VANILLA_AIR_DRAG },
          fallback: "vanilla",
        },
        "ambient",
      );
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
    if (shouldApplyRodLevitation(player, state)) {
      rodLevitation.apply(player, { durationTicks: 1 });
    } else {
      rodLevitation.clear(player);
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
