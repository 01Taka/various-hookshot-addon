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
      state.bounceDistances.push(state.totalLength);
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
      state.didHitEndBlock = nextSeg.didHitEndBlock;
      if (nextSeg.visualTip) {
        state.visualTip = nextSeg.visualTip;
      }
    } else {
      state.phase = "confirmed";
      state.pendingBounce = undefined;
      remainingBudget = 0;
      if (state.didHitEndBlock) {
        ctx.playSound(player, def.endHitSoundId, 0.85);
      }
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
  const { point, tangent } = getPointAndTangentAtDistance(
    state.waypoints,
    state.conductionDistance,
    false,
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

  // --- confirmed フェーズ: 通電・TP制御（Shiftで低速、Jumpで高速、両方離すか先端到達でTP） ---
  const isJumpActive = jumpPressed && !state.jumpConsumed;
  const isSneakActive = sneakPressed && !state.sneakConsumed;

  if (state.conductionMode === "none") {
    if (isJumpActive || isSneakActive) {
      state.conductionMode = "forward";
      state.conductionDistance = 0;
    } else {
      ctx.setActiveState(player, state);
      return true;
    }
  }

  if (state.conductionMode === "forward") {
    if (!isJumpActive && !isSneakActive) {
      executeTeleport(player, state, def, ctx);
      return false;
    }

    const isBoosting = !isSneakActive;
    const speed = isBoosting
      ? def.conductionBoostSpeed
      : def.conductionSpeed;
    const prevDist = state.conductionDistance;
    const nextDist = Math.min(state.totalLength, prevDist + speed);
    state.conductionDistance = nextDist;

    for (const bDist of state.bounceDistances) {
      if (prevDist < bDist && bDist <= nextDist) {
        ctx.playSound(player, def.bounceSoundId, 1.25);
      }
    }

    if (def.conductionSound) {
      const lastTick =
        state.lastConductionSoundTick ?? -def.conductionSound.intervalTicks;
      if (system.currentTick - lastTick >= def.conductionSound.intervalTicks) {
        ctx.playSound(
          player,
          def.conductionSound.soundId,
          isBoosting ? 1.6 : 1.2,
        );
        state.lastConductionSoundTick = system.currentTick;
      }
    }

    if (state.conductionDistance >= state.totalLength) {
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
  player: Player,
  state: RedstoneHookshotState,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
): string {
  if (state.phase === "flying") {
    return `[跳弾飛行] ${state.displayLength.toFixed(1)}/${state.totalLength.toFixed(1)}m | 反射 ${state.bouncesUsed}/${def.maxBounces}`;
  }
  if (state.conductionMode === "none") {
    return `[導線確定] ${state.totalLength.toFixed(1)}m (Shift:低速 / Jump:高速)`;
  }
  let isBoosting = false;
  try {
    isBoosting =
      (isInputButtonPressed(player, "Jump") || player.isJumping) &&
      !isSneakButtonPressed(player);
  } catch {
    isBoosting = false;
  }
  return `[通電中${isBoosting ? "⚡" : ""}] ${state.conductionDistance.toFixed(1)}/${state.totalLength.toFixed(1)}m`;
}
