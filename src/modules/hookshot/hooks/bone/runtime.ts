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
import { LineRenderer } from "../../../../core/render/line-renderer";
import { raycastBlockFromView } from "../../../../core";
import { WireColor } from "../../../../core/render/types";
import { BONE_WIRE_STYLE } from "../../../../core/render/wire-styles";
import { EPSILON } from "../../constants";
import { readHookInput } from "../../system/hook-input";
import {
  getPoleStressColor,
  markPoleSnap,
  recordPoleStress,
  tickPoleStress,
} from "../../system/pole-snap";
import { HookshotSystem } from "../../hookshot-system";
import { HookshotContext } from "../../types";
import {
  BONE_CONFIG,
  BONE_COUNT,
  BONE_ITEM_ID,
  BONE_MAX_DISTANCE,
  boneHookshotConfig,
} from "./config";
import {
  applyJointRotationStep,
  getJointPosition,
  layOutStraightBones,
  planLockedJointRotation,
  rotateFreeBones,
  rotatePointAroundJoint,
  signedAngleToPoint,
  trySetLockCount,
} from "./math";
import {
  BONE_HOOKSHOT_ID,
  BoneActiveRotation,
  BoneHookshotState,
} from "./type";

const AFTERIMAGE_BASE_TTL_TICKS = 7;
const AFTERIMAGE_FADE_TICKS = 4;

// 色W: ベースの色（根元・回転消費済み）、色A: 回転可能（暖かい琥珀寄りの骨色）、振り子中: 青灰
const BONE_COLOR_W: WireColor = { r: 0.94, g: 0.91, b: 0.8, a: 1.0 };
const BONE_COLOR_A: WireColor = { r: 0.92, g: 0.74, b: 0.38, a: 1.0 };
const BONE_PENDULUM_COLOR: WireColor = { r: 0.56, g: 0.68, b: 0.78, a: 1.0 };
const BONE_SHAFT_INSET = 0.5;
const BONE_KNOB_OFFSET = 0.19;
const BONE_KNOB_SIZE = 0.26;
const BONE_AFTERIMAGE_SIZE = 0.1;

function formatJointLabel(jointIndex: number): string {
  return jointIndex <= 0 ? "A" : `J${jointIndex}`;
}

function isTipOnlyStage(state: BoneHookshotState): boolean {
  return state.nextRotateJoint >= state.boneCount - 1;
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
 * 即着弾発射。距離に応じて 3 本または 4 本（40m 以上）を決定し、次の関節位置までの骨を展開します。
 */
export function handleBoneCustomShot(
  player: Player,
  ctx: HookshotContext,
): boolean {
  const hit = raycastBlockFromView(player, {
    maxDistance: BONE_MAX_DISTANCE,
    scanMissed: true,
  })?.hit;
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
  const boneCount = d >= BONE_CONFIG.fourBoneMinDistance ? 4 : BONE_COUNT;
  const boneLength = Math.max(d, BONE_CONFIG.minRange) / boneCount;
  // ちょうど関節の距離にいる場合は押し出さない（浮動小数の誤差を許容）
  const deployedBones = Math.min(
    boneCount,
    Math.max(1, Math.ceil(d / boneLength - 1e-3)),
  );
  const input = readInput(player);
  const needsDeploy =
    deployedBones < boneCount ||
    boneLength * deployedBones - d >= BONE_CONFIG.stuckGap;

  const state: BoneHookshotState = {
    hookshotId: BONE_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor,
    normal,
    currentLength: boneLength * deployedBones,
    jumpConsumed: input.jump,
    sneakConsumed: input.sneak,
    boneCount,
    boneLength,
    deployedBones,
    isDeploying: needsDeploy,
    lastDeployTick: system.currentTick,
    lastDistance: d,
    stuckTicks: 0,
    lockCount: boneCount,
    nextRotateJoint: 1,
    activeRotation: null,
    afterimages: [],
    nextJumpTick: 0,
    nextShiftTick: 0,
    joints: Array.from({ length: boneCount - 1 }, () => anchor),
    tip: anchor,
    chord: 0,
    // 着弾時に即展開した骨の分の音（1本目は下の発射音）を 2tick 間隔で鳴らし、
    // 残りは段階展開に合わせて鳴らす。合計は常に骨の本数ぶん。
    remainingDeploySounds: deployedBones - 1,
    nextDeploySoundBone: 2,
    nextDeploySoundTick:
      system.currentTick + BONE_CONFIG.instantDeploySoundIntervalTicks,
  };
  layOutStraightBones(state, directionFromAnchor(state, player.location).dir);
  markPoleSnap(player, state, BONE_CONFIG.snap);
  recordPoleStress(player, state, BONE_CONFIG.snap);

  ctx.setActiveState(player, state);
  ctx.playSound(
    player,
    BONE_CONFIG.deploySoundId,
    needsDeploy ? 1.15 : 1.1,
  );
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
  const points: Vector3[] = [
    state.anchor,
    ...state.joints.slice(0, state.deployedBones - 1),
    state.tip,
  ];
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
  // 展開中は発射時点の方向（現在の tip 方向）を維持し、直線的に伸ばす
  const { dir: deployDir } = directionFromAnchor(state, state.tip);
  const { distance } = directionFromAnchor(state, player.location);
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
    state.deployedBones < state.boneCount &&
    now - state.lastDeployTick >= BONE_CONFIG.deployIntervalTicks
  ) {
    state.deployedBones += 1;
    state.lastDeployTick = now;
    state.stuckTicks = 0;
    ctx.playSound(
      player,
      BONE_CONFIG.deploySoundId,
      1.0 + state.deployedBones * 0.1,
    );
  } else if (state.deployedBones >= state.boneCount && !unreached) {
    state.isDeploying = false;
  }

  layOutStraightBones(state, deployDir);
  return true;
}

