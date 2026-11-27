import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import { EPSILON, PLAYER_CHEST_HEIGHT_OFFSET } from "../../constants";
import {
  clampOutwardVelocity,
  convertTargetVelocityToImpulse,
  getDirectionAndDistance,
  predictTickPhysics,
} from "../../math/physics-utils";
import {
  BONE_MIN_TOTAL_LEN,
  BONE_PHYSICS_CONFIG,
  BONE_SEG1_RATIO,
  BONE_SEG2_RATIO,
  BONE_SEG3_RATIO,
} from "./config";
import {
  BoneHookshotState,
  BoneJoints,
  BoneMode,
  BoneSegmentLengths,
} from "./type";

export interface BoneInputState {
  jumpPressed: boolean;
  sneakPressed: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function safeNormalize(v: Vector3, fallback: Vector3): Vector3 {
  const len = Vector3Utils.magnitude(v);
  if (len < EPSILON) return fallback;
  return Vector3Utils.scale(v, 1 / len);
}

/**
 * 全長から 1:2:1 の各節長を算出します。
 */
export function getBoneSegmentLengths(totalLength: number): BoneSegmentLengths {
  const total = Math.max(BONE_MIN_TOTAL_LEN, totalLength);
  return {
    total,
    seg1: total * BONE_SEG1_RATIO,
    seg2: total * BONE_SEG2_RATIO,
    seg3: total * BONE_SEG3_RATIO,
  };
}

/**
 * プレイヤーの胸（ワイヤー接続）位置を取得します。
 */
export function getPlayerChestPosition(player: Player): Vector3 {
  const loc = player.location;
  return {
    x: loc.x,
    y: loc.y + PLAYER_CHEST_HEIGHT_OFFSET,
    z: loc.z,
  };
}

/**
 * 任意の軸ベクトルに垂直な安定フォールバックベクトルを返します。
 */
export function getFallbackPerpendicular(axis: Vector3): Vector3 {
  const ref: Vector3 =
    Math.abs(axis.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  return safeNormalize(Vector3Utils.cross(axis, ref), { x: 1, y: 0, z: 0 });
}

/**
 * 速度ベクトルとアンカー方向から Z字 / コの字 モードを決定します。
 * |動径速度| >= |接線速度| なら Z字（ほぼ静止時も Z字）、それ以外は コの字。
 */
export function determineBoneMode(
  velocity: Vector3,
  toAnchorDir: Vector3,
): BoneMode {
  const radialSpeed = Vector3Utils.dot(velocity, toAnchorDir);
  const radialVec = Vector3Utils.scale(toAnchorDir, radialSpeed);
  const tangentVec = Vector3Utils.subtract(velocity, radialVec);
  const tangentSpeed = Vector3Utils.magnitude(tangentVec);

  return Math.abs(radialSpeed) >= tangentSpeed ? "z" : "u";
}

/**
 * Z字モードの折れ曲がり平面法線（プレイヤー視点の右方向 × P-A軸）を算出します。
 */
export function computeZPlaneNormal(
  player: Player,
  toAnchorDir: Vector3,
): Vector3 {
  let view: Vector3;
  try {
    view = player.getViewDirection();
  } catch {
    view = { x: 0, y: 0, z: 1 };
  }

  const horizLen = Math.hypot(view.x, view.z);
  const right: Vector3 =
    horizLen > 0.01
      ? { x: -view.z / horizLen, y: 0, z: view.x / horizLen }
      : { x: 1, y: 0, z: 0 };

  const cross = Vector3Utils.cross(toAnchorDir, right);
  if (Vector3Utils.magnitude(cross) > 0.05) {
    return Vector3Utils.normalize(cross);
  }
  return getFallbackPerpendicular(toAnchorDir);
}

/**
 * コの字モードのロール角（折れ曲がり平面法線）を突入接線方向から算出します。
 */
export function computeUPlaneNormal(
  toAnchorDir: Vector3,
  velocity: Vector3,
  fallbackNormal?: Vector3,
): Vector3 {
  const radial = Vector3Utils.scale(
    toAnchorDir,
    Vector3Utils.dot(velocity, toAnchorDir),
  );
  const tangent = Vector3Utils.subtract(velocity, radial);
  const tangentLen = Vector3Utils.magnitude(tangent);

  if (tangentLen > 0.02) {
    const cross = Vector3Utils.cross(toAnchorDir, tangent);
    if (Vector3Utils.magnitude(cross) > EPSILON) {
      return Vector3Utils.normalize(cross);
    }
  }

  if (fallbackNormal) {
    const projected = Vector3Utils.subtract(
      fallbackNormal,
      Vector3Utils.scale(
        toAnchorDir,
        Vector3Utils.dot(fallbackNormal, toAnchorDir),
      ),
    );
    if (Vector3Utils.magnitude(projected) > 0.05) {
      return Vector3Utils.normalize(projected);
    }
  }

  return getFallbackPerpendicular(toAnchorDir);
}

/**
 * 平面法線と進行軸に直交する平面内の張り出し単位ベクトルを算出します。
 */
export function getPlanePerpDirection(
  axisDir: Vector3,
  planeNormal: Vector3,
): Vector3 {
  const cross = Vector3Utils.cross(planeNormal, axisDir);
  if (Vector3Utils.magnitude(cross) > EPSILON) {
    return Vector3Utils.normalize(cross);
  }
  return getFallbackPerpendicular(axisDir);
}

/**
 * ベクトルを着弾面の平面上（法線成分を除去）へ射影して正規化します。
 */
export function projectOntoPlane(
  vec: Vector3,
  planeNormal: Vector3,
  fallbackPerp: Vector3,
): Vector3 {
  const dot = Vector3Utils.dot(vec, planeNormal);
  const proj = Vector3Utils.subtract(vec, Vector3Utils.scale(planeNormal, dot));
  return safeNormalize(proj, fallbackPerp);
}

/**
 * コの字モード（段階0）のスイング反転に合わせて膨らむ向き符号を更新します。
 */
export function updateUBendSign(
  velocity: Vector3,
  toAnchorDir: Vector3,
  state: BoneHookshotState,
): void {
  const radial = Vector3Utils.scale(
    toAnchorDir,
    Vector3Utils.dot(velocity, toAnchorDir),
  );
  const tangent = Vector3Utils.subtract(velocity, radial);
  const tangentLen = Vector3Utils.magnitude(tangent);
  if (tangentLen < 0.04) return;

  const perp = getPlanePerpDirection(toAnchorDir, state.bendPlaneNormal);
  const proj = Vector3Utils.dot(tangent, perp);
  if (Math.abs(proj) > 0.03) {
    state.uBendSign = proj >= 0 ? 1 : -1;
  }
}

/**
 * 現在の状態・プレイヤー位置・アンカー位置から 3節（P, J2, J1, A）の座標を一意に計算します。
 */
export function computeBoneJoints(
  playerPos: Vector3,
  anchorPos: Vector3,
  state: BoneHookshotState,
): BoneJoints {
  const segs = getBoneSegmentLengths(state.totalLength);

  if (state.mode === "z") {
    return computeStage0ZJoints(
      playerPos,
      anchorPos,
      state.bendPlaneNormal,
      segs,
    );
  }

  if (state.rodStage === 0) {
    return computeStage0UJoints(
      playerPos,
      anchorPos,
      state.bendPlaneNormal,
      state.uBendSign,
      segs,
    );
  }

  if (state.rodStage === 1) {
    return computeStage1Joints(playerPos, anchorPos, state, segs);
  }

  return computeStage2Or3Joints(playerPos, anchorPos, state, segs);
}

function computeStage0ZJoints(
  playerPos: Vector3,
  anchorPos: Vector3,
  planeNormal: Vector3,
  segs: BoneSegmentLengths,
): BoneJoints {
  const { dir: toPlayer, distance } = getDirectionAndDistance(
    anchorPos,
    playerPos,
  );
  const axis = distance > EPSILON ? toPlayer : { x: 0, y: 1, z: 0 };
  const perp = getPlanePerpDirection(axis, planeNormal);

  const cosTheta = clamp(distance / segs.total, 0, 1);
  const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));

