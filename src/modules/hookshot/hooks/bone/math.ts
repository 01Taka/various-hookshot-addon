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
  BONE_PHYSICS_CONFIG,
  BONE_SEG1_LEN,
  BONE_SEG2_LEN,
  BONE_SEG3_LEN,
  BONE_TOTAL_LEN,
} from "./config";
import { BoneHookshotState, BoneJoints, BoneMode } from "./type";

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
  if (state.mode === "z") {
    return computeStage0ZJoints(playerPos, anchorPos, state.bendPlaneNormal);
  }

  if (state.rodStage === 0) {
    return computeStage0UJoints(
      playerPos,
      anchorPos,
      state.bendPlaneNormal,
      state.uBendSign,
    );
  }

  if (state.rodStage === 1) {
    return computeStage1Joints(playerPos, anchorPos, state);
  }

  return computeStage2Or3Joints(playerPos, anchorPos, state);
}

function computeStage0ZJoints(
  playerPos: Vector3,
  anchorPos: Vector3,
  planeNormal: Vector3,
): BoneJoints {
  const { dir: toPlayer, distance } = getDirectionAndDistance(
    anchorPos,
    playerPos,
  );
  const axis = distance > EPSILON ? toPlayer : { x: 0, y: 1, z: 0 };
  const perp = getPlanePerpDirection(axis, planeNormal);

  const cosTheta = clamp(distance / BONE_TOTAL_LEN, 0, 1);
  const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));

  const j1 = Vector3Utils.add(
    anchorPos,
    Vector3Utils.add(
      Vector3Utils.scale(axis, BONE_SEG1_LEN * cosTheta),
      Vector3Utils.scale(perp, BONE_SEG1_LEN * sinTheta),
    ),
  );

  const j2 = Vector3Utils.add(
    j1,
    Vector3Utils.add(
      Vector3Utils.scale(axis, BONE_SEG2_LEN * cosTheta),
      Vector3Utils.scale(perp, -BONE_SEG2_LEN * sinTheta),
    ),
  );

  return { p: playerPos, j2, j1, a: anchorPos };
}

function computeStage0UJoints(
  playerPos: Vector3,
  anchorPos: Vector3,
  planeNormal: Vector3,
  bendSign: 1 | -1,
): BoneJoints {
  const { dir: toPlayer, distance } = getDirectionAndDistance(
    anchorPos,
    playerPos,
  );
  const axis = distance > EPSILON ? toPlayer : { x: 0, y: 1, z: 0 };
  const perp = getPlanePerpDirection(axis, planeNormal);

  const clampedDist = clamp(distance, 0, BONE_TOTAL_LEN);
  const cosAlpha = clamp(
    (clampedDist - BONE_SEG2_LEN) / (BONE_SEG1_LEN + BONE_SEG3_LEN),
    -1,
    1,
  );
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  const halfDelta = (clampedDist - BONE_SEG2_LEN) * 0.5;
  const heightOffset = Vector3Utils.scale(
    perp,
    bendSign * BONE_SEG1_LEN * sinAlpha,
  );

  const j1 = Vector3Utils.add(
    anchorPos,
    Vector3Utils.add(Vector3Utils.scale(axis, halfDelta), heightOffset),
  );
  const j2 = Vector3Utils.add(
    j1,
    Vector3Utils.scale(axis, BONE_SEG2_LEN),
  );

  return { p: playerPos, j2, j1, a: anchorPos };
}

