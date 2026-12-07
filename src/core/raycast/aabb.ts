import { Vector3 } from "@minecraft/server";
import { BlockAabbHitResult } from "./types";

const RAYCAST_EPSILON = 1e-6;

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
    if (Math.abs(d) <= RAYCAST_EPSILON) {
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