  const j1 = Vector3Utils.add(
    anchorPos,
    Vector3Utils.add(
      Vector3Utils.scale(axis, segs.seg1 * cosTheta),
      Vector3Utils.scale(perp, segs.seg1 * sinTheta),
    ),
  );

  const j2 = Vector3Utils.add(
    j1,
    Vector3Utils.add(
      Vector3Utils.scale(axis, segs.seg2 * cosTheta),
      Vector3Utils.scale(perp, -segs.seg2 * sinTheta),
    ),
  );

  return { p: playerPos, j2, j1, a: anchorPos };
}

function computeStage0UJoints(
  playerPos: Vector3,
  anchorPos: Vector3,
  planeNormal: Vector3,
  bendSign: 1 | -1,
  segs: BoneSegmentLengths,
): BoneJoints {
  const { dir: toPlayer, distance } = getDirectionAndDistance(
    anchorPos,
    playerPos,
  );
  const axis = distance > EPSILON ? toPlayer : { x: 0, y: 1, z: 0 };
  const perp = getPlanePerpDirection(axis, planeNormal);

  const clampedDist = clamp(distance, 0, segs.total);
  const cosAlpha = clamp(
    (clampedDist - segs.seg2) / (segs.seg1 + segs.seg3),
    -1,
    1,
  );
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  const halfDelta = (clampedDist - segs.seg2) * 0.5;
  const heightOffset = Vector3Utils.scale(perp, bendSign * segs.seg1 * sinAlpha);

  const j1 = Vector3Utils.add(
    anchorPos,
    Vector3Utils.add(Vector3Utils.scale(axis, halfDelta), heightOffset),
  );
  const j2 = Vector3Utils.add(j1, Vector3Utils.scale(axis, segs.seg2));

  return { p: playerPos, j2, j1, a: anchorPos };
}