function computeStage1Joints(
  playerPos: Vector3,
  anchorPos: Vector3,
  state: BoneHookshotState,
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

  const j1 = Vector3Utils.add(anchorPos, Vector3Utils.scale(u1, BONE_SEG1_LEN));
  const { dir: j1ToP, distance: d1 } = getDirectionAndDistance(j1, playerPos);
  const axis = d1 > EPSILON ? j1ToP : u1;

  const clampedD1 = clamp(
    d1,
    Math.abs(BONE_SEG2_LEN - BONE_SEG3_LEN),
    BONE_SEG2_LEN + BONE_SEG3_LEN,
  );
  const cosBeta = clamp(
    (BONE_SEG2_LEN * BONE_SEG2_LEN +
      clampedD1 * clampedD1 -
      BONE_SEG3_LEN * BONE_SEG3_LEN) /
      (2 * BONE_SEG2_LEN * clampedD1),
    -1,
    1,
  );
  const sinBeta = Math.sqrt(Math.max(0, 1 - cosBeta * cosBeta));

  // 2・3本目の膨らむ向きは、1本目の向き u1（または既存の平面法線）から決定
  const u1Perp = Vector3Utils.subtract(
    u1,
    Vector3Utils.scale(axis, Vector3Utils.dot(u1, axis)),
  );
  let bendDir: Vector3;
  if (Vector3Utils.magnitude(u1Perp) > 0.05) {
    bendDir = Vector3Utils.normalize(u1Perp);
  } else {
    bendDir = getPlanePerpDirection(axis, state.bendPlaneNormal);
  }

  const j2 = Vector3Utils.add(
    j1,
    Vector3Utils.add(
      Vector3Utils.scale(axis, BONE_SEG2_LEN * cosBeta),
      Vector3Utils.scale(bendDir, BONE_SEG2_LEN * sinBeta),
    ),
  );

  return { p: playerPos, j2, j1, a: anchorPos };
}

