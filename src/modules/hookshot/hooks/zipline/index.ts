import { Vector3Utils } from "@minecraft/math";
import {
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../../lib/addon-utils";
import {
  motionSystem,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { AeroVestSystem } from "../../../sub-items/aero-vest";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import { ziplineHookshotConfig } from "./config";
import { contributeZiplineMotion } from "./math";
import { renderZiplineHookshot } from "./runtime-render";
import { shotZipline } from "./runtime-shot";
import { formatZiplineHudText, onZiplineTick } from "./runtime-tick";
import {
  ZIPLINE_HOOKSHOT_ID,
  ZiplineHookshotDefinition,
  ZiplineHookshotState,
} from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

let motionRegistered = false;

export function initZiplineHookshot(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  motionSystem.register(MOTION_OWNERS.zipline, {
    order: 0,
    contribute: (player, snapshot, out) => {
      const raw = getActiveState(player);
      if (!raw || raw.hookshotId !== ZIPLINE_HOOKSHOT_ID || !isStateAnchored(raw)) {
        return;
      }
      if (player.dimension.id !== raw.anchor.dimensionId) return;
      const state = raw as ZiplineHookshotState;
      const hasVest = AeroVestSystem.isEquipped(player);
      const { physics, steering, baumgarteFactor } = ziplineHookshotConfig;
      const railDir =
        state.railLength > 0.0001
          ? Vector3Utils.scale(
              Vector3Utils.subtract(state.railEnd, state.railStart),
              1 / state.railLength,
            )
          : { x: 0, y: 0, z: 1 };
      const anchorVelocity =
        state.railVelocity !== 0
          ? Vector3Utils.scale(railDir, state.railVelocity)
          : { x: 0, y: 0, z: 0 };

      let isPropelling = false;
      try {
        isPropelling =
          isInputButtonPressed(player, "Jump") ||
          player.isJumping ||
          isSneakButtonPressed(player);
      } catch {
        isPropelling = false;
      }

      contributeZiplineMotion(
        player,
        state.anchor,
        state.currentLength,
        {
          baumgarteFactor: baumgarteFactor ?? 0.42,
          physics,
          steering,
          swingPumpAccel: hasVest
            ? physics.swingPumpAccelVest
            : physics.swingPumpAccelNormal,
          railDir,
          anchorVelocity,
          parallelDamping: 0.14,
          lateralDamping: 0.02,
          suppressParallelSwing: isPropelling,
        },
        snapshot,
        out,
      );
    },
  });
}

export const ziplineHookshotDefinition: ZiplineHookshotDefinition = {
  ...ziplineHookshotConfig,
  calculateImpulse: () => ({ x: 0, y: 0, z: 0 }),
  customShot: (player, ctx) => shotZipline(player, ctx),
  onTick: (player, state, _info, ctx) => onZiplineTick(player, state, ctx),
  render: (player, state) => renderZiplineHookshot(player, state),
  formatHudText: (player, state) => formatZiplineHudText(player, state),
};
