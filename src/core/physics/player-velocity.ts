import type { Player } from "@minecraft/server";
import { FLOOR_PROBE_DEPTH } from "./correction.constants";
import type { PlayerFloor, PlayerMedium, PlayerSurrounding } from "./player-physics";
import { getSystemEffectLevel } from "./temporary-levitation";

/** 足元と頭のブロックの typeId（読めないものは空文字） */
function bodyBlockIds(player: Player): string[] {
  const ids: string[] = [];
  try {
    const p = player.location;
    for (const dy of [0, 1]) {
      ids.push(
        player.dimension.getBlock({ x: Math.floor(p.x), y: Math.floor(p.y + dy), z: Math.floor(p.z) })?.typeId ?? "",
      );
    }
  } catch {}
  return ids;
}

/** 立っているブロック（足元の少し下）の摩擦の種類 */
function readFloor(player: Player): PlayerFloor | undefined {
  try {
    const p = player.location;
    const id =
      player.dimension.getBlock({ x: Math.floor(p.x), y: Math.floor(p.y - FLOOR_PROBE_DEPTH), z: Math.floor(p.z) })?.typeId ?? "";
    if (id === "minecraft:blue_ice") return "blue_ice";
    if (id === "minecraft:ice" || id === "minecraft:packed_ice" || id === "minecraft:frosted_ice") return "ice";
  } catch {}
  return undefined;
}

/**
 * プレイヤーのいる媒質（水中・低速落下・浮遊・溶岩・クモの巣・粉雪・はしご・氷の上）を読み取ります。
 * 読めないものは無いものとして扱います。クモの巣 > 粉雪 > 溶岩 > はしご の順に優先します
 * （足元か頭のブロックで判定。ブロックの一部に触れているだけの場合は見分けない）。
 */
export function readPlayerMedium(player: Player): PlayerMedium {
  let slowFalling = false;
  let systemSlowFalling = false;
  let levitation = 0;
  let systemLevitation = 0;
  try {
    const slowEffect = player.getEffect("slow_falling");
    if (slowEffect !== undefined) {
      const sysLevel = getSystemEffectLevel(player.id, "slow_falling");
      if (sysLevel > 0 && sysLevel === slowEffect.amplifier + 1) {
        systemSlowFalling = true;
      } else {
        slowFalling = true;
      }
    }
    const levEffect = player.getEffect("levitation");
    if (levEffect !== undefined) {
      const level = levEffect.amplifier + 1;
      const sysLevel = getSystemEffectLevel(player.id, "levitation");
      if (sysLevel > 0 && sysLevel === level) {
        systemLevitation = level;
      } else {
        levitation = level;
      }
    }
  } catch {
    // 効果を取得できない場合は無いものとして扱う
  }
  let inWater = false;
  try {
    inWater = player.isInWater;
  } catch {}
  const ids = bodyBlockIds(player);
  let surrounding: PlayerSurrounding | undefined;
  if (ids.includes("minecraft:web")) surrounding = "cobweb";
  else if (ids.includes("minecraft:powder_snow")) surrounding = "powder_snow";
  else if (ids.some((id) => id.includes("lava"))) surrounding = "lava";
  else {
    try {
      if (player.isClimbing) surrounding = "ladder";
    } catch {}
  }
  const medium: PlayerMedium = { inWater, slowFalling };
  if (levitation > 0) medium.levitation = levitation;
  if (systemSlowFalling) medium.systemSlowFalling = true;
  if (systemLevitation > 0) medium.systemLevitation = systemLevitation;
  if (surrounding) medium.surrounding = surrounding;
  const floor = readFloor(player);
  if (floor) medium.floor = floor;
  try {
    if (player.isGliding) {
      const rot = player.getRotation();
      medium.gliding = { pitch: rot.x, yaw: rot.y };
    }
  } catch {}
  return medium;
}