/**
 * 回転を終えるとき、骨を回転軸周りに回し戻して（または少し進めて）プレイヤーの位置に合わせます。
 * 骨の長さ・関節角は保つので、先端はプレイヤーに最も近い円弧上の点に来ます。
 * 回した範囲（開始位置〜回し終えた位置 + 1 ステップ）の外へは動かしません。
 */
function alignRotationToPlayer(
  state: BoneHookshotState,
  rot: BoneActiveRotation,
  playerLocation: Vector3,
): void {
  const angle = signedAngleToPoint(
    state,
    rot.jointIndex,
    rot.axis,
    playerLocation,
  );
  if (angle === null) return;
  const clamped = Math.max(-rot.appliedAngle, Math.min(rot.anglePerTick, angle));
  applyJointRotationStep(state, rot.jointIndex, rot.axis, clamped);
}

/** 回転を終え、骨をプレイヤーの位置に合わせます */
function finishActiveRotation(
  state: BoneHookshotState,
  playerLocation: Vector3,
): void {
  const rot = state.activeRotation;
  if (!rot) return;
  alignRotationToPlayer(state, rot, playerLocation);
  state.activeRotation = null;
}

/** 入力で回転を打ち切るとき：残りの回転を適用してから、プレイヤーの位置に合わせる */
function flushActiveRotation(
  state: BoneHookshotState,
  playerLocation: Vector3,
): void {
  const rot = state.activeRotation;
  if (!rot) return;
  const remainingAngle = rot.anglePerTick * rot.remainingTicks;
  applyJointRotationStep(state, rot.jointIndex, rot.axis, remainingAngle);
  rot.appliedAngle += remainingAngle;
  rot.remainingTicks = 0;
  finishActiveRotation(state, playerLocation);
}

/**
 * 回転中にプレイヤーがブロックなどに阻まれて骨についていけていないかを判定します。
 * - 先端の予測位置からの距離が rotateBlockMaxGap 以上 → 即停止
 * - 期待した移動量に対する進みの割合が rotateBlockProgressRatio 未満の tick が
 *   rotateBlockTicks 続いた → 停止
 */
function isRotationBlocked(
  rot: BoneActiveRotation,
  playerLocation: Vector3,
): boolean {
  if (rot.stepsDone <= BONE_CONFIG.rotateBlockGraceTicks) return false;

  const gap = Vector3Utils.distance(playerLocation, rot.nextTip);
  if (gap >= BONE_CONFIG.rotateBlockMaxGap) return true;

  const expectedSq = Vector3Utils.dot(rot.expectedStep, rot.expectedStep);
  if (expectedSq < EPSILON) return false;
  const actual = Vector3Utils.subtract(playerLocation, rot.lastPlayerPos);
  const progress = Vector3Utils.dot(actual, rot.expectedStep) / expectedSq;
  if (progress < BONE_CONFIG.rotateBlockProgressRatio) {
    rot.lowProgressTicks += 1;
  } else {
    rot.lowProgressTicks = 0;
  }
  return rot.lowProgressTicks >= BONE_CONFIG.rotateBlockTicks;
}

