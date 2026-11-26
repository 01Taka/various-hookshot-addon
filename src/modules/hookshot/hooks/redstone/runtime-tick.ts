import { Vector3Utils } from "@minecraft/math";
import { Player, system } from "@minecraft/server";
import { isInputButtonPressed, isSneakButtonPressed } from "addon-utils";
import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import { HookshotContext } from "../../types";
import {
  computeHeadTargetToFoot,
  getPointAndTangentAtDistance,
} from "./math";
import { traceRedstoneSegment } from "./runtime-shot";
import { RedstoneHookshotDefinition, RedstoneHookshotState } from "./type";

/**
 * 飛行中の表示長を1Tick分（bulletSpeed）進め、反射点に到達したタイミングで次の60mレイを探索します。
 */
function advanceFlyingBullet(
  player: Player,
  state: RedstoneHookshotState,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
  ctx: HookshotContext,
): void {
  let remainingBudget = def.bulletSpeed;

  while (remainingBudget > 0.0001 && state.phase === "flying") {
    const distToEnd = Math.max(0, state.totalLength - state.displayLength);
    if (remainingBudget < distToEnd - 0.0001) {
      state.displayLength += remainingBudget;
      remainingBudget = 0;
      break;
    }

    state.displayLength = state.totalLength;
    remainingBudget = Math.max(0, remainingBudget - distToEnd);

    if (state.pendingBounce && state.bouncesUsed < def.maxBounces) {
      const { origin, direction } = state.pendingBounce;
      state.bouncesUsed += 1;
      ctx.playSound(player, def.bounceSoundId);

      const nextSeg = traceRedstoneSegment(
        player,
        origin,
        direction,
        state.bouncesUsed,
        def,
      );
      state.waypoints.push(origin, nextSeg.hitPos);
      state.totalLength += nextSeg.segmentLength;
      state.pendingBounce = nextSeg.nextBounce;
      if (nextSeg.visualTip) {
        state.visualTip = nextSeg.visualTip;
      }
    } else {
      state.phase = "confirmed";
      state.pendingBounce = undefined;
      remainingBudget = 0;
      ctx.playSound(player, def.confirmSoundId);
      break;
    }
  }

  const tip = state.waypoints[state.waypoints.length - 1];
  state.anchor = {
    dimensionId: player.dimension.id,
    x: tip.x,
    y: tip.y,
    z: tip.z,
  };
  state.currentLength = state.totalLength;
}

/**
 * 通電完了またはボタン解放時にテレポートを実行し、導線を破棄します。
 */
function executeTeleport(
  player: Player,
  state: RedstoneHookshotState,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
  ctx: HookshotContext,
): void {
  const isReverse = state.conductionMode === "reverse";
  const { point, tangent } = getPointAndTangentAtDistance(
    state.waypoints,
    state.conductionDistance,
    isReverse,
  );
  const footTarget = computeHeadTargetToFoot(point, state.eyeHeight);

  try {
    player.teleport(footTarget, { dimension: player.dimension });
  } catch {
    ctx.unhook(player);
    return;
  }

  const targetVel = Vector3Utils.scale(tangent, def.tpInitialSpeed);
  const impulse = convertTargetVelocityToImpulse(player, targetVel);
  if (impulse.x !== 0 || impulse.y !== 0 || impulse.z !== 0) {
    try {
      player.applyImpulse(impulse);
    } catch {
      // TP直後のインパルス適用失敗は無視
    }
  }

  ctx.consumeDurability(player, def.itemTypeId, state.slotIndex);
  ctx.playSound(player, def.tpSoundId);
  ctx.clearActiveState(player);
}

/**
 * 毎Tickのレッドストーン跳弾フック更新処理。
 */
