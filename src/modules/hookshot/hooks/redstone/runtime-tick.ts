import { Vector3Utils } from "@minecraft/math";
import { BlockRaycastHit, Player, system, Vector3 } from "@minecraft/server";
import {
  getDirectionVector,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "addon-utils";
import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import { HookshotContext } from "../../types";
import {
  REDSTONE_MIN_RAY_DISTANCE,
  REDSTONE_RAY_BACK_OFFSET,
  REDSTONE_RAY_EPSILON,
} from "./config";
import {
  computeBlockAabbIntersection,
  computeHeadTargetToFoot,
  getPointAndTangentAtDistance,
  reflectDirection,
} from "./math";
import { RedstoneHookshotDefinition, RedstoneHookshotState } from "./type";

/**
 * 飛行中の弾を1Tick分（bulletSpeed）進め、最大2回の反射および確定判定を行います。
 */
function advanceFlyingBullet(
  player: Player,
  state: RedstoneHookshotState,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
  ctx: HookshotContext,
): void {
  let remainingStep = Math.min(
    def.bulletSpeed,
    Math.max(0, def.maxSegmentDistance - state.segmentLength),
  );
  let rayOrigin: Vector3 = state.waypoints[state.waypoints.length - 1];

  while (remainingStep > 0.0001 && state.phase === "flying") {
    // トンネリング防止のため始点を微小量後退させ、remainingStep 境界での取りこぼしを防ぐため +1.0m 以上先まで探索する
    const rayStartPos = Vector3Utils.subtract(
      rayOrigin,
      Vector3Utils.scale(state.currentDirection, REDSTONE_RAY_BACK_OFFSET),
    );
    const queryDistance =
      Math.max(remainingStep + 1.0, REDSTONE_MIN_RAY_DISTANCE) +
      REDSTONE_RAY_BACK_OFFSET;

    let hit: BlockRaycastHit | undefined;
    try {
      hit = player.dimension.getBlockFromRay(
        rayStartPos,
        state.currentDirection,
        {
          maxDistance: queryDistance,
          includeLiquidBlocks: false,
          includePassableBlocks: false,
        },
      );
    } catch {
      hit = undefined;
    }

    const aabbHit = hit
      ? computeBlockAabbIntersection(
          rayOrigin,
          state.currentDirection,
          hit.block.location,
        )
      : null;

    if (!hit || !aabbHit || aabbHit.distance > remainingStep + 0.0001) {
      const nextTip = Vector3Utils.add(
        rayOrigin,
        Vector3Utils.scale(state.currentDirection, remainingStep),
      );
      state.waypoints[state.waypoints.length - 1] = nextTip;
      state.segmentLength += remainingStep;
      state.totalLength += remainingStep;
      remainingStep = 0;
      break;
    }

    const segDist = Math.min(remainingStep, aabbHit.distance);
    const hitPos = Vector3Utils.add(
      rayOrigin,
      Vector3Utils.scale(state.currentDirection, segDist),
    );

    state.waypoints[state.waypoints.length - 1] = hitPos;
    state.segmentLength += segDist;
    state.totalLength += segDist;
    remainingStep -= segDist;

    if (state.bouncesUsed < def.maxBounces) {
      state.bouncesUsed += 1;
      state.segmentLength = 0;
      const normal = aabbHit.normal ?? getDirectionVector(hit.face);
      state.currentDirection = reflectDirection(state.currentDirection, normal);
      const pushedStart = Vector3Utils.add(
        hitPos,
        Vector3Utils.scale(normal, REDSTONE_RAY_EPSILON),
      );
      state.waypoints.push(pushedStart);
      rayOrigin = pushedStart;
      ctx.playSound(player, def.bounceSoundId);
    } else {
      // 3回目の壁衝突で即座に導線確定
      state.phase = "confirmed";
      remainingStep = 0;
      ctx.playSound(player, def.confirmSoundId);
      break;
    }
  }

  if (
    state.phase === "flying" &&
    state.segmentLength >= def.maxSegmentDistance - 0.0001
  ) {
    state.segmentLength = def.maxSegmentDistance;
    state.phase = "confirmed";
    ctx.playSound(player, def.confirmSoundId);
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
    return `[跳弾飛行] ${state.totalLength.toFixed(1)}m (${state.segmentLength.toFixed(1)}/${def.maxSegmentDistance}m) | 反射 ${state.bouncesUsed}/${def.maxBounces}`;
  }
  if (state.conductionMode === "none") {
    return `[導線確定] ${state.totalLength.toFixed(1)}m (Jump:先端へ / Shift:手元へ)`;
  }
  const arrow = state.conductionMode === "forward" ? "→" : "←";
  return `[通電中 ${arrow}] ${state.conductionDistance.toFixed(1)}/${state.totalLength.toFixed(1)}m`;
}