function startLockedRotation(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
  jointIndex: number,
  soundPitch: number,
): void {
  flushActiveRotation(state, player.location);
  const plan = planLockedJointRotation(
    state,
    jointIndex,
    player.getViewDirection(),
    BONE_CONFIG.lockedRotateDistance,
    BONE_CONFIG.lockedRotateMaxAngleRad,
    BONE_CONFIG.lockedRotateDurationTicks,
  );
  if (plan) {
    plan.lastPlayerPos = player.location;
    state.activeRotation = plan;
  }
  ctx.playSound(player, BONE_CONFIG.lockSoundId, soundPitch);
}

/**
 * 回転を 1 tick 進めます。全ステップを終えた次の tick（プレイヤーが先端に着いた頃）、
 * またはプレイヤーが阻まれたときに回転を終え、骨をプレイヤーの位置に合わせます。
 * 阻まれて止めた場合も nextRotateJoint は開始時に進めたまま（次の関節へ）にします。
 */
function stepActiveRotation(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): void {
  const rot = state.activeRotation;
  if (!rot) return;
  const playerLocation = player.location;

  if (rot.remainingTicks <= 0) {
    finishActiveRotation(state, playerLocation);
    return;
  }
  if (isRotationBlocked(rot, playerLocation)) {
    finishActiveRotation(state, playerLocation);
    ctx.playSound(player, BONE_CONFIG.lockSoundId, 0.7);
    return;
  }

  const elapsedTicks = Math.max(
    0,
    BONE_CONFIG.lockedRotateDurationTicks - rot.remainingTicks,
  );
  const firstTtl = AFTERIMAGE_BASE_TTL_TICKS + elapsedTicks * 2;
  const halfAngle = rot.anglePerTick * 0.5;
  const arcPointIndex = rot.jointIndex + 1;

  state.afterimages.push({
    pos: getJointPosition(state, arcPointIndex),
    ttl: firstTtl,
  });
  applyJointRotationStep(state, rot.jointIndex, rot.axis, halfAngle);
  state.afterimages.push({
    pos: getJointPosition(state, arcPointIndex),
    ttl: firstTtl + 1,
  });
  applyJointRotationStep(
    state,
    rot.jointIndex,
    rot.axis,
    rot.anglePerTick - halfAngle,
  );

  rot.appliedAngle += rot.anglePerTick;
  rot.stepsDone += 1;
  rot.remainingTicks -= 1;
  rot.lastPlayerPos = playerLocation;
  rot.nextTip =
    rot.remainingTicks > 0
      ? rotatePointAroundJoint(
          state,
          rot.jointIndex,
          rot.axis,
          rot.anglePerTick,
          state.tip,
        )
      : state.tip;
  rot.expectedStep = Vector3Utils.subtract(rot.nextTip, state.tip);
}

function tickAfterimages(state: BoneHookshotState): void {
  if (state.afterimages.length === 0) return;
  for (const item of state.afterimages) {
    item.ttl -= 1;
  }
  state.afterimages = state.afterimages.filter((item) => item.ttl > 0);
}

function unlockToJoint(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
  targetLockCount: number,
  soundPitch: number,
): void {
  flushActiveRotation(state, player.location);
  if (!trySetLockCount(state, targetLockCount)) {
    const pivot = getJointPosition(state, targetLockCount);
    state.chord = Math.max(
      BONE_CONFIG.minChord,
      Vector3Utils.distance(pivot, state.tip),
    );
    state.lockCount = targetLockCount;
  }
  ctx.playSound(player, BONE_CONFIG.unlockSoundId, soundPitch);
}

export function isBoneFullyLocked(state: BoneHookshotState): boolean {
  return state.lockCount >= state.boneCount;
}

export function unlockBoneToPendulum(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): void {
  resetToWholePendulum(player, state, ctx, system.currentTick);
  ctx.setActiveState(player, state);
}

