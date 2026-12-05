import {
  applyPoleSnap,
  getPoleSnapDetach,
  recordPoleStress,
  renderPoleWire,
  schedulePoleSnap,
  tickPoleStress,
} from "../../system/pole-snap";
import { bambooHookshotConfig } from "./config";
import { calculateBambooHookshot } from "./math";
import { onBambooAttach, updateBambooTautSound } from "./runtime";
import { BambooHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

/**
 * 竹（minecraft:bamboo）を使用した弾性圧縮ポール（しなる棒）フックショットの定義
 */
export const bambooHookshotDefinition: BambooHookshotDefinition = {
  ...bambooHookshotConfig,
  calculateImpulse: (player, state) => {
    updateBambooTautSound(player, state);

    return calculateBambooHookshot(player, state.anchor, {
      naturalLength: state.currentLength,
      surfaceNormal: state.normal,
      firstVault: state.isFirstVault
        ? bambooHookshotConfig.airUse.first.vault
        : bambooHookshotConfig.airUse.repeat.vault,
      ...bambooHookshotConfig.physics,
    });
  },
  shouldDetach: (_player, state, distance) => {
    const { physics, snap, maxOverstretchDistance } = bambooHookshotConfig;
    // 突入時に破損が予約されており（willSnap）、底打ち（限界までしなった）に達した瞬間に折れる。
    // 途中で着地するなどしてしなり切らなかった場合は折れない。
    if (
      state.willSnap &&
      physics.maxCompression !== undefined &&
      state.currentLength - distance > physics.maxCompression
    ) {
      state.snapped = true;
    }
    const effectiveOverstretch =
      (state.isFirstVault
        ? bambooHookshotConfig.airUse.first.vault.maxOverstretchDistance
        : bambooHookshotConfig.airUse.repeat.vault?.maxOverstretchDistance) ??
      maxOverstretchDistance;
    return (
      getPoleSnapDetach(state, snap) ??
      (distance - state.currentLength >= effectiveOverstretch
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
