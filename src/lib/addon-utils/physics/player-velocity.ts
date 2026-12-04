import type { Player, Vector3 } from "@minecraft/server";
import { FLOOR_PROBE_DEPTH } from "./correction.constants";
import { getPlayerStep, PlayerFloor, PlayerMedium, PlayerSurrounding } from "./player-physics";

/**
 * 計測したプレイヤーの物理（player-physics.ts）で、次の tick の速度を目標の速度にするインパルスを返します。
 *
 * calculateVelocityImpulse（physics.utils.ts）の直した版です。あちらは I = 目標 / drag − v（縦は + 重力）で、
 * インパルスに抗力がかかる前提のため、実際の次の速度は 水平で 目標 / drag − (1 − drag)·v になり、
 * 地面（drag 0.546）では目標の 1.26 倍前後で増えたり減ったりしていました（マグネットの吸引で 7.7 blocks/tick）。
 * こちらは各軸 v' = drag·v + offset + efficiency·I を解き、I = (目標 − drag·v − offset) / efficiency にします。
 * 媒質（水中・低速落下・浮遊・溶岩・クモの巣・粉雪・はしご・氷）と接地で、抗力・重力・効きを切り替えます。
 * はしごの落下の上限（−0.2）より下の目標には届かないので、そのまま返します（解き方は変えない）。
 */

export interface PlayerVelocityImpulseParams {
  /** 次の tick にしたい速度 */
  targetVelocity: Vector3;
  /** 今 tick 読んだ速度 */
  velocity: Vector3;
  medium: PlayerMedium;
  /** 地面の摩擦で計算するか（省略時 false） */
  onGround?: boolean;
  /** インパルスの大きさの上限（省略時は制限しない） */
  maxImpulse?: number;
  /**
   * 効きが 1 より小さい状態（クモの巣 0.25・0.05）で、目標の速度まで効きで割って大きくするか（省略時 false）。
   * false では、重力の分だけ正しく打ち消し、目標の速度の分は効きで割らない（クモの巣の中では目標 × 効き の
   * 速さになる）。判定を外したとき（実際は外に出ていた）に、何十倍ものインパルスで飛ばさないため。
   */
  amplifyResistance?: boolean;
}

export function calculatePlayerVelocityImpulse({
  targetVelocity,
  velocity,
  medium,
  onGround = false,
  maxImpulse,
  amplifyResistance = false,
}: PlayerVelocityImpulseParams): Vector3 {
  const { horizontal: h, vertical: v } = getPlayerStep(medium, velocity.y, onGround);
  const solve = (target: number, current: number, step: typeof h) => {
    if (amplifyResistance || step.efficiency >= 1 || step.drag !== 0) {
      return (target - step.drag * current - step.offset) / step.efficiency;
    }
    // 重力の分は効きで割って打ち消し、目標との差は割らない
    return -step.offset / step.efficiency + (target - step.drag * current);
  };
  let impulse = {
    x: solve(targetVelocity.x, velocity.x, h),
    y: solve(targetVelocity.y, velocity.y, v),
    z: solve(targetVelocity.z, velocity.z, h),
  };
  if (maxImpulse !== undefined && maxImpulse > 0) {
    const length = Math.hypot(impulse.x, impulse.y, impulse.z);
    if (length > maxImpulse) {
      const k = maxImpulse / length;
      impulse = { x: impulse.x * k, y: impulse.y * k, z: impulse.z * k };
    }
  }
  return impulse;
}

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
  let levitation = 0;
  try {
    slowFalling = player.getEffect("slow_falling") !== undefined;
    const effect = player.getEffect("levitation");
    if (effect) levitation = effect.amplifier + 1;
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
  if (surrounding) medium.surrounding = surrounding;
  const floor = readFloor(player);
  if (floor) medium.floor = floor;
  return medium;
}
