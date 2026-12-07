import {
  motionSystem,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import { registerVanillaElytraCheck } from "../../system/glide-boost";
import {
  applyPoleSnap,
  getPoleSnapDetach,
  recordPoleStress,
  renderPoleWire,
  schedulePoleSnap,
  tickPoleStress,
} from "../../system/pole-snap";
import { bambooHookshotConfig } from "./config";
import { contributeBambooMotion } from "./math";
import { onBambooAttach, updateBambooTautSound } from "./runtime";
import {
  BAMBOO_HOOKSHOT_ID,
  BambooHookshotDefinition,
  BambooHookshotState,
} from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

let motionRegistered = false;

export function initBambooHookshot(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  registerVanillaElytraCheck(BAMBOO_HOOKSHOT_ID, (player) => {
    const raw = getActiveState(player);
    return !(
      raw &&
      raw.hookshotId === BAMBOO_HOOKSHOT_ID &&
      isStateAnchored(raw) &&
      player.dimension.id === raw.anchor.dimensionId
    );
  });
  motionSystem.register(MOTION_OWNERS.bamboo, {
    order: 0,
    contribute: (player, snapshot, out) => {
      const raw = getActiveState(player);
      if (!raw || raw.hookshotId !== BAMBOO_HOOKSHOT_ID || !isStateAnchored(raw)) {
        return;
      }
      if (player.dimension.id !== raw.anchor.dimensionId) return;
      const state = raw as BambooHookshotState;
      const profile = state.isFirstVault
        ? bambooHookshotConfig.airUse.first
        : bambooHookshotConfig.airUse.repeat;
      contributeBambooMotion(
        player,
        state.anchor,
        {
          naturalLength: state.currentLength,
          surfaceNormal: state.normal,
          firstCompression: profile.compression,
          stretch: profile.stretch,
          ...bambooHookshotConfig.physics,
        },
        snapshot,
        out,
      );
    },
  });
}

/**
 * 竹（minecraft:bamboo）を使用した弾性圧縮ポール（しなる棒）フックショットの定義
 */
export const bambooHookshotDefinition: BambooHookshotDefinition = {
  ...bambooHookshotConfig,
  shouldDetach: (_player, state, distance) => {
    const { physics, snap, airUse } = bambooHookshotConfig;
    const maxCompression = physics.compression.maxCompression;
    // 突入時に破損が予約されており（willSnap）、底打ち（限界までしなった）に達した瞬間に折れる。
    // 途中で着地するなどしてしなり切らなかった場合は折れない。
    if (
      state.willSnap &&
      maxCompression !== undefined &&
      state.currentLength - distance > maxCompression
    ) {
      state.snapped = true;
    }
    const profile = state.isFirstVault ? airUse.first : airUse.repeat;
    return (
      getPoleSnapDetach(state, snap) ??
      (distance - state.currentLength >=
      profile.stretch.detachOverstretchDistance
        ? { detach: true }
        : { detach: false })
    );
  },
  onAttach: (player, state) => {
    onBambooAttach(player, state);
    schedulePoleSnap(player, state, bambooHookshotConfig.snap);
    recordPoleStress(player, state, bambooHookshotConfig.snap);
  },
  onTick: (player, state, _reel, ctx) => {
    updateBambooTautSound(player, state);
    tickPoleStress(player, state, bambooHookshotConfig.snap, ctx);
  },
  render: (player, state) => renderPoleWire(player, state, bambooHookshotConfig),
  onBeforeDetach: (player, state, _options, ctx) => {
    applyPoleSnap(
      player,
      state,
      bambooHookshotConfig.id,
      bambooHookshotConfig.snap,
      ctx,
    );
  },
};
