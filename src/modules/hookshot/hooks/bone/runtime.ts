import { Vector3Utils } from "@minecraft/math";
import {
  Dimension,
  MolangVariableMap,
  Player,
  system,
  Vector3,
} from "@minecraft/server";
import {
  getDirectionVector,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../../lib/addon-utils";
import { LineRenderer } from "../../../render/line-renderer";
import { WireColor } from "../../../render/types";
import { BONE_WIRE_STYLE } from "../../../render/wire-styles";
import { EPSILON } from "../../constants";
import { HookshotSystem } from "../../hookshot-system";
import { HookshotContext } from "../../types";
import { BONE_CONFIG, BONE_COUNT, BONE_ITEM_ID, BONE_MAX_DISTANCE } from "./config";
import {
  applyJointRotationStep,
  getBonePivot,
  getJointPosition,
  layOutStraightBones,
  planLockedJointRotation,
  rotateFreeBones,
  trySetLockCount,
} from "./math";
import {
  BONE_HOOKSHOT_ID,
  BoneHookshotState,
  BoneJointId,
  BoneLockCount,
} from "./type";

const ROTATE_JOINT_ORDER: readonly BoneJointId[] = ["j2", "j1", "anchor"];

function getNextLockedJoint(state: BoneHookshotState): BoneJointId {
  return ROTATE_JOINT_ORDER[Math.min(state.rotateStage, 2)];
}

function formatJointLabel(joint: BoneJointId): string {
  switch (joint) {
    case "j1":
      return "J1";
    case "j2":
      return "J2";
    case "anchor":
      return "A";
  }
}

function readInput(player: Player): { jump: boolean; sneak: boolean } {
  try {
    return {
      jump: isInputButtonPressed(player, "Jump") || player.isJumping,
      sneak: isSneakButtonPressed(player),
    };
  } catch {
    return { jump: false, sneak: false };
  }
}

/** アンカー → プレイヤー方向の単位ベクトル（重なっている場合は着弾面法線） */
function directionFromAnchor(
  state: BoneHookshotState,
  playerLocation: Vector3,
): { dir: Vector3; distance: number } {
  const diff = Vector3Utils.subtract(playerLocation, state.anchor);
  const distance = Vector3Utils.magnitude(diff);
  const dir =
    distance > EPSILON
      ? Vector3Utils.scale(diff, 1 / distance)
      : (state.normal ?? { x: 0, y: 1, z: 0 });
  return { dir, distance };
}

/**
 * 即着弾発射。骨1本 b = max(d, M)/3 を確定し、次の関節位置までの骨を即座に展開します。
 */
export function handleBoneCustomShot(
  player: Player,
  ctx: HookshotContext,
): boolean {
  const hit = player.getBlockFromViewDirection({
    maxDistance: BONE_MAX_DISTANCE,
    includeLiquidBlocks: false,
    includePassableBlocks: false,
  });
  if (!hit) return false;

  const normal = getDirectionVector(hit.face);
  const anchor = HookshotSystem.calculateAnchorPosition(
    player.dimension.id,
    player.getHeadLocation(),
    player.getViewDirection(),
    hit,
    normal,
  );
  const d = Vector3Utils.distance(player.location, anchor);
  const boneLength = Math.max(d, BONE_CONFIG.minRange) / BONE_COUNT;
  // ちょうど関節の距離にいる場合は押し出さない（浮動小数の誤差を許容）
  const deployedBones = Math.min(
    BONE_COUNT,
    Math.max(1, Math.ceil(d / boneLength - 1e-3)),
  );
  const input = readInput(player);

  const state: BoneHookshotState = {
    hookshotId: BONE_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor,
    normal,
    currentLength: boneLength * deployedBones,
    jumpConsumed: input.jump,
    sneakConsumed: input.sneak,
    boneLength,
    deployedBones,
    isDeploying: true,
    lastDeployTick: system.currentTick,
    lastDistance: d,
    stuckTicks: 0,
    lockCount: 0,
    rotateStage: 0,
    rotatedBones: [false, false, false],
    activeRotation: null,
    nextJumpLockTick: 0,
    nextShiftInstantLockTick: 0,
    j1: anchor,
    j2: anchor,
    tip: anchor,
    chord: 0,
  };
  layOutStraightBones(state, directionFromAnchor(state, player.location).dir);

  ctx.setActiveState(player, state);
  ctx.playSound(player, BONE_CONFIG.deploySoundId, 1.15);
  return true;
}

/**
 * 骨が折れて強制解除します（巻き取りなしで即消滅、耐久消費は通常どおり1）。
 */
function breakBones(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): void {
  const points: Vector3[] = [state.anchor, state.tip];
  if (state.deployedBones >= 2) points.push(state.j1);
  if (state.deployedBones >= 3) points.push(state.j2);
  for (const point of points) {
    try {
      player.dimension.spawnParticle(BONE_CONFIG.breakParticleId, point);
    } catch {}
  }
  ctx.playSound(player, BONE_CONFIG.breakSoundId);
  ctx.consumeDurability(player, BONE_ITEM_ID, state.slotIndex);
  ctx.clearActiveState(player);
}

/**
 * 設置中の更新：骨の段階展開と骨折れ判定。
 * 戻り値 false は骨が折れて状態が消えたことを示します。
 */
function updateDeploying(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): boolean {
  const now = system.currentTick;
  const { dir, distance } = directionFromAnchor(state, player.location);
  const rodLength = state.boneLength * state.deployedBones;
  const unreached = rodLength - distance >= BONE_CONFIG.stuckGap;
  const progressed =
    distance - state.lastDistance >= BONE_CONFIG.stuckProgress;
  const inGrace = now - state.lastDeployTick <= BONE_CONFIG.stuckGraceTicks;

  if (unreached && !progressed && !inGrace) {
    state.stuckTicks += 1;
    if (state.stuckTicks >= BONE_CONFIG.stuckTicksToBreak) {
      breakBones(player, state, ctx);
      return false;
    }
  } else {
    state.stuckTicks = 0;
  }
  state.lastDistance = distance;

  if (
    state.deployedBones < BONE_COUNT &&
    now - state.lastDeployTick >= BONE_CONFIG.deployIntervalTicks
  ) {
    state.deployedBones += 1;
    state.lastDeployTick = now;
    state.stuckTicks = 0;
    ctx.playSound(player, BONE_CONFIG.deploySoundId, 1.0 + state.deployedBones * 0.1);
  } else if (state.deployedBones >= BONE_COUNT && !unreached) {
    state.isDeploying = false;
  }

  layOutStraightBones(state, dir);
  return true;
}

function flushActiveRotation(state: BoneHookshotState): void {
  const rot = state.activeRotation;
  if (!rot) return;
  applyJointRotationStep(
    state,
    rot.joint,
    rot.axis,
    rot.anglePerTick * rot.remainingTicks,
  );
  state.activeRotation = null;
}

function startLockedRotation(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
  joint: BoneJointId,
  soundPitch: number,
): void {
  flushActiveRotation(state);
  const plan = planLockedJointRotation(
    state,
    joint,
    player.getViewDirection(),
    BONE_CONFIG.lockedRotateDistance,
    BONE_CONFIG.lockedRotateMaxAngleRad,
    BONE_CONFIG.lockedRotateDurationTicks,
  );
  if (plan) {
    state.activeRotation = plan;
  }
  ctx.playSound(player, BONE_CONFIG.lockSoundId, soundPitch);
}

function stepActiveRotation(state: BoneHookshotState): void {
  const rot = state.activeRotation;
  if (!rot) return;
  applyJointRotationStep(state, rot.joint, rot.axis, rot.anglePerTick);
  rot.remainingTicks -= 1;
  if (rot.remainingTicks <= 0) {
    state.activeRotation = null;
  }
}

function releaseAllLocks(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): void {
  flushActiveRotation(state);
  if (!trySetLockCount(state, 0)) {
    state.chord = Math.max(
      BONE_CONFIG.minChord,
      Vector3Utils.distance(state.anchor, state.tip),
    );
    state.lockCount = 0;
  }
  const now = system.currentTick;
  state.rotateStage = 0;
  state.rotatedBones = [false, false, false];
  state.nextJumpLockTick = now + BONE_CONFIG.jumpLockCooldownTicks;
  state.nextShiftInstantLockTick =
    now +
    BONE_CONFIG.jumpLockCooldownTicks * BONE_COUNT +
    BONE_CONFIG.shiftInstantLockExtraCooldownTicks;
  ctx.playSound(player, BONE_CONFIG.unlockSoundId, 1.0);
}

function handleLockedRotationInput(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
  jumpEdge: boolean,
  sneakEdge: boolean,
): void {
  if (!jumpEdge && !sneakEdge) return;

  // Stage 0（まだ1つ目も回していない）: Jump で J2 回転、Shift で k=2 へ解除
  if (state.rotateStage === 0) {
    if (jumpEdge) {
      state.rotatedBones[2] = true;
      state.rotateStage = 1;
      startLockedRotation(player, state, ctx, "j2", 1.2);
    } else if (sneakEdge) {
      state.activeRotation = null;
      if (trySetLockCount(state, 2)) {
        ctx.playSound(player, BONE_CONFIG.unlockSoundId, 1.2);
      }
    }
    return;
  }

  // Stage 1〜2（J1・A）: Jump で回転して次へ、Shift で回転せずスキップして次へ
  if (state.rotateStage < 3) {
    const joint = ROTATE_JOINT_ORDER[state.rotateStage];
    const boneIndex = BONE_COUNT - 1 - state.rotateStage;
    state.rotateStage += 1;
    if (jumpEdge) {
      state.rotatedBones[boneIndex] = true;
      startLockedRotation(
        player,
        state,
        ctx,
        joint,
        1.2 + state.rotateStage * 0.08,
      );
    } else {
      ctx.playSound(player, BONE_CONFIG.unlockSoundId, 1.35);
    }
    return;
  }

  // Stage 3（最後まで到達）: Jump / Shift どちらでも A の固定を解除し k=0（初期状態）へ
  releaseAllLocks(player, state, ctx);
}

/**
 * Jump / Shift の押下（立ち上がり）で関節の固定・解除・完全固定中の回転を行います。
 * 設置中は入力を受け付けません（押しっぱなしは設置後に発火しない）。
 */
function handleLockInput(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): void {
  const input = readInput(player);
  const jumpEdge = input.jump && !state.jumpConsumed;
  const sneakEdge = input.sneak && !state.sneakConsumed;
  state.jumpConsumed = input.jump;
  state.sneakConsumed = input.sneak;

  if (state.isDeploying) return;

  if (state.lockCount === 3) {
    handleLockedRotationInput(player, state, ctx, jumpEdge, sneakEdge);
    return;
  }

  const now = system.currentTick;
  if (jumpEdge) {
    if (now < state.nextJumpLockTick) return;
    const nextLock = (state.lockCount + 1) as BoneLockCount;
    if (trySetLockCount(state, nextLock)) {
      state.nextJumpLockTick = now + BONE_CONFIG.jumpLockCooldownTicks;
      if (nextLock === 3) {
        state.rotateStage = 0;
        state.rotatedBones = [false, false, false];
      }
      ctx.playSound(player, BONE_CONFIG.lockSoundId, 1.0 + nextLock * 0.15);
    }
  } else if (sneakEdge) {
    if (state.lockCount === 0) {
      if (now < state.nextShiftInstantLockTick) return;
      if (trySetLockCount(state, 3)) {
        state.rotateStage = 0;
        state.rotatedBones = [false, false, false];
        ctx.playSound(player, BONE_CONFIG.lockSoundId, 1.45);
      }
    } else if (trySetLockCount(state, (state.lockCount - 1) as BoneLockCount)) {
      ctx.playSound(player, BONE_CONFIG.unlockSoundId, 1.2);
    }
  }
}

/**
 * 毎Tick更新：設置の進行、固定・解除入力、支点より先の骨の剛体回転。
 */
export function handleBoneTick(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): boolean | void {
  if (state.isDeploying && !updateDeploying(player, state, ctx)) {
    return false;
  }

  handleLockInput(player, state, ctx);

  if (!state.isDeploying) {
    if (state.lockCount === 3) {
      stepActiveRotation(state);
    } else {
      rotateFreeBones(state, player.location);
    }
  }
  state.currentLength = state.chord;

  ctx.setActiveState(player, state);
  return true;
}

const BONE_LOCKED_COLOR: WireColor = { r: 0.94, g: 0.91, b: 0.8, a: 1.0 };
const BONE_FREE_COLOR: WireColor = { r: 0.48, g: 0.48, b: 0.5, a: 1.0 };
const BONE_SHAFT_INSET = 0.5;
const BONE_KNOB_OFFSET = 0.16;

function isBoneGray(state: BoneHookshotState, boneIndex: number): boolean {
  if (state.isDeploying) return true;
  if (state.lockCount < 3) {
    return boneIndex >= state.lockCount;
  }
  return state.rotatedBones[boneIndex] ?? false;
}

function createBoneColorMap(color: WireColor): MolangVariableMap {
  const map = new MolangVariableMap();
  map.setFloat("variable.color_r", color.r);
  map.setFloat("variable.color_g", color.g);
  map.setFloat("variable.color_b", color.b);
  map.setFloat("variable.color_a", color.a);
  return map;
}

function computeKnobPerpendicular(dir: Vector3, viewDir: Vector3): Vector3 {
  const crossView = Vector3Utils.cross(dir, viewDir);
  const crossLen = Vector3Utils.magnitude(crossView);
  if (crossLen > EPSILON) {
    return Vector3Utils.scale(crossView, 1 / crossLen);
  }
  const fallbackRef: Vector3 =
    Math.abs(dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  return Vector3Utils.normalize(Vector3Utils.cross(dir, fallbackRef));
}

function drawBoneSegment(
  dimension: Dimension,
  start: Vector3,
  end: Vector3,
  viewDir: Vector3,
  color: WireColor,
  rotateKnobs90: boolean,
): void {
  const diff = Vector3Utils.subtract(end, start);
  const length = Vector3Utils.magnitude(diff);
  if (length < 0.25) return;

  const dir = Vector3Utils.scale(diff, 1 / length);
  // 骨同士の境目に隙間を開ける（短すぎる場合は割合で縮める）
  const inset = Math.min(BONE_SHAFT_INSET, length * 0.2);
  const shaftStart = Vector3Utils.add(start, Vector3Utils.scale(dir, inset));
  const shaftEnd = Vector3Utils.subtract(end, Vector3Utils.scale(dir, inset));

  LineRenderer.drawWire(dimension, {
    dimensionId: dimension.id,
    start: shaftEnd,
    end: shaftStart,
    color,
    style: BONE_WIRE_STYLE,
  });

  // 骨の両端に ω 状のこぶ（2粒）を配置する（真ん中の骨は軸周りに90°回転）
  const basePerp = computeKnobPerpendicular(dir, viewDir);
  const perp = rotateKnobs90 ? Vector3Utils.cross(dir, basePerp) : basePerp;
  const offset = Vector3Utils.scale(perp, BONE_KNOB_OFFSET);
  const colorMap = createBoneColorMap(color);
  const knobPositions = [
    Vector3Utils.add(shaftStart, offset),
    Vector3Utils.subtract(shaftStart, offset),
    Vector3Utils.add(shaftEnd, offset),
    Vector3Utils.subtract(shaftEnd, offset),
  ];
  for (const pos of knobPositions) {
    try {
      dimension.spawnParticle(BONE_WIRE_STYLE.particleId, pos, colorMap);
    } catch {}
  }
}

/**
 * 骨（A → J1 → J2 → 先端）を描画し、今動いている関節（支点 J_k）だけをハイライトします。
 */
export function renderBoneHookshot(
  player: Player,
  state: BoneHookshotState,
): void {
  if (!player.isValid) return;

  const points: Vector3[] = [state.anchor];
  if (state.deployedBones >= 2) points.push(state.j1);
  if (state.deployedBones >= 3) points.push(state.j2);
  points.push(state.tip);

  let viewDir: Vector3;
  try {
    viewDir = player.getViewDirection();
  } catch {
    viewDir = { x: 0, y: 0, z: 1 };
  }

  for (let i = 0; i < points.length - 1; i++) {
    const color = isBoneGray(state, i) ? BONE_FREE_COLOR : BONE_LOCKED_COLOR;
    drawBoneSegment(
      player.dimension,
      points[i],
      points[i + 1],
      viewDir,
      color,
      i % 2 === 1,
    );
  }

  const pivot =
    state.lockCount === 3
      ? getJointPosition(state, getNextLockedJoint(state))
      : getBonePivot(state);
  if (pivot) {
    try {
      player.dimension.spawnParticle(BONE_CONFIG.highlightParticleId, pivot);
    } catch {}
  }
}

/**
 * HUD表示用テキストを整形します。
 */
export function formatBoneHudText(
  _player: Player,
  state: BoneHookshotState,
  _distance: number,
): string {
  if (state.isDeploying) {
    return `[展開 ${state.deployedBones}/${BONE_COUNT}] ${state.chord.toFixed(1)}m`;
  }
  if (state.lockCount === 3) {
    if (state.rotateStage >= 3) {
      return `[完全固定 完了:解除待ち] ${state.chord.toFixed(1)}m`;
    }
    const nextLabel = formatJointLabel(getNextLockedJoint(state));
    return `[完全固定 ${state.rotateStage}/3 次:${nextLabel}] ${state.chord.toFixed(1)}m`;
  }
  return `[固定 ${state.lockCount}] ${state.chord.toFixed(1)}m`;
}
