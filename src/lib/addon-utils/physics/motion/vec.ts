import type { Vector3 } from "@minecraft/server";
import { VECTOR_NORMALIZE_EPS } from "../correction.constants";

/** motion/ の中だけで使う、小さなベクトルの計算（@minecraft/math を読み込まずに試せるように） */

export const ZERO: Vector3 = Object.freeze({ x: 0, y: 0, z: 0 });

export function vec(x: number, y: number, z: number): Vector3 {
  return { x, y, z };
}

export function add(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale(a: Vector3, k: number): Vector3 {
  return { x: a.x * k, y: a.y * k, z: a.z * k };
}

export function mul(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x * b.x, y: a.y * b.y, z: a.z * b.z };
}

export function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function length(a: Vector3): number {
  return Math.hypot(a.x, a.y, a.z);
}

export function normalize(a: Vector3): Vector3 {
  const l = length(a);
  return l > VECTOR_NORMALIZE_EPS ? scale(a, 1 / l) : { ...ZERO };
}

export function isFiniteVector(a: Vector3): boolean {
  return Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z);
}

export function isZero(a: Vector3, eps = 0): boolean {
  return Math.abs(a.x) <= eps && Math.abs(a.y) <= eps && Math.abs(a.z) <= eps;
}

/** 正規直交な軸の組（basis）の張る部分への射影 */
export function project(a: Vector3, basis: Vector3[]): Vector3 {
  let r = { ...ZERO };
  for (const e of basis) r = add(r, scale(e, dot(a, e)));
  return r;
}

/** 正規直交な軸の組の張る部分を取り除く */
export function reject(a: Vector3, basis: Vector3[]): Vector3 {
  return sub(a, project(a, basis));
}
