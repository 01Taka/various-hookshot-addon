import { Vector3Utils } from "@minecraft/math";
import { Player } from "@minecraft/server";
import {
  MEASURED_PLAYER_VERTICAL,
  motionSystem,
  TemporaryLevitationManager,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { EPSILON, HOOKSHOT_AIR_DRAG, HOOKSHOT_AIR_DRAG_SPEC } from "../../constants";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import { registerVanillaElytraCheck } from "../../system/glide-boost";
import {
  applyPoleSnap,
  getPoleSnapDetach,
  markPoleSnap,
  recordPoleStress,
  renderPoleWire,
  tickPoleStress,
} from "../../system/pole-snap";
import { HookshotId, HookshotState } from "../../types";
import { rodHookshotConfig } from "./config";
import { ROD_HOOKSHOT_ID, RodHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";

const rodLevitation = new TemporaryLevitationManager();
const rodConfigsById = new Map<
  HookshotId,
  RodHookshotDefinition<HookshotId>
>();
let motionRegistered = false;

function shouldApplyRodLevitation(player: Player, state: HookshotState): boolean {
  if (!isStateAnchored(state)) return false;
  return !player.isOnGround && !player.isInWater;
}

export function initRodHookshot(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  registerVanillaElytraCheck("rod", (player) => {
    const state = getActiveState(player);
    const config = state ? rodConfigsById.get(state.hookshotId) : undefined;
    return !(
      state &&
      config &&
      isStateAnchored(state) &&
      player.dimension.id === state.anchor.dimensionId
    );
  });
  motionSystem.register(MOTION_OWNERS.rod, {
    order: 0,
    contribute: (player, snapshot, out) => {
      const state = getActiveState(player);
      const config = state ? rodConfigsById.get(state.hookshotId) : undefined;
      if (!state || !config || !isStateAnchored(state)) {
        return;
      }
      if (player.dimension.id !== state.anchor.dimensionId) return;
      out.drag(HOOKSHOT_AIR_DRAG_SPEC, "active");

      const { insideStrength, outsideStrength, staticFriction, kineticFriction } =
        config.physics;
      if (!snapshot.onGround && (staticFriction > 0 || kineticFriction > 0)) {
        const diff = Vector3Utils.subtract(snapshot.position, state.anchor);
        const r = Vector3Utils.magnitude(diff);
        if (r > EPSILON) {
          const normal = Vector3Utils.scale(diff, 1 / r);
          // この tick の空気抵抗・重力を加味した予測速度の接線成分で静止・動摩擦を判定する
          const vPred = {
            x: snapshot.velocity.x * HOOKSHOT_AIR_DRAG.xz,
            y:
              snapshot.velocity.y * HOOKSHOT_AIR_DRAG.y +
              MEASURED_PLAYER_VERTICAL.air.offset,
            z: snapshot.velocity.z * HOOKSHOT_AIR_DRAG.xz,
          };
          const vn = Vector3Utils.dot(vPred, normal);
          const vTan = Vector3Utils.subtract(
            vPred,
            Vector3Utils.scale(normal, vn),
          );
          const tanSpeed = Vector3Utils.magnitude(vTan);
          if (tanSpeed > EPSILON) {
            if (tanSpeed <= staticFriction) {
              out.addVelocity(Vector3Utils.scale(vTan, -1), {
                whenOnGround: "skip",
              });
            } else if (kineticFriction > 0) {
              const decel = Math.min(tanSpeed, kineticFriction);
              out.addVelocity(Vector3Utils.scale(vTan, -decel / tanSpeed), {
                whenOnGround: "skip",
              });
            }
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
 * 棒系フックショットの共通ライフサイクルを生成し、物理処理対象として登録します。
 */
export function createRodHookshotDefinition<TId extends HookshotId>(
  config: RodHookshotDefinition<TId>,
): RodHookshotDefinition<TId> {
  rodConfigsById.set(
    config.id,
    config as unknown as RodHookshotDefinition<HookshotId>,
  );
  return {
    ...config,
    // 動径方向に速すぎる速度で刺すと折れる（即時解除＋クールタイム＋落下ダメージの蓄積リセット）
    onAttach: (player, state) => {
      markPoleSnap(player, state, config.snap);
      recordPoleStress(player, state, config.snap);
    },
    onTick: (player, state, _reel, ctx) => {
      if (shouldApplyRodLevitation(player, state)) {
        rodLevitation.apply(player, { durationTicks: 1 });
      } else {
        rodLevitation.clear(player);
      }
      tickPoleStress(player, state, config.snap, ctx);
    },
    onDetach: (player) => {
      rodLevitation.clear(player);
    },
    render: (player, state) => renderPoleWire(player, state, config),
    shouldDetach: (_player, state) =>
      getPoleSnapDetach(state, config.snap) ?? { detach: false },
    onBeforeDetach: (player, state, _options, ctx) => {
      applyPoleSnap(player, state, config.id, config.snap, ctx);
    },
  };
}

/**
 * 棒（minecraft:stick）を使用した内側にも縮まない剛体棒フックショットの定義
 * 空中ジャンプ入力で短く（shorten）、シフト入力で長く（extend）
 */
export const rodHookshotDefinition: RodHookshotDefinition =
  createRodHookshotDefinition(rodHookshotConfig);
