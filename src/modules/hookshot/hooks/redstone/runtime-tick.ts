import { Vector3Utils } from "@minecraft/math";
import { Dimension, Player, system, Vector3 } from "@minecraft/server";
import { isInputButtonPressed, isSneakButtonPressed } from "addon-utils";
import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import { HookshotContext } from "../../types";
import {
  updateRedstoneDebugSnapshotOnTp,
  updateRedstoneDebugWaypoints,
} from "./debug";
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
      updateRedstoneDebugWaypoints(player.id, state.waypoints);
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

const PLAYER_BODY_HEIGHT = 1.8;

function isPassableBlockAt(
  dimension: Dimension,
  x: number,
  y: number,
  z: number,
): boolean {
  try {
    const block = dimension.getBlock({
      x: Math.floor(x),
      y: Math.floor(y),
      z: Math.floor(z),
    });
    return !block || block.isAir || block.isLiquid;
  } catch {
    return true;
  }
}

function isPlayerBodyClearAt(
  dimension: Dimension,
  x: number,
  footY: number,
  z: number,
): boolean {
  return (
    isPassableBlockAt(dimension, x, footY + 0.05, z) &&
    isPassableBlockAt(dimension, x, footY + 0.9, z) &&
    isPassableBlockAt(dimension, x, footY + 1.75, z)
  );
}

/**
 * 通電到達点 point がプレイヤーの足元〜頭（約1.8〜2.0m）の範囲に収まる中で、
 * 最も目線基準位置に近く体全体が埋まらない足元座標を探索します。
 */
function resolveDynamicTeleportFootPosition(
  dimension: Dimension,
  point: Vector3,
  eyeHeight: number,
): Vector3 {
  const baseFoot = computeHeadTargetToFoot(point, eyeHeight);
  if (isPlayerBodyClearAt(dimension, point.x, baseFoot.y, point.z)) {
    return baseFoot;
  }

  const minFootY = point.y - PLAYER_BODY_HEIGHT;
  const maxFootY = point.y + 0.05;
  const candidates: number[] = [];

  // 地面直上に足元を揃える候補（床面着弾時にちょうど上に立つ）
  const ceilFootY = Math.ceil(baseFoot.y);
  if (ceilFootY >= minFootY && ceilFootY <= maxFootY) {
    candidates.push(ceilFootY);
  }
  const snapPointY = Math.ceil(point.y);
  if (snapPointY >= minFootY && snapPointY <= maxFootY) {
    candidates.push(snapPointY);
  }

  for (let offset = 0.25; offset <= PLAYER_BODY_HEIGHT; offset += 0.25) {
    const upY = baseFoot.y + offset;
    if (upY <= maxFootY) candidates.push(upY);
    const downY = baseFoot.y - offset;
    if (downY >= minFootY) candidates.push(downY);
  }

  candidates.sort(
    (a, b) => Math.abs(a - baseFoot.y) - Math.abs(b - baseFoot.y),
  );

  for (const candY of candidates) {
    if (isPlayerBodyClearAt(dimension, point.x, candY, point.z)) {
      return { x: point.x, y: candY, z: point.z };
    }
  }

  return baseFoot;
}

/**
 * 指定した目線目標座標と接線方向へテレポートを実行し、導線を破棄します。
 */
