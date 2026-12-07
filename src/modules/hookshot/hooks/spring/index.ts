import { system } from "@minecraft/server";
import {
  motionSystem,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import { registerVanillaElytraCheck } from "../../system/glide-boost";
import { springHookshotConfig } from "./config";
import { contributeSpringMotion } from "./math";
import {
  formatSpringHudText,
  getSpringBendingAxis,
  modifySpringReelSpeed,
  onSpringTick,
} from "./runtime";
import {
  SPRING_HOOKSHOT_ID,
  SpringHookshotDefinition,
  SpringHookshotState,
} from "./type";

export * from "./type";
export * from "./config";
export * from "./math";
export { getSpringBendingAxis } from "./runtime";

let motionRegistered = false;

export function initSpringHookshot(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  registerVanillaElytraCheck(SPRING_HOOKSHOT_ID, (player) => {
    const raw = getActiveState(player);
    return !(
      raw &&
      raw.hookshotId === SPRING_HOOKSHOT_ID &&
      isStateAnchored(raw) &&
      player.dimension.id === raw.anchor.dimensionId
    );
  });
  motionSystem.register(MOTION_OWNERS.spring, {
    order: 0,
    contribute: (player, snapshot, out) => {
      const raw = getActiveState(player);
      if (!raw || raw.hookshotId !== SPRING_HOOKSHOT_ID || !isStateAnchored(raw)) {
        return;
      }
      if (player.dimension.id !== raw.anchor.dimensionId) return;
      const state = raw as SpringHookshotState;
      const bendingAxis = getSpringBendingAxis(state);
      const {
        minConstraintLength,
        constraintLengthMultiplier,
        ...springParams
      } = springHookshotConfig.physics;

      const { boostedDamping, rampUpTicks, rampDownTicks } =
        springHookshotConfig.shortenBendingDamping;
      const isShortening = state.lastShortenTick === system.currentTick;
      const prevBlend = state.shortenDampingBlend ?? 0;
      const nextBlend = isShortening
        ? Math.min(1, prevBlend + 1 / Math.max(1, rampUpTicks))
        : Math.max(0, prevBlend - 1 / Math.max(1, rampDownTicks));
      state.shortenDampingBlend = nextBlend;

      const effectiveBendingDamping =
        springParams.bendingDamping +
        (boostedDamping - springParams.bendingDamping) * nextBlend;

      contributeSpringMotion(
        state.anchor,
        {
          naturalLength: state.currentLength,
          maxLength: Math.max(
            minConstraintLength,
            state.currentLength * constraintLengthMultiplier,
          ),
          baumgarteFactor: springHookshotConfig.baumgarteFactor,
          surfaceNormal: state.normal,
          bendingAxis,
          ...springParams,
          bendingDamping: effectiveBendingDamping,
        },
        snapshot,
        out,
      );
    },
  });
}

/**
 * スライムボール（minecraft:slime_ball）を使用した双方向バネフックショットの定義
 */
export const springHookshotDefinition: SpringHookshotDefinition = {
  ...springHookshotConfig,
  getWireAxis: (state) => getSpringBendingAxis(state),
  onAttach: (_player, state, { initialDirection, distance }) => {
    state.initialDirection = initialDirection;
    const targetMinLength = Math.min(
      springHookshotConfig.minRopeLength,
      springHookshotConfig.maxDistance,
    );
    state.isAutoExtendingToMin = distance < targetMinLength;
  },
  onDetach: (_player, state) => {
    state.isAutoExtendingToMin = false;
    state.lastExtendDistance = undefined;
  },
  canHandleReelInput: (_player, state) => !state.isAutoExtendingToMin,
  modifyReelSpeed: (player, state, mode, baseSpeed, isInitial) =>
    modifySpringReelSpeed(player, state, mode, baseSpeed, isInitial),
  onLengthChanged: (_player, state, mode) => {
    if (mode === "shorten") {
      state.lastShortenTick = system.currentTick;
    }
  },
  onTick: (player, state, { activeReelMode }, ctx) =>
    onSpringTick(player, state, activeReelMode, ctx),
  formatHudText: (player, state, distance) =>
    formatSpringHudText(player, state, distance),
};
