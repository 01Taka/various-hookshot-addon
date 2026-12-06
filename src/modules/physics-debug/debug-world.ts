import {
  BlockPermutation,
  Dimension,
  EquipmentSlot,
  Player,
  Vector2,
  Vector3,
} from "@minecraft/server";
import { MOTION_OWNERS, motionSystem } from "../../core";
import { getEquipmentItem } from "../../lib/addon-utils/item/equipment.utils";

/**
 * 計測コマンド共通のワールド操作（原点保存・復元、高高度 TP、一時足場/水槽、速度リセット）。
 */

export const DEFAULT_MEASURE_ALTITUDE = 5000;
const RESISTANCE_TICKS = 100;

export interface OriginState {
  location: Vector3;
  rotation: Vector2;
  dimension: Dimension;
}

export interface SavedBlock {
  x: number;
  y: number;
  z: number;
  perm: BlockPermutation;
}

export function captureOrigin(player: Player): OriginState {
  return {
    location: { ...player.location },
    rotation: player.getRotation(),
    dimension: player.dimension,
  };
}

export function hasElytraEquipped(player: Player): boolean {
  return getEquipmentItem(player, EquipmentSlot.Chest)?.typeId === "minecraft:elytra";
}

export function getFallbackAltitudes(origin: OriginState, targetY = DEFAULT_MEASURE_ALTITUDE): number[] {
  const maxY = origin.dimension.heightRange.max;
  return [
    Math.max(targetY, origin.location.y),
    Math.max(2000, origin.location.y),
    Math.max(maxY + 1000, origin.location.y),
    Math.max(maxY + 320, origin.location.y),
  ];
}

/**
 * 指定座標へ TP し、inertiaFlight 状態の通知と速度リセットを行います。
 */
export function teleportAndReset(
  player: Player,
  location: Vector3,
  dimension: Dimension,
  rotation?: Vector2,
): boolean {
  try {
    player.teleport(location, {
      dimension,
      rotation,
      keepVelocity: false,
      checkForBlocks: false,
    });
    motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
    try {
      player.clearVelocity();
    } catch {
      // clearVelocity が失敗しても続行
    }
    if (rotation) {
      try {
        player.setRotation(rotation);
      } catch {
        // setRotation が失敗しても続行
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 上空の安全な計測高度へフォールバック付きで TP します。成功時は実際の Y 座標を返します。
 */
export function teleportToHighAltitude(
  player: Player,
  origin: OriginState,
  pitch: number,
  yaw: number,
  targetY = DEFAULT_MEASURE_ALTITUDE,
): number | null {
  for (const y of getFallbackAltitudes(origin, targetY)) {
    const ok = teleportAndReset(
      player,
      { x: origin.location.x, y, z: origin.location.z },
      origin.dimension,
      { x: pitch, y: yaw },
    );
    if (ok) return y;
  }
  return null;
}

/**
 * 原点へ TP で戻し、落下ダメージ防止用の耐性を付与します。
 */
export function restoreOrigin(player: Player, origin: OriginState): void {
  try {
    player.teleport(origin.location, {
      dimension: origin.dimension,
      rotation: origin.rotation,
      keepVelocity: false,
    });
    motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
    try {
      player.clearVelocity();
    } catch {}
    player.addEffect("resistance", RESISTANCE_TICKS, {
      amplifier: 4,
      showParticles: false,
    });
  } catch {
    // 戻せない場合はそのまま
  }
}

/**
 * 一時ブロック領域を復元します。
 */
export function restoreSavedBlocks(dim: Dimension, saved: SavedBlock[]): void {
  for (const s of saved) {
    try {
      dim.getBlock({ x: s.x, y: s.y, z: s.z })?.setPermutation(s.perm);
    } catch {
      // 無視
    }
  }
}

/**
 * 指定範囲に単一ブロックの足場（または充填）を生成し、元のブロック列を返します。
 */
export function fillTempBlocks(
  dim: Dimension,
  min: Vector3,
  max: Vector3,
  blockId: string,
): SavedBlock[] {
  const saved: SavedBlock[] = [];
  const perm = BlockPermutation.resolve(blockId);
  for (let x = Math.floor(min.x); x <= Math.floor(max.x); x++) {
    for (let y = Math.floor(min.y); y <= Math.floor(max.y); y++) {
      for (let z = Math.floor(min.z); z <= Math.floor(max.z); z++) {
        const b = dim.getBlock({ x, y, z });
        if (!b) continue;
        saved.push({ x, y, z, perm: b.permutation });
        b.setPermutation(perm);
      }
    }
  }
  return saved;
}

/**
 * 一時的な静水槽（壁・床・天井は石、内部は水、上部 2 段は空気）を生成します。
 */
export function buildTempWaterTank(
  dim: Dimension,
  cx: number,
  baseY: number,
  cz: number,
  halfWidth: number,
  height: number,
  ceiling = true,
): SavedBlock[] {
  const saved: SavedBlock[] = [];
  const stone = BlockPermutation.resolve("minecraft:stone");
  const water = BlockPermutation.resolve("minecraft:water");
  const air = BlockPermutation.resolve("minecraft:air");

  for (let dx = -halfWidth; dx <= halfWidth; dx++) {
    for (let dz = -halfWidth; dz <= halfWidth; dz++) {
      for (let dy = 0; dy <= height; dy++) {
        const x = cx + dx;
        const y = baseY + dy;
        const z = cz + dz;
        const b = dim.getBlock({ x, y, z });
        if (!b) continue;
        saved.push({ x, y, z, perm: b.permutation });
        const isWall =
          dy === 0 ||
          (ceiling && dy === height) ||
          Math.abs(dx) === halfWidth ||
          Math.abs(dz) === halfWidth;
        if (isWall) {
          b.setPermutation(stone);
        } else if (dy <= height - 2) {
          b.setPermutation(water);
        } else {
          b.setPermutation(air);
        }
      }
    }
  }
  return saved;
}
