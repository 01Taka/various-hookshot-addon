import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { EPSILON } from "../../constants";
import { BONE_CONFIG } from "./config";
import { BoneActiveRotation, BoneHookshotState } from "./type";

/**
 * 固定数 k に対応する支点 J_k を返します（k >= boneCount は支点なし）。
 */
export function getBonePivot(
  state: BoneHookshotState,
  lockCount: number = state.lockCount,
): Vector3 | null {
  if (lockCount === 0) return state.anchor;
  if (lockCount >= 1 && lockCount < state.boneCount) {
    return state.joints[lockCount - 1] ?? null;
  }
  return null;
}

/**
 * 関節インデックス（0: anchor, 1: J1, 2: J2, ...）の座標を返します。
 */
export function getJointPosition(
  state: BoneHookshotState,
  jointIndex: number,
): Vector3 {
  if (jointIndex <= 0) return state.anchor;
  return state.joints[jointIndex - 1] ?? state.tip;
}

/**
 * 単位ベクトル from を to へ近づける回転軸と角度 (rad) を計算します。
 */
function computeArcAxisAndAngle(
  from: Vector3,
  to: Vector3,
  maxAngleRad?: number,
  clampToFullAngle: boolean = true,
): { axis: Vector3; angle: number } | null {
  const rawCos = Math.max(-1, Math.min(1, Vector3Utils.dot(from, to)));
  let axis = Vector3Utils.cross(from, to);
  const rawSin = Vector3Utils.magnitude(axis);

  if (rawSin < EPSILON) {
    if (rawCos > 0) return null;
    // 真逆：from に垂直な任意の軸で回転
    const helper =
      Math.abs(from.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    axis = Vector3Utils.normalize(Vector3Utils.cross(from, helper));
    const angle =
      maxAngleRad !== undefined ? Math.min(Math.PI, maxAngleRad) : Math.PI;
    return { axis, angle };
  }

  axis = Vector3Utils.scale(axis, 1 / rawSin);
  const fullAngle = Math.acos(rawCos);
  const angle =
    maxAngleRad === undefined
      ? fullAngle
      : clampToFullAngle
        ? Math.min(fullAngle, maxAngleRad)
        : maxAngleRad;
  return angle > EPSILON ? { axis, angle } : null;
}

/**
 * Rodrigues の回転公式でベクトル v を単位軸 axis 周りに (cos, sin) 回転します。
 */
function rotateAroundAxis(
  v: Vector3,
  axis: Vector3,
  cos: number,
  sin: number,
): Vector3 {
  const kCrossV = Vector3Utils.cross(axis, v);
  const kDotV = Vector3Utils.dot(axis, v);
  return Vector3Utils.add(
    Vector3Utils.add(
      Vector3Utils.scale(v, cos),
      Vector3Utils.scale(kCrossV, sin),
    ),
    Vector3Utils.scale(axis, kDotV * (1 - cos)),
  );
}

/**
 * 単位ベクトル from を to へ重ねる最短回転（Rodrigues）を v に適用します。
 */
function rotateShortestArc(v: Vector3, from: Vector3, to: Vector3): Vector3 {
  const rot = computeArcAxisAndAngle(from, to);
  if (!rot) return v;
  return rotateAroundAxis(v, rot.axis, Math.cos(rot.angle), Math.sin(rot.angle));
}

/**
 * アンカーから dir 方向へ骨をまっすぐ並べた形を設定します（設置中）。
 */
export function layOutStraightBones(
  state: BoneHookshotState,
  dir: Vector3,
): void {
  const a = state.anchor;
  const b = state.boneLength;
  for (let i = 0; i < state.joints.length; i++) {
    state.joints[i] = Vector3Utils.add(a, Vector3Utils.scale(dir, b * (i + 1)));
  }
  state.tip = Vector3Utils.add(
    a,
    Vector3Utils.scale(dir, b * state.deployedBones),
  );
  state.chord = b * state.deployedBones;
}

/**
 * 支点 J_k より先の骨を、関節角度を保ったまま剛体として
 * プレイヤー方向へ回転させます（最短回転）。
 */
export function rotateFreeBones(
  state: BoneHookshotState,
  playerLocation: Vector3,
): void {
  const pivot = getBonePivot(state);
  if (!pivot) return;

  const toPlayer = Vector3Utils.subtract(playerLocation, pivot);
  const toTip = Vector3Utils.subtract(state.tip, pivot);
  const playerDist = Vector3Utils.magnitude(toPlayer);
  const tipDist = Vector3Utils.magnitude(toTip);
  if (playerDist < EPSILON || tipDist < EPSILON) return;

  const from = Vector3Utils.scale(toTip, 1 / tipDist);
  const to = Vector3Utils.scale(toPlayer, 1 / playerDist);
  const rotateAroundPivot = (p: Vector3): Vector3 =>
    Vector3Utils.add(
      pivot,
      rotateShortestArc(Vector3Utils.subtract(p, pivot), from, to),
    );

  for (let i = state.lockCount; i < state.joints.length; i++) {
    state.joints[i] = rotateAroundPivot(state.joints[i]);
  }
  // 弦長を厳密に保つため先端は直接配置する
  state.tip = Vector3Utils.add(pivot, Vector3Utils.scale(to, state.chord));
}

/**
 * 指定関節より先の骨を、軸 axis 周りに angleRad だけ回転させます。
 */
export function applyJointRotationStep(
  state: BoneHookshotState,
  jointIndex: number,
  axis: Vector3,
  angleRad: number,
): void {
  if (Math.abs(angleRad) < EPSILON) return;
  const pivot = getJointPosition(state, jointIndex);
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);

  const rotatePoint = (p: Vector3): Vector3 =>
    Vector3Utils.add(
      pivot,
      rotateAroundAxis(
        Vector3Utils.subtract(p, pivot),
        axis,
        cos,
        sin,
      ),
    );

  for (let i = jointIndex; i < state.joints.length; i++) {
    state.joints[i] = rotatePoint(state.joints[i]);
  }
  state.tip = rotatePoint(state.tip);
}