function computeStage2Or3Joints(
  playerPos: Vector3,
  anchorPos: Vector3,
  state: BoneHookshotState,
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
  const j1 = Vector3Utils.add(anchorPos, Vector3Utils.scale(u1, BONE_SEG1_LEN));

  const u2 =
    state.j2Direction ??
    projectOntoPlane(
      Vector3Utils.subtract(playerPos, j1),
      wallNormal,
      u1,
    );
  const j2 = Vector3Utils.add(j1, Vector3Utils.scale(u2, BONE_SEG2_LEN));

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

  const wallNormal = state.normal;
  const tol = BONE_PHYSICS_CONFIG.wallPlaneTolerance;
  const fallbackOnPlane = getFallbackPerpendicular(wallNormal);

  if (state.rodStage === 0) {
    const joints = computeStage0UJoints(
      playerPos,
      anchorPos,
      state.bendPlaneNormal,
      state.uBendSign,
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
    // 1本目の向きを着弾平面上のプレイヤー方向へ追従させる
    state.j1Direction = projectOntoPlane(
      Vector3Utils.subtract(playerPos, anchorPos),
      wallNormal,
      state.j1Direction ?? fallbackOnPlane,
    );
    const joints = computeStage1Joints(playerPos, anchorPos, state);

    // 段階2への遷移チェック（J2が着弾平面にめり込んだか）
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

    // 段階0への空中復帰チェック（プレイヤーとJ1の距離が十分大きく、通常の等脚台形が壁を貫通しないか）
    const pHeight = Vector3Utils.dot(
      Vector3Utils.subtract(playerPos, anchorPos),
      wallNormal,
    );
    if (pHeight > 1.5) {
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
      Vector3Utils.scale(state.j1Direction ?? fallbackOnPlane, BONE_SEG1_LEN),
    );
    state.j2Direction = projectOntoPlane(
      Vector3Utils.subtract(playerPos, j1),
      wallNormal,
      state.j1Direction ?? fallbackOnPlane,
    );
    const j2 = Vector3Utils.add(
      j1,
      Vector3Utils.scale(state.j2Direction, BONE_SEG2_LEN),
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
    if (pHeight > tol && d2 > BONE_SEG3_LEN + tol) {
      state.rodStage = 1;
      state.j2Direction = undefined;
    }
    return;
  }

  // 段階3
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

/**
 * 段階1（壁沿い3D）から段階0（空中）へ復帰する際のモード判定（コの字 or ジグザグ閾値でZ字）。
 */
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
 * 1本目(A->J1)と3本目(J2->P)の P-A 軸に垂直な張り出し成分の内積（-1: 完全ジグザグZ, +1: 同方向コの字）を算出します。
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

  // コの字は A->J1 が外向き、J2->P が内向きなので、内積の符号を反転して比較する
  const len1 = Vector3Utils.magnitude(perp1);
  const len3 = Vector3Utils.magnitude(perp3);
  if (len1 < EPSILON || len3 < EPSILON) return 1;

  const n1 = Vector3Utils.scale(perp1, 1 / len1);
  const n3 = Vector3Utils.scale(perp3, -1 / len3);
  return Vector3Utils.dot(n1, n3);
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

  if (state.mode === "z") {
    return calculateZImpulse(
      player,
      predictedVel,
      toAnchor,
      distance,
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
    input,
    baumgarteFactor,
  );
}

function calculateZImpulse(
  player: Player,
  predictedVel: Vector3,
  toAnchor: Vector3,
  distance: number,
  input: BoneInputState,
  baumgarteFactor: number,
): Vector3 {
  let targetVel = { ...predictedVel };
  let modified = false;
  const ratio = distance / BONE_TOTAL_LEN;
  const fromAnchor = Vector3Utils.scale(toAnchor, -1);

  // 伸び切り剛体スイング拘束 (d >= 80m)
  if (distance >= BONE_TOTAL_LEN) {
    const excess = distance - BONE_TOTAL_LEN;
    targetVel = clampOutwardVelocity(
      targetVel,
      fromAnchor,
      -excess * baumgarteFactor,
    );
    modified = true;
  }

  // 反発カーブ計算
  if (input.jumpPressed && ratio < BONE_PHYSICS_CONFIG.zJumpTargetRatio) {
    const deficit =
      (BONE_PHYSICS_CONFIG.zJumpTargetRatio - ratio) * BONE_TOTAL_LEN;
    const push = Math.min(
      BONE_PHYSICS_CONFIG.maxRepulsionSpeed,
      Math.pow(deficit / 10, 1.35) * BONE_PHYSICS_CONFIG.zJumpStiffness * 8,
    );
    targetVel = Vector3Utils.add(targetVel, Vector3Utils.scale(fromAnchor, push));
    modified = true;
  } else if (
    !input.sneakPressed &&
    ratio < BONE_PHYSICS_CONFIG.repulsionThresholdRatio
  ) {
    const deficit =
      (BONE_PHYSICS_CONFIG.repulsionThresholdRatio - ratio) * BONE_TOTAL_LEN;
    const push = Math.min(
      BONE_PHYSICS_CONFIG.maxRepulsionSpeed,
      Math.pow(deficit / 8, 1.5) * BONE_PHYSICS_CONFIG.reboundStiffness * 8,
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
  input: BoneInputState,
  baumgarteFactor: number,
): Vector3 {
  let targetVel = { ...predictedVel };
  let modified = false;
  const ratio = distance / BONE_TOTAL_LEN;
  const fromAnchor = Vector3Utils.scale(toAnchor, -1);

  if (distance >= BONE_TOTAL_LEN) {
    const excess = distance - BONE_TOTAL_LEN;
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
    // 溜めエネルギーを接線加速＋伸びきり開放へ変換（接続維持）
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
    // 一定の曲げる力＋急激な反発を無効化してエネルギー蓄積
    state.storedEnergy = Math.min(
      BONE_PHYSICS_CONFIG.uMaxStoredEnergy,
      state.storedEnergy + BONE_PHYSICS_CONFIG.uShiftChargeRate,
    );
    targetVel = Vector3Utils.add(targetVel, Vector3Utils.scale(toAnchor, 0.12));
    modified = true;
  } else {
    // 無入力：不感帯では少しずつ開きエネルギー減、閾値未満では急激な反発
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
      const deficit =
        (BONE_PHYSICS_CONFIG.repulsionThresholdRatio - ratio) * BONE_TOTAL_LEN;
      const push = Math.min(
        BONE_PHYSICS_CONFIG.maxRepulsionSpeed,
        Math.pow(deficit / 8, 1.5) * BONE_PHYSICS_CONFIG.reboundStiffness * 8,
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
  input: BoneInputState,
  baumgarteFactor: number,
): Vector3 {
  let targetVel = { ...predictedVel };
  let modified = false;

  const joints = computeBoneJoints(playerPos, anchorPos, state);
  const pivot = state.rodStage === 1 ? joints.j1 : joints.j2;
  const maxPivotDist =
    state.rodStage === 1 ? BONE_SEG2_LEN + BONE_SEG3_LEN : BONE_SEG3_LEN;
  const minPivotDist =
    state.rodStage === 1 ? Math.abs(BONE_SEG2_LEN - BONE_SEG3_LEN) : BONE_SEG3_LEN;

  const { dir: pivotToP, distance: pivotDist } = getDirectionAndDistance(
    pivot,
    playerPos,
  );

  // 支点基準の距離拘束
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

  // 段階3：壁面へのめり込み防止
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

  // ハイブリッド推力：2・3本目（または3本目）の回転力 ＋ ジグザグ度に応じた動径推力ブレンド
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
