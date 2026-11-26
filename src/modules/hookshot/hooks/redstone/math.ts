import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { EPSILON } from "../../constants";

export interface BlockAabbHitResult {
  distance: number;
  normal: Vector3 | null;
}

/**
 * ブロックの AABB ([x, x+1] x [y, y+1] x [z, z+1]) とレイの交差距離 t および進入面法線を算出します。
 * (MCPE-223452 の hit.faceLocation ズレや斜め入射時の面判定誤差による貫通・内部反射を防ぎます)
 */
export function computeBlockAabbIntersection(
  rayOrigin: Vector3,
  dir: Vector3,
  blockLocation: Vector3,
): BlockAabbHitResult {
  let tMin = 0;
  let entryNormal: Vector3 | null = null;

  const axes: Array<"x" | "y" | "z"> = ["x", "y", "z"];
  for (const axis of axes) {
    const d = dir[axis];
    if (Math.abs(d) <= EPSILON) {
      continue;
    }

    const minB = blockLocation[axis];
    const maxB = minB + 1.0;
    const invD = 1.0 / d;
    let t1 = (minB - rayOrigin[axis]) * invD;
    let t2 = (maxB - rayOrigin[axis]) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }

    if (t1 > tMin) {
      tMin = t1;
      entryNormal = {
        x: axis === "x" ? -Math.sign(d) : 0,
        y: axis === "y" ? -Math.sign(d) : 0,
        z: axis === "z" ? -Math.sign(d) : 0,
      };
    }
  }

  return {
    distance: Math.max(0, tMin),
    normal: entryNormal,
  };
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

/**
 * 3回目（反射なし）で地面に着弾した際の埋まり防止用巻き戻し距離を算出します。
 * yの高さが liftY 上昇する距離、または maxRewind の小さい方（かつ segLen 以下）を返します。
 */
export function computeGroundStopRewindDistance(
  dir: Vector3,
  segmentLength: number,
  liftY: number,
  maxRewind: number,
): number {
  const downRate = -dir.y;
  const distForLiftY =
    downRate > EPSILON ? liftY / downRate : Number.POSITIVE_INFINITY;
  return Math.max(0, Math.min(maxRewind, distForLiftY, segmentLength));
}
