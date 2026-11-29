import {
  Dimension,
  MolangVariableMap,
  Player,
  Vector3,
} from "@minecraft/server";
import { PlayerStateManager } from "../../../../lib/addon-utils";
import { cycloneHookshotConfig } from "./config";
import { CycloneAirRingState } from "./type";
import {
  debugAirRingCross,
  debugAirRingExpired,
  debugAirRingGroundedBeforeCross,
  debugAirRingRescue,
  debugAirRingRiseStart,
  debugAirRingStart,
} from "./air-ring-debug";

const CYCLONE_AIR_RING_KEY = "cycloneHookshotAirRing";

function getAirRing(player: Player): CycloneAirRingState | null {
  return PlayerStateManager.get<CycloneAirRingState | null>(
    player.id,
    CYCLONE_AIR_RING_KEY,
    null,
  );
}

/** 刺した瞬間の下向き速度が、立ち上げずに強制解除する速さを超えているか */
export function isFallingTooFastToCatch(velocity: Vector3): boolean {
  return velocity.y < -cycloneHookshotConfig.airRing.fallCatchSpeed;
}

/** 空気の輪を出せないクールタイム中か */
export function isCycloneOnCooldown(player: Player): boolean {
  try {
    return (
      player.getItemCooldown(cycloneHookshotConfig.airRing.cooldownCategory) > 0
    );
  } catch {
    return false;
  }
}

/**
 * 落下速度超過で強制解除した時に呼び、空気の輪を準備してアイテムにクールタイムを課します。
 * 輪はプレイヤーごとに1つで、新しく出すと前の輪は消えます。
 */
export function startCycloneAirRing(player: Player, origin: Vector3): void {
  const { airRing } = cycloneHookshotConfig;
  PlayerStateManager.set(player.id, CYCLONE_AIR_RING_KEY, {
    dimensionId: player.dimension.id,
    origin: { x: origin.x, y: origin.y, z: origin.z },
    ticks: 0,
    playerWasAbove: player.location.y > origin.y,
  } satisfies CycloneAirRingState);
  try {
    player.startItemCooldown(airRing.cooldownCategory, airRing.cooldownTicks);
  } catch {}
  debugAirRingStart(player, origin.y, player.getVelocity().y);
}

/** バニラの1tick分の重力・空気抵抗（Bedrock は抵抗をかけてから移動する） */
const GRAVITY_PER_TICK = 0.08;
const DRAG_Y = 0.98;

const DRAG_XZ = 0.91;

/**
 * 空気の輪を1tick進めます。
 * 輪の高さをプレイヤーの足元が上から下回った tick に判定し、水平距離が半径以内なら
 * 低速落下（落下ダメージの蓄積を 0 にする）と、軽減を知らせる上向きのインパルス（落下速度に比例）・効果音を与えます。
 * ただし高速で落下していると、下回る tick には既に着地して落下ダメージを受けてしまう。そこで
 * 「次の tick にアンカーより下へ到達する」かつ「次の tick の予測位置で輪を通っている」場合は、
 * 今の tick に先に発動する（低速落下・インパルス・効果音をまとめて与える）。
 * 範囲外で下回った場合や、最初から輪より下にいた場合は効果なしで消えます。
 */