function resetToWholePendulum(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
  now: number,
): void {
  unlockToJoint(player, state, ctx, 1, 1.0);
  state.nextRotateJoint = 1;
  state.nextShiftTick = now + BONE_CONFIG.shiftCooldownTicks;
  state.nextJumpTick = now + BONE_CONFIG.shiftToJumpCooldownTicks;
}

function triggerJointRotation(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
  now: number,
  jointIndex: number,
): void {
  state.lockCount = state.boneCount;
  state.nextRotateJoint = Math.min(jointIndex + 1, state.boneCount - 1);
  state.nextJumpTick = now + BONE_CONFIG.jumpCooldownTicks;
  startLockedRotation(
    player,
    state,
    ctx,
    jointIndex,
    1.2 + jointIndex * 0.08,
  );
}

/**
 * Jump / Shift の押下（立ち上がり）で振り子・固定・回転・先端振り子を切り替えます。
 * 設置中は入力を受け付けません（押しっぱなしは設置後に発火しない）。
 */
function handleLockInput(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): void {
  const input = readHookInput(
    player,
    boneHookshotConfig,
    state.slotIndex,
  );
  const jumpEdge = input.jump && !state.jumpConsumed;
  const sneakEdge = input.sneak && !state.sneakConsumed;
  state.jumpConsumed = input.jump;
  state.sneakConsumed = input.sneak;

  if (state.isDeploying) return;

  const now = system.currentTick;
  const canJump = jumpEdge && now >= state.nextJumpTick;
  const canShift = sneakEdge && now >= state.nextShiftTick;
  const tipJoint = state.boneCount - 1;

  if (state.lockCount >= state.boneCount) {
    if (canShift) {
      if (isTipOnlyStage(state)) {
        unlockToJoint(player, state, ctx, tipJoint, 1.15);
      } else {
        resetToWholePendulum(player, state, ctx, now);
      }
    } else if (canJump) {
      triggerJointRotation(player, state, ctx, now, state.nextRotateJoint);
    }
    return;
  }

  if (canJump) {
    // 先端だけの振り子状態から Jump を押したら、固定に戻ると同時に先端を回転させる
    if (state.lockCount === tipJoint && isTipOnlyStage(state)) {
      triggerJointRotation(player, state, ctx, now, tipJoint);
      return;
    }

    const nextLock = state.lockCount + 1;
    if (trySetLockCount(state, nextLock)) {
      state.nextJumpTick = now + BONE_CONFIG.jumpCooldownTicks;
      if (nextLock >= state.boneCount) {
        state.nextRotateJoint = 1;
      }
      ctx.playSound(player, BONE_CONFIG.lockSoundId, 1.0 + nextLock * 0.15);
    }
  } else if (canShift && state.lockCount > 1) {
    resetToWholePendulum(player, state, ctx, now);
  }
}

/**
 * 毎Tick更新：残像減衰、設置進行、入力処理、回転または自由剛体回転。
 */
export function handleBoneTick(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): boolean | void {
  tickPoleStress(player, state, BONE_CONFIG.snap, ctx);

  if (
    state.remainingDeploySounds &&
    state.remainingDeploySounds > 0 &&
    system.currentTick >= (state.nextDeploySoundTick ?? 0)
  ) {
    const bone = state.nextDeploySoundBone ?? 2;
    ctx.playSound(player, BONE_CONFIG.deploySoundId, 1.0 + bone * 0.1);
    state.nextDeploySoundBone = bone + 1;
    state.remainingDeploySounds -= 1;
    state.nextDeploySoundTick =
      system.currentTick + BONE_CONFIG.instantDeploySoundIntervalTicks;
  }

  if (state.isDeploying && !updateDeploying(player, state, ctx)) {
    return false;
  }

  tickAfterimages(state);
  handleLockInput(player, state, ctx);

  if (!state.isDeploying) {
    if (state.lockCount >= state.boneCount) {
      stepActiveRotation(player, state, ctx);
    } else {
      rotateFreeBones(state, player.location);
    }
  }
  state.currentLength = state.chord;

  ctx.setActiveState(player, state);
  return true;
}

