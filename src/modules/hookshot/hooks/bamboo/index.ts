import {
  applyPoleSnap,
  getPoleSnapDetach,
  markPoleSnap,
  recordPoleStress,
  renderPoleWire,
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
      ...bambooHookshotConfig.physics,
    });
  },
  shouldDetach: (player, state, distance) => {
    const { physics, snap, maxOverstretchDistance } = bambooHookshotConfig;
    // 底打ち（限界までしなった）時点で、まだ折れる速さでアンカーへ近づいていれば折れる。
    // それまでのしなりで減速は済んでいるので、折れた後の減速はせず、低速落下だけ付与する。
    // 底打ちの剛体拘束（calculateImpulse）より前に判定するので、底打ちで止められることはない
    if (
      physics.maxCompression !== undefined &&
      state.currentLength - distance > physics.maxCompression
    ) {
      markPoleSnap(player, state, snap);
    }
    return (
      getPoleSnapDetach(state, snap) ??
      (distance - state.currentLength >= maxOverstretchDistance
        ? { detach: true }
        : { detach: false })
    );
  },
  onAttach: (player, state) => {
    onBambooAttach(player, state);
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
