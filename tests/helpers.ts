import type { Vector3 } from "@minecraft/server";
import type { PlayerMedium } from "../src/core/physics/player-physics";
import { getMotionSituation } from "../src/core/physics/motion/resolve";
import type { MotionSnapshot } from "../src/core/physics/motion/types";

/** 種を固定した乱数（毎回同じ値になる。テストが不安定にならないように Math.random は使わない） */
export function seededRandom(seed = 12345) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const r = (a: number, b: number) => a + (b - a) * rand();
  const rv = (a: number, b: number): Vector3 => ({ x: r(a, b), y: r(a, b), z: r(a, b) });
  return { rand, r, rv };
}

export const ZERO: Vector3 = { x: 0, y: 0, z: 0 };
export const diff = (a: Vector3, b: Vector3) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));
export const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const scale = (a: Vector3, k: number): Vector3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
export const add = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const len = (a: Vector3) => Math.hypot(a.x, a.y, a.z);
export const fmt = (v: Vector3) => `(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;

/** プレイヤーのいる媒質（運動の計算はこれごとに変わる） */
export const MEDIA: [string, PlayerMedium][] = [
  ["air", { inWater: false, slowFalling: false }],
  ["water", { inWater: true, slowFalling: false }],
  ["slowFalling", { inWater: false, slowFalling: true }],
  ["levitation", { inWater: false, slowFalling: false, levitation: 2 }],
  ["lava", { inWater: false, slowFalling: false, surrounding: "lava" }],
  ["cobweb", { inWater: false, slowFalling: false, surrounding: "cobweb" }],
  ["powder_snow", { inWater: false, slowFalling: false, surrounding: "powder_snow" }],
  ["ladder", { inWater: false, slowFalling: false, surrounding: "ladder" }],
  ["ice", { inWater: false, slowFalling: false, floor: "ice" }],
];

export function snapshot(
  position: Vector3,
  velocity: Vector3,
  medium: PlayerMedium,
  onGround = false,
  lastImpulse: Vector3 = ZERO,
): MotionSnapshot {
  return {
    position,
    velocity,
    predicted: false,
    staleRatio: 0,
    lagLevel: 0,
    medium,
    onGround,
    situation: getMotionSituation(medium, onGround),
    lastImpulse,
  };
}