function computeStage1Joints(
  playerPos: Vector3,
  anchorPos: Vector3,
  state: BoneHookshotState,
  segs: BoneSegmentLengths,
): BoneJoints {
  const wallNormal = state.normal ?? { x: 0, y: 1, z: 0 };
  const fallbackOnPlane = getFallbackPerpendicular(wallNormal);
  const u1 =
    state.j1Direction ??
    projectOntoPlane(
      Vector3Utils.subtract(playerPos, anchorPos),
      wallNormal,
      fallbackOnPlane,
    );

  const j1 = Vector3Utils.add(anchorPos, Vector3Utils.scale(u1, segs.seg1));
  const { dir: j1ToP, distance: d1 } = getDirectionAndDistance(j1, playerPos);
  const axis = d1 > EPSILON ? j1ToP : u1;

  const clampedD1 = clamp(
    d1,
    Math.abs(segs.seg2 - segs.seg3),
    segs.seg2 + segs.seg3,
  );
  const cosBeta = clamp(
    (segs.seg2 * segs.seg2 +
      clampedD1 * clampedD1 -
      segs.seg3 * segs.seg3) /
      (2 * segs.seg2 * clampedD1),
    -1,
    1,
  );
  const sinBeta = Math.sqrt(Math.max(0, 1 - cosBeta * cosBeta));

  const u1Perp = Vector3Utils.subtract(
    u1,
    Vector3Utils.scale(axis, Vector3Utils.dot(u1, axis)),
  );
  const bendDir =
    Vector3Utils.magnitude(u1Perp) > 0.05
      ? Vector3Utils.normalize(u1Perp)
      : getPlanePerpDirection(axis, state.bendPlaneNormal);

  const j2 = Vector3Utils.add(
    j1,
    Vector3Utils.add(
      Vector3Utils.scale(axis, segs.seg2 * cosBeta),
      Vector3Utils.scale(bendDir, segs.seg2 * sinBeta),
    ),
  );

  return { p: playerPos, j2, j1, a: anchorPos };
}

