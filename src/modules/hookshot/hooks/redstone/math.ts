import { Vector3Utils } from "@minecraft/math";
import { Direction, Vector3 } from "@minecraft/server";
import { EPSILON } from "../../constants";

/**
 * ブロック座標と衝突面 (Direction) から、レイとの幾何学的交差距離 t を算出します。
 * (MCPE-223452 対策として hit.faceLocation を使用せず面平面から直接計算します)
 */
export function computeBlockFaceIntersectionDistance(
  rayOrigin: Vector3,
  dir: Vector3,
  blockLocation: Vector3,
  face: Direction,
): number | null {
  let axis: "x" | "y" | "z";
  let planeCoord: number;

  switch (face) {
    case Direction.West:
      axis = "x";
      planeCoord = blockLocation.x;
      break;
    case Direction.East:
      axis = "x";
      planeCoord = blockLocation.x + 1.0;
      break;
    case Direction.Down:
      axis = "y";
      planeCoord = blockLocation.y;
      break;
    case Direction.Up:
      axis = "y";
      planeCoord = blockLocation.y + 1.0;
      break;
    case Direction.North:
      axis = "z";
      planeCoord = blockLocation.z;
      break;
    case Direction.South:
      axis = "z";
      planeCoord = blockLocation.z + 1.0;
      break;
  }

  const dirAxis = dir[axis];
  if (Math.abs(dirAxis) <= EPSILON) {
    return null;
  }

  const t = (planeCoord - rayOrigin[axis]) / dirAxis;
  return Math.max(0, t);
}

/**
 * 進行方向ベクトルを面の法線ベクトルで反射します。
 */
export function reflectDirection(dir: Vector3, normal: Vector3): Vector3 {
  const dot = Vector3Utils.dot(dir, normal);
  const reflected = Vector3Utils.subtract(
    dir,
    Vector3Utils.scale(normal, 2 * dot),
  );
  const len = Vector3Utils.magnitude(reflected);
  if (len <= EPSILON) {
    return dir;
  }
  return Vector3Utils.scale(reflected, 1 / len);
}

/**
 * 折れ線上の指定距離における座標と、通電進行方向の接線単位ベクトルを返します。
 */
export function getPointAndTangentAtDistance(
  waypoints: Vector3[],
  distance: number,
  isReverse: boolean,
): { point: Vector3; tangent: Vector3 } {
  if (waypoints.length === 0) {
    return {
      point: { x: 0, y: 0, z: 0 },
      tangent: { x: 0, y: 0, z: 1 },
    };
  }
  if (waypoints.length === 1) {
    return {
      point: waypoints[0],
      tangent: { x: 0, y: 0, z: 1 },
    };
  }

  let remaining = Math.max(0, distance);
  let lastSegDir: Vector3 = { x: 0, y: 0, z: 1 };

  for (let i = 0; i < waypoints.length - 1; i++) {
    const start = waypoints[i];
    const end = waypoints[i + 1];
    const diff = Vector3Utils.subtract(end, start);
    const segLen = Vector3Utils.magnitude(diff);

    if (segLen <= EPSILON) {
      continue;
    }

    const segDir = Vector3Utils.scale(diff, 1 / segLen);
    lastSegDir = segDir;

    if (remaining <= segLen || i === waypoints.length - 2) {
      const clamped = Math.min(remaining, segLen);
      const point = Vector3Utils.add(start, Vector3Utils.scale(segDir, clamped));
      const tangent = isReverse ? Vector3Utils.scale(segDir, -1) : segDir;
      return { point, tangent };
    }

    remaining -= segLen;
  }

  const lastPoint = waypoints[waypoints.length - 1];
  const tangent = isReverse ? Vector3Utils.scale(lastSegDir, -1) : lastSegDir;
  return { point: lastPoint, tangent };
}

/**
 * 折れ線の指定距離区間 [startDist, endDist] を切り出した頂点列を返します。
 */
export function slicePolylineByDistance(
  waypoints: Vector3[],
  startDist: number,
  endDist: number,
): Vector3[] {
  if (waypoints.length < 2 || endDist <= startDist + EPSILON) {
    return [];
  }

  const result: Vector3[] = [];
  let accum = 0;

  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const diff = Vector3Utils.subtract(b, a);
    const segLen = Vector3Utils.magnitude(diff);
    if (segLen <= EPSILON) continue;

    const segStart = accum;
    const segEnd = accum + segLen;
    accum = segEnd;

    if (segEnd < startDist || segStart > endDist) {
      continue;
    }

    const dir = Vector3Utils.scale(diff, 1 / segLen);
    const localStart = Math.max(0, startDist - segStart);
    const localEnd = Math.min(segLen, endDist - segStart);

    const pStart = Vector3Utils.add(a, Vector3Utils.scale(dir, localStart));
    const pEnd = Vector3Utils.add(a, Vector3Utils.scale(dir, localEnd));

    if (result.length === 0) {
      result.push(pStart);
    }
    result.push(pEnd);
  }

  return result;
}

/**
 * 目線ターゲット座標からプレイヤー足元TP座標を算出します。
 */
export function computeHeadTargetToFoot(
  headTarget: Vector3,
  eyeHeight: number,
): Vector3 {
  return {
    x: headTarget.x,
    y: headTarget.y - eyeHeight,
    z: headTarget.z,
  };
}