function performTeleportAt(
  player: Player,
  state: RedstoneHookshotState,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
  ctx: HookshotContext,
  headPoint: Vector3,
  tangent: Vector3,
): void {
  const footTarget = resolveDynamicTeleportFootPosition(
    player.dimension,
    headPoint,
    state.eyeHeight,
  );
  updateRedstoneDebugSnapshotOnTp(
    player.id,
    state.waypoints,
    state.phase === "confirmed"
      ? [player.getHeadLocation(), state.waypoints[0]]
      : undefined,
    headPoint,
    footTarget,
  );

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
 * 通電完了またはボタン解放時にテレポートを実行し、導線を破棄します。
 */
function executeTeleport(
  player: Player,
  state: RedstoneHookshotState,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
  ctx: HookshotContext,
): void {
  if (!state.tetherCompleted) {
    const playerHead = player.getHeadLocation();
    const originHead = state.waypoints[0];
    const diff = Vector3Utils.subtract(originHead, playerHead);
    const tetherLen = Vector3Utils.magnitude(diff);
    const dir =
      tetherLen > 0.0001
        ? Vector3Utils.scale(diff, 1 / tetherLen)
        : { x: 0, y: 0, z: 1 };
    const clampedDist = Math.min(tetherLen, state.tetherConductionDistance);
    const point = Vector3Utils.add(
      playerHead,
      Vector3Utils.scale(dir, clampedDist),
    );
    performTeleportAt(player, state, def, ctx, point, dir);
    return;
  }

  const { point, tangent } = getPointAndTangentAtDistance(
    state.waypoints,
    state.conductionDistance,
    false,
  );
  performTeleportAt(player, state, def, ctx, point, tangent);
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

  const distLimit =
    state.phase === "flying" ? def.originRadiusLimit : def.tetherMaxDistance;
  const distFromOrigin = Vector3Utils.distance(
    state.originFoot,
    player.location,
  );
  if (distFromOrigin > distLimit) {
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

  // --- confirmed フェーズ: 通電・TP制御（Shiftで通電開始、開始後はShiftまたはJumpで継続・Jump中は高速、両方離すか先端到達でTP） ---
  const isJumpActive = jumpPressed && !state.jumpConsumed;
  const isSneakActive = sneakPressed && !state.sneakConsumed;

  if (state.conductionMode === "none") {
    if (isSneakActive) {
      state.conductionMode = "forward";
      state.conductionDistance = 0;
      state.tetherConductionDistance = 0;
      state.tetherCompleted = false;
    } else {
      ctx.setActiveState(player, state);
      return true;
    }
  }

  if (state.conductionMode === "forward") {
    if (!isSneakActive && !isJumpActive) {
      executeTeleport(player, state, def, ctx);
      return false;
    }

    const isBoosting = isJumpActive;
    const speed = isBoosting
      ? def.conductionBoostSpeed
      : def.conductionSpeed;

    if (!state.tetherCompleted) {
      const playerHead = player.getHeadLocation();
      const originHead = state.waypoints[0];
      const tetherLen = Vector3Utils.distance(playerHead, originHead);
      const nextTetherDist = state.tetherConductionDistance + speed;

      if (nextTetherDist >= tetherLen - 0.0001) {
        state.tetherCompleted = true;
        state.tetherConductionDistance = tetherLen;
        const leftover = Math.max(0, nextTetherDist - tetherLen);
        state.conductionDistance = Math.min(state.totalLength, leftover);

        ctx.playSound(player, def.bounceSoundId, 1.4);
        for (const bDist of state.bounceDistances) {
          if (0 < bDist && bDist <= state.conductionDistance) {
            ctx.playSound(player, def.bounceSoundId, 1.25);
          }
        }
      } else {
        state.tetherConductionDistance = nextTetherDist;
      }
    } else {
      const prevDist = state.conductionDistance;
      const nextDist = Math.min(state.totalLength, prevDist + speed);
      state.conductionDistance = nextDist;

      for (const bDist of state.bounceDistances) {
        if (prevDist < bDist && bDist <= nextDist) {
          ctx.playSound(player, def.bounceSoundId, 1.25);
        }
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

    if (
      state.tetherCompleted &&
      state.conductionDistance >= state.totalLength
    ) {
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
  const tetherLen = Vector3Utils.distance(
    player.getHeadLocation(),
    state.waypoints[0],
  );
  if (state.conductionMode === "none") {
    return `[導線確定] ${state.totalLength.toFixed(1)}m (テザー ${tetherLen.toFixed(1)}/${def.tetherMaxDistance}m | Shift:通電 / +Jump:加速)`;
  }
  let isBoosting = false;
  try {
    isBoosting = isInputButtonPressed(player, "Jump") || player.isJumping;
  } catch {
    isBoosting = false;
  }
  if (!state.tetherCompleted) {
    return `[テザー通電${isBoosting ? "⚡" : ""}] ${Math.min(tetherLen, state.tetherConductionDistance).toFixed(1)}/${tetherLen.toFixed(1)}m`;
  }
  return `[通電中${isBoosting ? "⚡" : ""}] ${state.conductionDistance.toFixed(1)}/${state.totalLength.toFixed(1)}m`;
}