function computeStage2Or3Joints(
  playerPos: Vector3,
  anchorPos: Vector3,
  state: BoneHookshotState,
  segs: BoneSegmentLengths,
): BoneJoints {
  const wallNormal = state.normal ?? { x: 0, y: 1, z: 0 };
  const fallbackOnPlane = getFallbackPerpendicular(wallNormal);
  const u1 =
    state.j1Direction ??
    projectOntoPlane(
      Vector3Utils.subtract(playerPos, anchorPos),
      wallNormal,
      fallbackOnPlane,
    );
  const j1 = Vector3Utils.add(anchorPos, Vector3Utils.scale(u1, segs.seg1));

  const u2 =
    state.j2Direction ??
    projectOntoPlane(Vector3Utils.subtract(playerPos, j1), wallNormal, u1);
  const j2 = Vector3Utils.add(j1, Vector3Utils.scale(u2, segs.seg2));

  return { p: playerPos, j2, j1, a: anchorPos };
}

/**
 * コの字モードの段階的ロッドスタック状態（段階0〜3）を更新します。
 */
export function updateRodStackStage(
  playerPos: Vector3,
  anchorPos: Vector3,
  state: BoneHookshotState,
): void {
  if (state.mode !== "u" || !state.normal) return;

  const segs = getBoneSegmentLengths(state.totalLength);
  const wallNormal = state.normal;
  const tol = BONE_PHYSICS_CONFIG.wallPlaneTolerance;
  const fallbackOnPlane = getFallbackPerpendicular(wallNormal);

  if (state.rodStage === 0) {
    const joints = computeStage0UJoints(
      playerPos,
      anchorPos,
      state.bendPlaneNormal,
      state.uBendSign,
      segs,
    );
    const j1Height = Vector3Utils.dot(
      Vector3Utils.subtract(joints.j1, anchorPos),
      wallNormal,
    );
    if (j1Height < -tol) {
      state.rodStage = 1;
      state.j1Direction = projectOntoPlane(
        Vector3Utils.subtract(joints.j1, anchorPos),
        wallNormal,
        fallbackOnPlane,
      );
    }
    return;
  }

  if (state.rodStage === 1) {
    state.j1Direction = projectOntoPlane(
      Vector3Utils.subtract(playerPos, anchorPos),
      wallNormal,
      state.j1Direction ?? fallbackOnPlane,
    );
    const joints = computeStage1Joints(playerPos, anchorPos, state, segs);

    const j2Height = Vector3Utils.dot(
      Vector3Utils.subtract(joints.j2, anchorPos),
      wallNormal,
    );
    if (j2Height < -tol) {
      state.rodStage = 2;
      state.j2Direction = projectOntoPlane(
        Vector3Utils.subtract(joints.j2, joints.j1),
        wallNormal,
        state.j1Direction,
      );
      return;
    }

    const pHeight = Vector3Utils.dot(
      Vector3Utils.subtract(playerPos, anchorPos),
      wallNormal,
    );
    if (pHeight > 1.0) {
      const candidatePlane = computePlaneFromThreePoints(
        anchorPos,
        joints.j1,
        playerPos,
        state.bendPlaneNormal,
      );
      const testJoints = computeStage0UJoints(
        playerPos,
        anchorPos,
        candidatePlane,
        state.uBendSign,
        segs,
      );
      const testJ1Height = Vector3Utils.dot(
        Vector3Utils.subtract(testJoints.j1, anchorPos),
        wallNormal,
      );
      if (testJ1Height >= tol) {
        restoreFromWallToAir(playerPos, anchorPos, joints, candidatePlane, state);
      }
    }
    return;
  }

  if (state.rodStage === 2) {
    const j1 = Vector3Utils.add(
      anchorPos,
      Vector3Utils.scale(state.j1Direction ?? fallbackOnPlane, segs.seg1),
    );
    state.j2Direction = projectOntoPlane(
      Vector3Utils.subtract(playerPos, j1),
      wallNormal,
      state.j1Direction ?? fallbackOnPlane,
    );
    const j2 = Vector3Utils.add(
      j1,
      Vector3Utils.scale(state.j2Direction, segs.seg2),
    );
    const pHeight = Vector3Utils.dot(
      Vector3Utils.subtract(playerPos, anchorPos),
      wallNormal,
    );

    if (pHeight < -tol) {
      state.rodStage = 3;
      return;
    }

    const d2 = Vector3Utils.distance(j2, playerPos);
    if (pHeight > tol && d2 > segs.seg3 + tol) {
      state.rodStage = 1;
      state.j2Direction = undefined;
    }
    return;
  }

  const pHeight = Vector3Utils.dot(
    Vector3Utils.subtract(playerPos, anchorPos),
    wallNormal,
  );
  if (pHeight > tol) {
    state.rodStage = 2;
  }
}