export function processCycloneAirRing(player: Player): void {
  const ring = getAirRing(player);
  if (!ring) return;
  const { airRing } = cycloneHookshotConfig;

  if (player.dimension.id !== ring.dimensionId) {
    PlayerStateManager.delete(player.id, CYCLONE_AIR_RING_KEY);
    return;
  }

  ring.ticks += 1;
  const riseTicks = ring.ticks - airRing.delayTicks;
  const height = Math.max(0, riseTicks) * airRing.riseSpeed;
  if (height > airRing.maxHeight) {
    PlayerStateManager.delete(player.id, CYCLONE_AIR_RING_KEY);
    debugAirRingExpired(player, ring.origin.y);
    return;
  }
  const ringY = ring.origin.y + height;
  const vel = player.getVelocity();

  if (riseTicks >= 0) {
    if (riseTicks === 0) {
      try {
        player.dimension.playSound(airRing.launchSoundId, ring.origin);
      } catch {}
      debugAirRingRiseStart(player, ring.origin.y);
    }

    // 実際に輪を下回った tick
    if (player.location.y <= ringY) {
      PlayerStateManager.delete(player.id, CYCLONE_AIR_RING_KEY);
      const horizDist = Math.hypot(
        player.location.x - ring.origin.x,
        player.location.z - ring.origin.z,
      );
      debugAirRingCross(player, {
        ringHeight: height,
        horizDist,
        radius: airRing.radius,
        wasAbove: ring.playerWasAbove,
      });
      if (ring.playerWasAbove && horizDist <= airRing.radius) {
        applyAirRingSlowFalling(player, ring.origin, false);
        playAirRingRescueFeedback(player, Math.max(0, -vel.y));
      }
      return;
    }
    renderAirRing(player.dimension, ring.origin, ringY);
  }

  if (player.location.y > ringY) ring.playerWasAbove = true;

  // 先行: 次の tick にアンカーより下へ到達し、予測位置で輪を通っているなら、今の tick に発動する
  if (ring.playerWasAbove && riseTicks + 1 >= 0) {
    const nextY = player.location.y + (vel.y - GRAVITY_PER_TICK) * DRAG_Y;
    const nextRingY =
      ring.origin.y +
      Math.min(airRing.maxHeight, (riseTicks + 1) * airRing.riseSpeed);
    const nextHorizDist = Math.hypot(
      player.location.x + vel.x * DRAG_XZ - ring.origin.x,
      player.location.z + vel.z * DRAG_XZ - ring.origin.z,
    );
    if (
      nextY < ring.origin.y &&
      nextY <= nextRingY &&
      nextHorizDist <= airRing.radius
    ) {
      PlayerStateManager.delete(player.id, CYCLONE_AIR_RING_KEY);
      applyAirRingSlowFalling(player, ring.origin, true);
      playAirRingRescueFeedback(player, Math.max(0, -vel.y));
      return;
    }
  }

  if (player.isOnGround) {
    debugAirRingGroundedBeforeCross(player, riseTicks, height);
  }

  PlayerStateManager.set(player.id, CYCLONE_AIR_RING_KEY, ring);
}

/** 低速落下で落下ダメージの蓄積を 0 にする */
function applyAirRingSlowFalling(
  player: Player,
  origin: Vector3,
  early: boolean,
): void {
  const { airRing } = cycloneHookshotConfig;
  try {
    player.addEffect("slow_falling", airRing.slowFallingTicks, {
      amplifier: 0,
      showParticles: false,
    });
  } catch {}
  debugAirRingRescue(player, origin.y, early);
}

/** 軽減されたことを知らせる上向きのインパルス（落下速度に比例）と効果音 */
function playAirRingRescueFeedback(player: Player, fallSpeed: number): void {
  const { airRing } = cycloneHookshotConfig;
  try {
    player.applyImpulse({
      x: 0,
      y: fallSpeed * airRing.reactionImpulseRatio,
      z: 0,
    });
  } catch {}
  try {
    player.playSound(airRing.rescueSoundId);
  } catch {}
}

function renderAirRing(dim: Dimension, origin: Vector3, y: number): void {
  const { airRing } = cycloneHookshotConfig;
  const vars = new MolangVariableMap();
  vars.setFloat("variable.color_r", airRing.color.r);
  vars.setFloat("variable.color_g", airRing.color.g);
  vars.setFloat("variable.color_b", airRing.color.b);
  vars.setFloat("variable.color_a", airRing.color.a);
  const spawn = (x: number, z: number) => {
    try {
      dim.spawnParticle(airRing.particleId, { x, y, z }, vars);
    } catch {}
  };

  // 外周と、内側の同心円（外から等間隔に縮める）。内側の点数は円周に比例させ、密度を外周とそろえる。
  // 円ごとに角度をずらして、点が放射状に一列に並ばないようにする
  const rings = airRing.innerRingCount + 1;
  for (let k = 0; k < rings; k++) {
    const r = airRing.radius * (1 - k / rings);
    const points = Math.max(1, Math.round(airRing.ringPoints * (r / airRing.radius)));
    const offset = k * 0.5 * ((2 * Math.PI) / points);
    for (let i = 0; i < points; i++) {
      const phi = (i / points) * 2 * Math.PI + offset;
      spawn(origin.x + Math.cos(phi) * r, origin.z + Math.sin(phi) * r);
    }
  }
  // 中心
  spawn(origin.x, origin.z);
}