function getBoneColor(state: BoneHookshotState, boneIndex: number): WireColor {
  if (state.lockCount < state.boneCount) {
    return boneIndex >= state.lockCount ? BONE_PENDULUM_COLOR : BONE_COLOR_W;
  }
  // 固定・回転状態: 根元(0)は常にW、先端は常に回転できるのでA、中間は回転が残っていればA・消費済みならW
  if (boneIndex === 0) return BONE_COLOR_W;
  if (boneIndex === state.boneCount - 1) return BONE_COLOR_A;
  return boneIndex < state.nextRotateJoint ? BONE_COLOR_W : BONE_COLOR_A;
}

function createBoneMolangMap(color: WireColor, size?: number): MolangVariableMap {
  const map = new MolangVariableMap();
  map.setFloat("variable.color_r", color.r);
  map.setFloat("variable.color_g", color.g);
  map.setFloat("variable.color_b", color.b);
  map.setFloat("variable.color_a", color.a);
  if (size !== undefined) {
    map.setFloat("variable.wire_size", size);
  }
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

  // 骨の両端に ω 状のこぶ（2粒・大きめ）を配置する（偶数・奇数本目で 90° 交互回転）
  const basePerp = computeKnobPerpendicular(dir, viewDir);
  const perp = rotateKnobs90 ? Vector3Utils.cross(dir, basePerp) : basePerp;
  const offset = Vector3Utils.scale(perp, BONE_KNOB_OFFSET);
  const knobMap = createBoneMolangMap(color, BONE_KNOB_SIZE);
  const knobPositions = [
    Vector3Utils.add(shaftStart, offset),
    Vector3Utils.subtract(shaftStart, offset),
    Vector3Utils.add(shaftEnd, offset),
    Vector3Utils.subtract(shaftEnd, offset),
  ];
  for (const pos of knobPositions) {
    try {
      dimension.spawnParticle(BONE_WIRE_STYLE.particleId, pos, knobMap);
    } catch {}
  }
}

function renderAfterimages(
  dimension: Dimension,
  state: BoneHookshotState,
): void {
  for (const item of state.afterimages) {
    const fadeRatio = Math.min(1, item.ttl / AFTERIMAGE_FADE_TICKS);
    const map = createBoneMolangMap(
      { ...BONE_COLOR_W, a: 0.75 * fadeRatio },
      BONE_AFTERIMAGE_SIZE,
    );
    try {
      dimension.spawnParticle(BONE_WIRE_STYLE.particleId, item.pos, map);
    } catch {}
  }
}

/**
 * 骨（A → J1 → J2 (→ J3) → 先端）と回転円周の軌跡を描画します。
 */
export function renderBoneHookshot(
  player: Player,
  state: BoneHookshotState,
): void {
  if (!player.isValid) return;

  const points: Vector3[] = [
    state.anchor,
    ...state.joints.slice(0, state.deployedBones - 1),
    state.tip,
  ];

  let viewDir: Vector3;
  try {
    viewDir = player.getViewDirection();
  } catch {
    viewDir = { x: 0, y: 0, z: 1 };
  }

  const stressColor = getPoleStressColor(state, BONE_CONFIG.snap);
  for (let i = 0; i < points.length - 1; i++) {
    const color = stressColor ?? getBoneColor(state, i);
    drawBoneSegment(
      player.dimension,
      points[i],
      points[i + 1],
      viewDir,
      color,
      i % 2 === 1,
    );
  }

  renderAfterimages(player.dimension, state);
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
    return `[展開 ${state.deployedBones}/${state.boneCount}] ${state.chord.toFixed(1)}m`;
  }
  if (state.lockCount >= state.boneCount) {
    const nextLabel = formatJointLabel(state.nextRotateJoint);
    const modeLabel = state.nextRotateJoint === 1 ? "固定状態" : "回転状態";
    return `[${modeLabel} 次:${nextLabel}] ${state.chord.toFixed(1)}m`;
  }
  if (state.lockCount <= 1) {
    return `[振り子] ${state.chord.toFixed(1)}m`;
  }
  if (state.lockCount === state.boneCount - 1 && isTipOnlyStage(state)) {
    return `[先端振り子] ${state.chord.toFixed(1)}m`;
  }
  return `[固定 ${state.lockCount}/${state.boneCount}] ${state.chord.toFixed(1)}m`;
}
