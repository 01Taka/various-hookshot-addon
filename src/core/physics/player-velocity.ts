import { InputPermissionCategory, type Player } from "@minecraft/server";
import { isInputButtonPressed } from "../../lib/addon-utils/player/player.utils";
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

/** その入力の許可が入っているか（読めなければ入っているとみなす） */
function isPermissionEnabled(player: Player, category: InputPermissionCategory): boolean {
  try {
    return player.inputPermissions.isPermissionCategoryEnabled(category);
  } catch {
    return true;
  }
}

/**
 * 水中で、エンジンが縦に足すジャンプ・スニークの入力（PlayerMedium.verticalInput）。
 * 許可を切っている入力はエンジンに届かないので入れない（反重力の自前の移動はジャンプの許可を切る）。
 * 両方押しているときは計測していないので、入れない
 */
function readWaterVerticalInput(player: Player): PlayerMedium["verticalInput"] {
  const jump = isInputButtonPressed(player, "Jump") && isPermissionEnabled(player, InputPermissionCategory.Jump);
  const sneak = isInputButtonPressed(player, "Sneak") && isPermissionEnabled(player, InputPermissionCategory.Sneak);
  if (jump === sneak) return undefined;
  return jump ? "up" : "down";
}

/**
 * プレイヤーのいる媒質（水中・低速落下・浮遊・溶岩・クモの巣・粉雪・はしご・氷の上）を読み取ります。
 * 読めないものは無いものとして扱います。クモの巣 > 粉雪 > 溶岩 > はしご の順に優先します
 * （足元か頭のブロックで判定。ブロックの一部に触れているだけの場合は見分けない）。
 */
export function readPlayerMedium(player: Player): PlayerMedium {
  // 効果はエンジンが受けているものをそのまま入れ、誰が付けたかは effectSource に分けて入れる（PlayerMedium の説明）
  let slowFalling = false;
  let levitation = 0;
  const effectSource: NonNullable<PlayerMedium["effectSource"]> = {};
  try {
    const slowEffect = player.getEffect("slow_falling");
    if (slowEffect !== undefined) {
      slowFalling = true;
      const sysLevel = getSystemEffectLevel(player.id, "slow_falling");
      effectSource.slowFalling = sysLevel > 0 && sysLevel === slowEffect.amplifier + 1 ? "system" : "external";
    }
    const levEffect = player.getEffect("levitation");
    if (levEffect !== undefined) {
      levitation = levEffect.amplifier + 1;
      const sysLevel = getSystemEffectLevel(player.id, "levitation");
      effectSource.levitation = sysLevel > 0 && sysLevel === levitation ? "system" : "external";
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
  if (effectSource.levitation || effectSource.slowFalling) medium.effectSource = effectSource;
  if (surrounding) medium.surrounding = surrounding;
  const floor = readFloor(player);
  if (floor) medium.floor = floor;
  if (inWater) {
    const input = readWaterVerticalInput(player);
    if (input) medium.verticalInput = input;
  }
  try {
    if (player.isGliding) {
      const rot = player.getRotation();
      medium.gliding = { pitch: rot.x, yaw: rot.y };
    }
  } catch {}
  return medium;
}
