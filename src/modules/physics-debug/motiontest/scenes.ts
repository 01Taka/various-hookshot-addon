import type { Vector3 } from "@minecraft/server";
import type { BlockSpec } from "./harness";

/** motiontest の場所（基準の位置からのずれ。基準の位置はブロックの角） */

export const STONE = "minecraft:stone";
export const GLASS = "minecraft:glass";
export const WATER = "minecraft:water";
export const ICE = "minecraft:ice";

/** プレイヤーの幅の半分・背の高さ */
export const HALF_WIDTH = 0.3;
export const HEIGHT = 1.8;

/** 空中の始める位置（ブロックの中心） */
export const AIR_START: Vector3 = { x: 0.5, y: 0, z: 0.5 };

/** 水槽：ガラスの箱（内側 5×5、水は y 0〜4。水面は y 5） */
export function waterTank(): BlockSpec[] {
  return [
    { min: { x: -3, y: -1, z: -3 }, max: { x: 3, y: -1, z: 3 }, type: GLASS },
    { min: { x: -3, y: 0, z: -3 }, max: { x: -3, y: 5, z: 3 }, type: GLASS },
    { min: { x: 3, y: 0, z: -3 }, max: { x: 3, y: 5, z: 3 }, type: GLASS },
    { min: { x: -2, y: 0, z: -3 }, max: { x: 2, y: 5, z: -3 }, type: GLASS },
    { min: { x: -2, y: 0, z: 3 }, max: { x: 2, y: 5, z: 3 }, type: GLASS },
    { min: { x: -2, y: 0, z: -2 }, max: { x: 2, y: 4, z: 2 }, type: WATER },
  ];
}
/** 水槽の中の始める位置（全身が水の中） */
export const TANK_START: Vector3 = { x: 0.5, y: 1, z: 0.5 };

/** 床（上面が y 0）。x 方向に長い */
export function platform(type = STONE, x0 = -3, x1 = 15, z0 = -3, z1 = 3): BlockSpec[] {
  return [{ min: { x: x0, y: -1, z: z0 }, max: { x: x1, y: -1, z: z1 }, type }];
}

export interface WallDir {
  name: string;
  /** 壁へ向かう向き */
  dir: Vector3;
}

export const WALL_DIRS: WallDir[] = [
  { name: "東", dir: { x: 1, y: 0, z: 0 } },
  { name: "西", dir: { x: -1, y: 0, z: 0 } },
  { name: "南", dir: { x: 0, y: 0, z: 1 } },
  { name: "北", dir: { x: 0, y: 0, z: -1 } },
];

/**
 * 横の壁（3 幅 × 5 高さ）と、壁から gap 離れて立つ始める位置。壁の面は、東なら x = 1、西なら x = 0。
 */
export function wall(d: WallDir, gap: number): { blocks: BlockSpec[]; start: Vector3 } {
  const { dir } = d;
  if (dir.x !== 0) {
    const bx = dir.x > 0 ? 1 : -1;
    const face = dir.x > 0 ? 1 : 0;
    return {
      blocks: [{ min: { x: bx, y: -1, z: -1 }, max: { x: bx, y: 3, z: 1 }, type: STONE }],
      start: { x: face - dir.x * (HALF_WIDTH + gap), y: 0.5, z: 0.5 },
    };
  }
  const bz = dir.z > 0 ? 1 : -1;
  const face = dir.z > 0 ? 1 : 0;
  return {
    blocks: [{ min: { x: -1, y: -1, z: bz }, max: { x: 1, y: 3, z: bz }, type: STONE }],
    start: { x: 0.5, y: 0.5, z: face - dir.z * (HALF_WIDTH + gap) },
  };
}

/** 天井（3×3、下の面が y 2）と、頭が gap 離れる始める位置 */
export function ceiling(gap: number): { blocks: BlockSpec[]; start: Vector3 } {
  return {
    blocks: [{ min: { x: -1, y: 2, z: -1 }, max: { x: 1, y: 2, z: 1 }, type: STONE }],
    start: { x: 0.5, y: 2 - HEIGHT - gap, z: 0.5 },
  };
}
