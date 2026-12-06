import { Vector3Utils } from "@minecraft/math";
import { Player } from "@minecraft/server";
import {
  motionSystem,
  TemporaryLevitationManager,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { EPSILON, HOOKSHOT_AIR_DRAG_SPEC } from "../../constants";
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
  const maxAngleCos = Math.cos(
    (rodHookshotConfig.physics.levitationMaxAngleDeg * Math.PI) / 180,
  );
  return Math.abs(dy) / dist >= maxAngleCos;
}

export function initRodHookshot(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  motionSystem.register(MOTION_OWNERS.rod, {
    order: 0,
    contribute: (player, snapshot, out) => {
      const state = getActiveState(player);
      if (!state || state.hookshotId !== ROD_HOOKSHOT_ID || !isStateAnchored(state)) {
        return;
      }
      if (player.dimension.id !== state.anchor.dimensionId) return;
      out.drag(HOOKSHOT_AIR_DRAG_SPEC, "active");

      const { insideStrength, outsideStrength, rotationalDamping } =
        rodHookshotConfig.physics;
      if (rotationalDamping > 0 && !snapshot.onGround) {
        const diff = Vector3Utils.subtract(snapshot.position, state.anchor);
        const r = Vector3Utils.magnitude(diff);
        if (r > EPSILON) {
          const normal = Vector3Utils.scale(diff, 1 / r);
          const vn = Vector3Utils.dot(snapshot.velocity, normal);
          const vTan = Vector3Utils.subtract(
            snapshot.velocity,
            Vector3Utils.scale(normal, vn),
          );
          if (Vector3Utils.magnitude(vTan) > EPSILON) {
            out.addVelocity(Vector3Utils.scale(vTan, -rotationalDamping), {
              whenOnGround: "skip",
            });
          }
        }
      }

      out.constraint({
        shape: {
          kind: "sphereInside",
          center: state.anchor,
          radius: state.currentLength,
        },
        strength: insideStrength,
      });
      out.constraint({
        shape: {
          kind: "sphereOutside",
          center: state.anchor,
          radius: state.currentLength,
        },
        strength: outsideStrength,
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