function computePlaneFromThreePoints(
  a: Vector3,
  b: Vector3,
  c: Vector3,
  fallback: Vector3,
): Vector3 {
  const ab = Vector3Utils.subtract(b, a);
  const ac = Vector3Utils.subtract(c, a);
  const cross = Vector3Utils.cross(ac, ab);
  if (Vector3Utils.magnitude(cross) > EPSILON) {
    return Vector3Utils.normalize(cross);
  }
  return fallback;
}

function restoreFromWallToAir(
  playerPos: Vector3,
  anchorPos: Vector3,
  joints: BoneJoints,
  candidatePlane: Vector3,
  state: BoneHookshotState,
): void {
  state.rodStage = 0;
  state.j1Direction = undefined;
  state.j2Direction = undefined;
  state.bendPlaneNormal = candidatePlane;

  const zigzagDot = computeZigzagDot(playerPos, anchorPos, joints);
  if (zigzagDot < BONE_PHYSICS_CONFIG.zigzagRestoreThreshold) {
    state.mode = "z";
    state.storedEnergy = 0;
  } else {
    state.mode = "u";
  }
}

/**
 * 1本目(A->J1)と3本目(J2->P)の P-A 軸に垂直な張り出し成分の内積を算出します。
 */
export function computeZigzagDot(
  playerPos: Vector3,
  anchorPos: Vector3,
  joints: BoneJoints,
): number {
  const { dir: axis } = getDirectionAndDistance(anchorPos, playerPos);
  const seg1 = Vector3Utils.subtract(joints.j1, anchorPos);
  const seg3 = Vector3Utils.subtract(playerPos, joints.j2);

  const perp1 = Vector3Utils.subtract(
    seg1,
    Vector3Utils.scale(axis, Vector3Utils.dot(seg1, axis)),
  );
  const perp3 = Vector3Utils.subtract(
    seg3,
    Vector3Utils.scale(axis, Vector3Utils.dot(seg3, axis)),
  );

  const len1 = Vector3Utils.magnitude(perp1);
  const len3 = Vector3Utils.magnitude(perp3);
  if (len1 < EPSILON || len3 < EPSILON) return 1;

  const n1 = Vector3Utils.scale(perp1, 1 / len1);
  const n3 = Vector3Utils.scale(perp3, -1 / len3);
  return Vector3Utils.dot(n1, n3);
}

/**
 * 比率不足分に応じた急激な反発力（blocks/tick）を算出します。
 */
function computeRepulsionPush(
  ratioDeficit: number,
  stiffness: number,
  exponent: number,
): number {
  const normalizedDeficit = Math.max(0, ratioDeficit) * 8;
  return Math.min(
    BONE_PHYSICS_CONFIG.maxRepulsionSpeed,
    Math.pow(normalizedDeficit, exponent) * stiffness * 6,
  );
}

/**
 * 毎Tickの物理インパルスを計算します。
 */
