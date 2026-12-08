import { Vector3Utils } from "@minecraft/math";
import {
  motionSystem,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { AeroVestSystem } from "../../../sub-items/aero-vest";
import { getActiveState, isStateAnchored, saveActiveState } from "../../system/active-state";
import { registerVanillaElytraCheck } from "../../system/glide-boost";
import { elasticHookshotConfig } from "./config";
import { contributeElasticMotion } from "./math";
import {
  applyElasticLengthDelta,
  formatElasticHudText,
  modifyElasticReelSpeed,
  onElasticBeforeDetach,
  onElasticTick,
  renderElasticWire,
  takePendingElasticLaunch,
} from "./runtime-tick";
import {
  ELASTIC_HOOKSHOT_ID,
  ElasticHookshotDefinition,
  ElasticHookshotState,
} from "./type";

export * from "./type";
export * from "./config";
export * from "./math";
export {
  ELASTIC_AIR_LAUNCH_TAG,
  isElasticAirChainActive,
  markElasticAirLaunch,
} from "./runtime-tick";

let motionRegistered = false;

export function initElasticHookshot(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  registerVanillaElytraCheck(ELASTIC_HOOKSHOT_ID, (player, snapshot) => {
    const raw = getActiveState(player);
    if (
      !raw ||
      raw.hookshotId !== ELASTIC_HOOKSHOT_ID ||
      !isStateAnchored(raw) ||
      player.dimension.id !== raw.anchor.dimensionId
    ) {
      return true;
    }
    const state = raw as ElasticHookshotState;
    const effectiveNaturalLength = state.currentLength - (state.extraCharge ?? 0);
    const r = Vector3Utils.magnitude(
      Vector3Utils.subtract(snapshot.position, state.anchor),
    );
    return r <= effectiveNaturalLength;
  });
  motionSystem.register(MOTION_OWNERS.elastic, {
    order: 0,
    contribute: (player, snapshot, out) => {
      const pendingLaunch = takePendingElasticLaunch(player.id);
      if (pendingLaunch) {
        out.target({ axes: "xyz", approach: () => pendingLaunch });
        return;
      }

      const raw = getActiveState(player);
      if (!raw || raw.hookshotId !== ELASTIC_HOOKSHOT_ID || !isStateAnchored(raw)) {
        return;
      }
      if (player.dimension.id !== raw.anchor.dimensionId) return;
      const state = raw as ElasticHookshotState;
      const {
        minConstraintLength,
        constraintLengthMultiplier,
        ...elasticParams
      } = elasticHookshotConfig.physics;

      const launched = contributeElasticMotion(
        player,
        state.anchor,
        {
          naturalLength: state.currentLength,
          extraCharge: state.extraCharge,
          maxLength: Math.max(
            minConstraintLength,
            state.currentLength * constraintLengthMultiplier,
          ),
          baumgarteFactor: elasticHookshotConfig.baumgarteFactor,
          isReelingIn: state.isReelingIn,
          isChargeReleasing: state.isChargeReleasing,
          releaseShotPending: state.releaseShotPending,
          boostInputChargeControl: AeroVestSystem.isEquipped(player),
          release: elasticHookshotConfig.release,
          ...elasticParams,
        },
        snapshot,
        out,
      );
      if (launched) {
        state.releaseShotPending = false;
        state.extraCharge = 0;
        saveActiveState(player, state);
      }
    },
  });
}

/**
 * リード（minecraft:lead）を使用した伸縮性（ゴム紐）フックショットの定義
 */
export const elasticHookshotDefinition: ElasticHookshotDefinition = {
  ...elasticHookshotConfig,
  // チャージ＆リリース型の入力: 射出中はジャンプを無視し、スニーク・同時押しではチャージを維持する
  adjustReelInput: (_player, state, input) => ({
    jumpPressed: input.jumpPressed && !state.isChargeReleasing,
    sneakPressed: input.sneakPressed,
    keepReelingIn: true,
  }),
  render: (player, state) => renderElasticWire(player, state),
  onBeforeDetach: (player, state, options, ctx) =>
    onElasticBeforeDetach(player, state, options, ctx),
  modifyReelSpeed: (player, state, mode, baseSpeed) =>
    modifyElasticReelSpeed(player, state, mode, baseSpeed),
  customApplyLengthDelta: (_player, state, mode, delta) =>
    applyElasticLengthDelta(state, mode, delta),
  onTick: (player, state, { wasReelingIn }, ctx) =>
    onElasticTick(player, state, wasReelingIn, ctx),
  shouldDetach: (_player, state, distance) => {
    const stretch =
      Math.max(0, distance - state.currentLength) + (state.extraCharge ?? 0);
    if (stretch > elasticHookshotConfig.maxOverstretchDistance) {
      return {
        detach: true,
        options: {
          overrideSoundId: elasticHookshotConfig.overstretchSoundId,
        },
      };
    }
    return { detach: false };
  },
  formatHudText: (player, state, distance) =>
    formatElasticHudText(player, state, distance),
};
