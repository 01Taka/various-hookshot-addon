import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import { EPSILON } from "../../constants";
import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import { calculateRodVelocity } from "../rod/math";
import { BONE_CONFIG } from "./config";
import { BoneHookshotState, BoneLockCount } from "./type";

/**
 * 固定数 k に対応する支点 J_k を返します（k=3 は支点なし）。
 */
export function getBonePivot(
  state: BoneHookshotState,
  lockCount: BoneLockCount = state.lockCount,
): Vector3 | null {
  switch (lockCount) {
    case 0:
      return state.anchor;
    case 1:
      return state.j1;
    case 2:
      return state.j2;
    default:
      return null;
  }
}

/**
 * 単位ベクトル from を to へ重ねる最短回転（Rodrigues）を v に適用します。
 */
function rotateShortestArc(v: Vector3, from: Vector3, to: Vector3): Vector3 {
  const cos = Math.max(-1, Math.min(1, Vector3Utils.dot(from, to)));
  let axis = Vector3Utils.cross(from, to);
  let sin = Vector3Utils.magnitude(axis);

  if (sin < EPSILON) {
    if (cos > 0) return v;
    // 真逆：from に垂直な任意の軸で 180° 回転
    const helper =
      Math.abs(from.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    axis = Vector3Utils.normalize(Vector3Utils.cross(from, helper));
    sin = 0;
  } else {
    axis = Vector3Utils.scale(axis, 1 / sin);
  }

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
 * アンカーから dir 方向へ骨をまっすぐ並べた形を設定します（設置中）。
 */
export function layOutStraightBones(
  state: BoneHookshotState,
  dir: Vector3,
): void {
  const a = state.anchor;
  const b = state.boneLength;
  state.j1 = Vector3Utils.add(a, Vector3Utils.scale(dir, b));
  state.j2 = Vector3Utils.add(a, Vector3Utils.scale(dir, b * 2));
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

  if (state.lockCount === 0) {
    state.j1 = rotateAroundPivot(state.j1);
    state.j2 = rotateAroundPivot(state.j2);
  } else if (state.lockCount === 1) {
    state.j2 = rotateAroundPivot(state.j2);
  }
  // 弦長を厳密に保つため先端は直接配置する
  state.tip = Vector3Utils.add(pivot, Vector3Utils.scale(to, state.chord));
}

/**
 * 固定数 k を変更します。新しい支点〜先端の弦長が最小弦長未満なら変更せず false を返します。
 */
export function trySetLockCount(
  state: BoneHookshotState,
  next: BoneLockCount,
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

/**
 * 現在の固定状態に応じた剛体拘束インパルスを計算します。
 * k<3: 支点 J_k を中心とする弦長の剛体ロッド（ロッドフックと同じ計算）
 * k=3: 先端位置に完全固定
 */
export function calculateBoneImpulse(
  player: Player,
  state: BoneHookshotState,
  baumgarteFactor: number,
): Vector3 {
  const pivot = getBonePivot(state);
  if (pivot) {
    return convertTargetVelocityToImpulse(
      player,
      calculateRodVelocity(player, pivot, state.chord, baumgarteFactor),
    );
  }

  const error = Vector3Utils.subtract(state.tip, player.location);
  return convertTargetVelocityToImpulse(
    player,
    Vector3Utils.scale(error, BONE_CONFIG.holdGain),
  );
}