export function calculateBoneImpulse(
  player: Player,
  state: BoneHookshotState,
  input: BoneInputState,
  baumgarteFactor: number = 0.2,
): Vector3 {
  const playerPos = getPlayerChestPosition(player);
  const anchorPos = state.anchor;
  const { dir: toAnchor, distance } = getDirectionAndDistance(
    playerPos,
    anchorPos,
  );
  const predictedVel = predictTickPhysics({ velocity: player.getVelocity() });
  const segs = getBoneSegmentLengths(state.totalLength);

  if (state.mode === "z") {
    return calculateZImpulse(
      player,
      predictedVel,
      toAnchor,
      distance,
      segs.total,
      input,
      baumgarteFactor,
    );
  }

  if (state.rodStage === 0) {
    return calculateUStage0Impulse(
      player,
      state,
      predictedVel,
      toAnchor,
      distance,
      segs.total,
      input,
      baumgarteFactor,
    );
  }

  return calculateUWallImpulse(
    player,
    state,
    playerPos,
    anchorPos,
    predictedVel,
    segs,
    input,
    baumgarteFactor,
  );
}

function calculateZImpulse(
  player: Player,
  predictedVel: Vector3,
  toAnchor: Vector3,
  distance: number,
  totalLength: number,
  input: BoneInputState,
  baumgarteFactor: number,
): Vector3 {
  let targetVel = { ...predictedVel };
  let modified = false;
  const ratio = distance / totalLength;
  const fromAnchor = Vector3Utils.scale(toAnchor, -1);

  if (distance >= totalLength) {
    const excess = distance - totalLength;
    targetVel = clampOutwardVelocity(
      targetVel,
      fromAnchor,
      -excess * baumgarteFactor,
    );
    modified = true;
  }

  if (input.jumpPressed && ratio < BONE_PHYSICS_CONFIG.zJumpTargetRatio) {
    const push = computeRepulsionPush(
      BONE_PHYSICS_CONFIG.zJumpTargetRatio - ratio,
      BONE_PHYSICS_CONFIG.zJumpStiffness,
      1.35,
    );
    targetVel = Vector3Utils.add(targetVel, Vector3Utils.scale(fromAnchor, push));
    modified = true;
  } else if (
    !input.sneakPressed &&
    ratio < BONE_PHYSICS_CONFIG.repulsionThresholdRatio
  ) {
    const push = computeRepulsionPush(
      BONE_PHYSICS_CONFIG.repulsionThresholdRatio - ratio,
      BONE_PHYSICS_CONFIG.reboundStiffness,
      1.5,
    );
    targetVel = Vector3Utils.add(targetVel, Vector3Utils.scale(fromAnchor, push));
    modified = true;
  }

  return convertTargetVelocityToImpulse(player, modified ? targetVel : null);
}

function calculateUStage0Impulse(
  player: Player,
  state: BoneHookshotState,
  predictedVel: Vector3,
  toAnchor: Vector3,
  distance: number,
  totalLength: number,
  input: BoneInputState,
  baumgarteFactor: number,
): Vector3 {
  let targetVel = { ...predictedVel };
  let modified = false;
  const ratio = distance / totalLength;
  const fromAnchor = Vector3Utils.scale(toAnchor, -1);

  if (distance >= totalLength) {
    const excess = distance - totalLength;
    targetVel = clampOutwardVelocity(
      targetVel,
      fromAnchor,
      -excess * baumgarteFactor,
    );
    modified = true;
  }

  const perp = getPlanePerpDirection(fromAnchor, state.bendPlaneNormal);
  const swingDir = Vector3Utils.scale(perp, state.uBendSign);

  if (input.jumpPressed && state.storedEnergy > 0.01) {
    const boost = state.storedEnergy * BONE_PHYSICS_CONFIG.uJumpTangentialBoost;
    const openPush = state.storedEnergy * BONE_PHYSICS_CONFIG.uJumpOpenBoost;
    targetVel = Vector3Utils.add(
      targetVel,
      Vector3Utils.add(
        Vector3Utils.scale(swingDir, boost),
        Vector3Utils.scale(fromAnchor, openPush),
      ),
    );
    state.storedEnergy = 0;
    modified = true;
  } else if (input.sneakPressed) {
    state.storedEnergy = Math.min(
      BONE_PHYSICS_CONFIG.uMaxStoredEnergy,
      state.storedEnergy + BONE_PHYSICS_CONFIG.uShiftChargeRate,
    );
    targetVel = Vector3Utils.add(targetVel, Vector3Utils.scale(toAnchor, 0.12));
    modified = true;
  } else {
    if (state.storedEnergy > 0) {
      state.storedEnergy = Math.max(
        0,
        state.storedEnergy - BONE_PHYSICS_CONFIG.uPassiveReleaseRate,
      );
      targetVel = Vector3Utils.add(
        targetVel,
        Vector3Utils.scale(fromAnchor, 0.06),
      );
      modified = true;
    }
    if (ratio < BONE_PHYSICS_CONFIG.repulsionThresholdRatio) {
      const push = computeRepulsionPush(
        BONE_PHYSICS_CONFIG.repulsionThresholdRatio - ratio,
        BONE_PHYSICS_CONFIG.reboundStiffness,
        1.5,
      );
      targetVel = Vector3Utils.add(
        targetVel,
        Vector3Utils.scale(fromAnchor, push),
      );
      modified = true;
    }
  }

  return convertTargetVelocityToImpulse(player, modified ? targetVel : null);
}

