import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { EPSILON } from "../constants";

/**
 * 2点間の単位方向ベクトル（anchor -> target）と距離を計算します。
 */
export function getDirectionAndDistance(
  anchor: Vector3,
  target: Vector3,
): { dir: Vector3; distance: number } {
  const diff = Vector3Utils.subtract(target, anchor);
  const distance = Vector3Utils.magnitude(diff);
  if (distance < EPSILON) {
    return { dir: { x: 0, y: 0, z: 0 }, distance: 0 };
  }
  return {
    dir: Vector3Utils.scale(diff, 1 / distance),
    distance,
  };
}

/**
 * ベクトル v の法線方向 normal に対する成分（スカラ射影）を計算します。
 */
export function getNormalComponent(v: Vector3, normal: Vector3): number {
  return Vector3Utils.dot(v, normal);
}