export function onRedstoneTick(
  player: Player,
  state: RedstoneHookshotState,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
  ctx: HookshotContext,
): boolean {
  if (!player.isValid) {
    ctx.unhook(player);
    return false;
  }

  const distFromOrigin = Vector3Utils.distance(
    state.originFoot,
    player.location,
  );
  if (distFromOrigin > def.originRadiusLimit) {
    ctx.unhook(player);
    return false;
  }

  let jumpPressed = false;
  let sneakPressed = false;
  try {
    jumpPressed = isInputButtonPressed(player, "Jump") || player.isJumping;
    sneakPressed = isSneakButtonPressed(player);
  } catch {
    jumpPressed = false;
    sneakPressed = false;
  }

  if (!jumpPressed && state.jumpConsumed) {
    state.jumpConsumed = false;
  }
  if (!sneakPressed && state.sneakConsumed) {
    state.sneakConsumed = false;
  }

  if (state.phase === "flying") {
    advanceFlyingBullet(player, state, def, ctx);
    ctx.setActiveState(player, state);
    return true;
  }

  // --- confirmed フェーズ: 通電・TP制御 ---
  if (state.conductionMode === "none") {
    if (jumpPressed && !state.jumpConsumed) {
      state.conductionMode = "forward";
      state.conductionDistance = 0;
    } else if (sneakPressed && !state.sneakConsumed) {
      state.conductionMode = "reverse";
      state.conductionDistance = state.totalLength;
    } else {
      ctx.setActiveState(player, state);
      return true;
    }
  }

  if (state.conductionMode === "forward") {
    state.conductionDistance = Math.min(
      state.totalLength,
      state.conductionDistance + def.conductionSpeed,
    );

    if (def.conductionSound) {
      const lastTick =
        state.lastConductionSoundTick ?? -def.conductionSound.intervalTicks;
      if (system.currentTick - lastTick >= def.conductionSound.intervalTicks) {
        ctx.playSound(player, def.conductionSound.soundId, 1.3);
        state.lastConductionSoundTick = system.currentTick;
      }
    }

    if (!jumpPressed || state.conductionDistance >= state.totalLength) {
      executeTeleport(player, state, def, ctx);
      return false;
    }
  } else if (state.conductionMode === "reverse") {
    state.conductionDistance = Math.max(
      0,
      state.conductionDistance - def.conductionSpeed,
    );

    if (def.conductionSound) {
      const lastTick =
        state.lastConductionSoundTick ?? -def.conductionSound.intervalTicks;
      if (system.currentTick - lastTick >= def.conductionSound.intervalTicks) {
        ctx.playSound(player, def.conductionSound.soundId, 0.9);
        state.lastConductionSoundTick = system.currentTick;
      }
    }

    if (!sneakPressed || state.conductionDistance <= 0) {
      executeTeleport(player, state, def, ctx);
      return false;
    }
  }

  ctx.setActiveState(player, state);
  return true;
}

/**
 * 解除直前に確定前キャンセル／圏外だった場合は 18 ticks の硬直ペナルティを付与します。
 */
export function onRedstoneBeforeDetach(
  player: Player,
  state: RedstoneHookshotState,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
  ctx: HookshotContext,
): void {
  if (state.phase === "flying") {
    try {
      player.startItemCooldown(def.cooldownCategory, def.cancelPenaltyTicks);
    } catch {
      // クールダウン付与失敗は無視
    }
    ctx.playSound(player, def.penaltySoundId);
  }
}

/**
 * アクションバーHUDのテキストを整形します。
 */
export function formatRedstoneHudText(
  _player: Player,
  state: RedstoneHookshotState,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
): string {
  if (state.phase === "flying") {
    return `[跳弾飛行] ${state.displayLength.toFixed(1)}/${state.totalLength.toFixed(1)}m | 反射 ${state.bouncesUsed}/${def.maxBounces}`;
  }
  if (state.conductionMode === "none") {
    return `[導線確定] ${state.totalLength.toFixed(1)}m (Jump:先端へ / Shift:手元へ)`;
  }
  const arrow = state.conductionMode === "forward" ? "→" : "←";
  return `[通電中 ${arrow}] ${state.conductionDistance.toFixed(1)}/${state.totalLength.toFixed(1)}m`;
}