function calculateUWallImpulse(
  player: Player,
  state: BoneHookshotState,
  playerPos: Vector3,
  anchorPos: Vector3,
  predictedVel: Vector3,
  segs: BoneSegmentLengths,
  input: BoneInputState,
  baumgarteFactor: number,
): Vector3 {
  let targetVel = { ...predictedVel };
  let modified = false;

  const joints = computeBoneJoints(playerPos, anchorPos, state);
  const pivot = state.rodStage === 1 ? joints.j1 : joints.j2;
  const maxPivotDist =
    state.rodStage === 1 ? segs.seg2 + segs.seg3 : segs.seg3;
  const minPivotDist =
    state.rodStage === 1 ? Math.abs(segs.seg2 - segs.seg3) : segs.seg3;

  const { dir: pivotToP, distance: pivotDist } = getDirectionAndDistance(
    pivot,
    playerPos,
  );

  if (pivotDist >= maxPivotDist) {
    const excess = pivotDist - maxPivotDist;
    targetVel = clampOutwardVelocity(
      targetVel,
      pivotToP,
      -excess * baumgarteFactor,
    );
    modified = true;
  } else if (pivotDist < minPivotDist && pivotDist > EPSILON) {
    const deficit = minPivotDist - pivotDist;
    targetVel = clampOutwardVelocity(
      targetVel,
      Vector3Utils.scale(pivotToP, -1),
      -deficit * baumgarteFactor,
    );
    modified = true;
  }

  if (state.rodStage === 3 && state.normal) {
    const pHeight = Vector3Utils.dot(
      Vector3Utils.subtract(playerPos, anchorPos),
      state.normal,
    );
    if (pHeight < 0) {
      targetVel = clampOutwardVelocity(
        targetVel,
        Vector3Utils.scale(state.normal, -1),
        pHeight * baumgarteFactor,
      );
      modified = true;
    }
  }

  const baseDir =
    state.rodStage === 1
      ? (state.j1Direction ?? { x: 1, y: 0, z: 0 })
      : (state.j2Direction ?? { x: 1, y: 0, z: 0 });

  const zigzagDot = computeZigzagDot(playerPos, anchorPos, joints);
  const zigzagBlend = clamp(-zigzagDot, 0, 1);

  if (input.jumpPressed || input.sneakPressed) {
    const sign = input.jumpPressed ? 1 : -1;
    const torqueTarget = Vector3Utils.scale(
      baseDir,
      sign * BONE_PHYSICS_CONFIG.wallRodTorqueBoost,
    );
    const radialTarget = Vector3Utils.scale(
      pivotToP,
      sign * BONE_PHYSICS_CONFIG.wallRodTorqueBoost * 1.35,
    );

    const blended = Vector3Utils.add(
      Vector3Utils.scale(torqueTarget, 1 - zigzagBlend),
      Vector3Utils.scale(radialTarget, zigzagBlend),
    );
    targetVel = Vector3Utils.add(targetVel, blended);
    modified = true;
  }

  return convertTargetVelocityToImpulse(player, modified ? targetVel : null);
}