/**
 * 固定状態中に、指定関節から先端までの距離に応じた角度（目標弧長 targetDistance）で
 * durationTicks にわたって目標方向へ回転するアニメーション計画を作成します。
 */
export function planLockedJointRotation(
  state: BoneHookshotState,
  jointIndex: number,
  targetDir: Vector3,
  targetDistance: number,
  maxAngleRad: number,
  durationTicks: number,
): BoneActiveRotation | null {
  const pivot = getJointPosition(state, jointIndex);
  const toTip = Vector3Utils.subtract(state.tip, pivot);
  const tipDist = Vector3Utils.magnitude(toTip);
  const dirLen = Vector3Utils.magnitude(targetDir);
  if (tipDist < EPSILON || dirLen < EPSILON) return null;

  const from = Vector3Utils.scale(toTip, 1 / tipDist);
  const to = Vector3Utils.scale(targetDir, 1 / dirLen);
  const distanceAngle = Math.min(maxAngleRad, targetDistance / tipDist);
  // 球の外側を向いているときも目標弧長分だけしっかり回転させるため fullAngle で上限キャップしない
  const rot = computeArcAxisAndAngle(from, to, distanceAngle, false);
  if (!rot) return null;

  const ticks = Math.max(1, Math.round(durationTicks));
  return {
    jointIndex,
    axis: rot.axis,
    anglePerTick: rot.angle / ticks,
    remainingTicks: ticks,
    appliedAngle: 0,
    stepsDone: 0,
    nextTip: state.tip,
    expectedStep: { x: 0, y: 0, z: 0 },
    lastPlayerPos: state.tip,
    lowProgressTicks: 0,
  };
}

/**
 * 指定関節を支点に、点 point を軸 axis 周りに angleRad 回転させた位置を返します（状態は変えない）。
 */
export function rotatePointAroundJoint(
  state: BoneHookshotState,
  jointIndex: number,
  axis: Vector3,
  angleRad: number,
  point: Vector3,
): Vector3 {
  const pivot = getJointPosition(state, jointIndex);
  return Vector3Utils.add(
    pivot,
    rotateAroundAxis(
      Vector3Utils.subtract(point, pivot),
      axis,
      Math.cos(angleRad),
      Math.sin(angleRad),
    ),
  );
}

/**
 * 回転軸に垂直な面に投影して、先端から target まで軸 axis 周りに回る符号付き角度 (rad) を返します。
 * どちらかが軸上にあって角度が決まらないときは null。
 */
export function signedAngleToPoint(
  state: BoneHookshotState,
  jointIndex: number,
  axis: Vector3,
  target: Vector3,
): number | null {
  const pivot = getJointPosition(state, jointIndex);
  const project = (p: Vector3): Vector3 => {
    const v = Vector3Utils.subtract(p, pivot);
    return Vector3Utils.subtract(
      v,
      Vector3Utils.scale(axis, Vector3Utils.dot(v, axis)),
    );
  };
  const u = project(state.tip);
  const w = project(target);
  if (
    Vector3Utils.magnitude(u) < EPSILON ||
    Vector3Utils.magnitude(w) < EPSILON
  ) {
    return null;
  }
  return Math.atan2(
    Vector3Utils.dot(axis, Vector3Utils.cross(u, w)),
    Vector3Utils.dot(u, w),
  );
}

/**
 * 固定数 k を変更します。新しい支点〜先端の弦長が最小弦長未満なら変更せず false を返します。
 */
export function trySetLockCount(
  state: BoneHookshotState,
  next: number,
): boolean {
  const pivot = getBonePivot(state, next);
  if (pivot) {
    const chord = Vector3Utils.distance(pivot, state.tip);
    if (chord < BONE_CONFIG.minChord) return false;
    state.chord = chord;
  }
  state.lockCount = next;
  return true;
}
