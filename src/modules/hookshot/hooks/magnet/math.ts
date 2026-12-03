import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import {
  calculatePlayerVelocityImpulse,
  getPlayerStep,
  predictPlayerFreeVelocity,
  readPlayerMedium,
} from "../../../../lib/addon-utils";
import { EPSILON, PLAYER_CHEST_HEIGHT_OFFSET } from "../../constants";
import { getDirectionAndDistance } from "../../math/physics-utils";
import {
  MAGNET_ARRIVAL_MIN_SPEED,
  MAGNET_ARRIVAL_STOP_OFFSET,
  MAGNET_STICK_ALIGN_GAIN,
  MAGNET_STICK_ALIGN_MAX_SPEED,
  MAGNET_STICK_LOCK_PRESS_SPEED,
} from "./config";
import {
  MagnetContactAxis,
  MagnetForceMode,
  MagnetPhysicsConfig,
  MagnetStuckPhase,
} from "./type";

/**
 * 距離 r に応じた効果倍率 effectRatio(r) を返します。
 * - 0 〜 fullEffectDistance (50m): 1.0
 * - fullEffectDistance 〜 zeroEffectDistance (80m): 1.0 → 0.0 へ smoothstep 減衰
 * - zeroEffectDistance 以上: 0.0
 */
export function calculateMagnetEffectRatio(
  distance: number,
  config: MagnetPhysicsConfig,
): number {
  if (distance <= config.fullEffectDistance) {
    return 1.0;
  }
  if (distance >= config.zeroEffectDistance) {
    return 0.0;
  }
  const span = Math.max(
    config.zeroEffectDistance - config.fullEffectDistance,
    EPSILON,
  );
  const t = (distance - config.fullEffectDistance) / span;
  return 1 - t * t * (3 - 2 * t);
}

/**
 * プレイヤー胸位置からアンカー中心への差分から、接触が想定される面の垂直軸方向と表面距離を算出します。
 */
export function resolveMagnetContactAxis(
  chestPos: Vector3,
  anchor: Vector3,
): MagnetContactAxis {
  const toAnchor = Vector3Utils.subtract(anchor, chestPos);
  const ax = Math.abs(toAnchor.x);
  const ay = Math.abs(toAnchor.y);
  const az = Math.abs(toAnchor.z);

  if (ax >= ay && ax >= az) {
    return {
      dir: { x: Math.sign(toAnchor.x) || 1, y: 0, z: 0 },
      surfaceDist: 0.3,
    };
  }
  if (az >= ax && az >= ay) {
    return {
      dir: { x: 0, y: 0, z: Math.sign(toAnchor.z) || 1 },
      surfaceDist: 0.3,
    };
  }
  const signY = Math.sign(toAnchor.y) || 1;
  return {
    dir: { x: 0, y: signY, z: 0 },
    surfaceDist: signY > 0 ? 0.8 : 1.0,
  };
}

/**
 * 接触軸方向 (±X / ±Y / ±Z) に応じたアンカー相対の6パターン固定座標を算出します。
 */
export function calculateMagnetFixedStickLocation(
  anchor: Vector3,
  contactDir: Vector3,
): Vector3 {
  if (contactDir.x !== 0) {
    return {
      x: anchor.x - contactDir.x * 0.8,
      y: anchor.y - 1.0,
      z: anchor.z,
    };
  }
  if (contactDir.z !== 0) {
    return {
      x: anchor.x,
      y: anchor.y - 1.0,
      z: anchor.z - contactDir.z * 0.8,
    };
  }
  return {
    x: anchor.x,
    y: contactDir.y > 0 ? anchor.y - 2.32 : anchor.y + 0.5,
    z: anchor.z,
  };
}

/**
 * 距離ゾーン effectRatio(r) に基づき、マグネットフックの毎Tickインパルスを計算します。
 * - attract: 通常は初速→加速の無重力ランプ補間、吸着固定中は3段階 (damping/aligning/locked)
 * - repel: 初回バースト (1/r) ＋ 5tick後から持続反発 (1/r²)
 */
export function calculateMagnetHookshot(
  player: Player,
  anchor: Vector3,
  mode: MagnetForceMode,
  isEntryTick: boolean,
  isStuck: boolean,
  stuckPhase: MagnetStuckPhase | undefined,
  stuckLocation: Vector3 | undefined,
  stuckContactDir: Vector3 | undefined,
  attractHoldTicks: number,
  repelHoldTicks: number,
  config: MagnetPhysicsConfig,
): Vector3 {
  if (mode === "none") {
    return { x: 0, y: 0, z: 0 };
  }

  const chestPos: Vector3 = {
    x: player.location.x,
    y: player.location.y + PLAYER_CHEST_HEIGHT_OFFSET,
    z: player.location.z,
  };

  const { dir, distance } = getDirectionAndDistance(chestPos, anchor);
  const effectRatio = calculateMagnetEffectRatio(distance, config);
  if (effectRatio <= EPSILON) {
    return { x: 0, y: 0, z: 0 };
  }

  // 計測したプレイヤーの物理（水中・低速落下・接地）で、次の tick の速度を目標にする
  const currentVel = player.getVelocity();
  const medium = readPlayerMedium(player);
  const onGround = player.isOnGround;
  const predictedVel = predictPlayerFreeVelocity(currentVel, medium, onGround);
  // 何もしないときに 1 tick で重力が速度を下げる量（空中 0.0784、低速落下中 0.0098、水中 0.005）
  const gravityDrop = -getPlayerStep(medium, currentVel.y, onGround).vertical.offset;

  let targetVel: Vector3;

  if (mode === "attract") {
    if (isStuck) {
      if (stuckPhase === "aligning" && stuckLocation) {
        const offset = Vector3Utils.subtract(stuckLocation, player.location);
        const rawVel = Vector3Utils.scale(offset, MAGNET_STICK_ALIGN_GAIN);
        const rawSpeed = Vector3Utils.magnitude(rawVel);
        targetVel =
          rawSpeed > MAGNET_STICK_ALIGN_MAX_SPEED && rawSpeed > EPSILON
            ? Vector3Utils.scale(
                rawVel,
                MAGNET_STICK_ALIGN_MAX_SPEED / rawSpeed,
              )
            : rawVel;
      } else if (stuckPhase === "locked" && stuckContactDir) {
        targetVel = Vector3Utils.scale(
          stuckContactDir,
          MAGNET_STICK_LOCK_PRESS_SPEED,
        );
      } else {
        targetVel = { x: 0, y: 0, z: 0 };
      }
    } else {
      const rawNextSpeed = isEntryTick
        ? config.attractInitialSpeed
        : Math.min(
            config.attractMaxSpeed,
            Math.max(Vector3Utils.dot(currentVel, dir), config.attractInitialSpeed) +
              config.attractAccel,
          );
      // 次の1Tickでアンカーを通り過ぎる場合のみ、ブロック表面手前までに速度をクランプ
      const maxArrivalSpeed = Math.max(
        MAGNET_ARRIVAL_MIN_SPEED,
        distance - MAGNET_ARRIVAL_STOP_OFFSET,
      );
      const nextSpeed = Math.min(rawNextSpeed, maxArrivalSpeed);
      const desiredVel = Vector3Utils.scale(dir, nextSpeed);
      targetVel = Vector3Utils.lerp(predictedVel, desiredVel, effectRatio);

      // 無重力化率を時間経過で 35% → 100%（20 ticks）へランプアップ
      const timeProgress = Math.min(
        1,
        attractHoldTicks / Math.max(config.attractGravityCancelRampTicks, 1),
      );
      const timeFactor =
        config.attractGravityCancelStart +
        (1 - config.attractGravityCancelStart) * timeProgress;
      const gravityCancelRatio = timeFactor * effectRatio;
      const remainingGravityY = (effectRatio - gravityCancelRatio) * gravityDrop;
      targetVel = {
        ...targetVel,
        y: targetVel.y - remainingGravityY,
      };
    }
  } else {
    const outDir =
      distance >= EPSILON ? Vector3Utils.scale(dir, -1) : { x: 0, y: 1, z: 0 };
    const clampedR = Math.max(distance, Math.max(config.repelRefDistance, EPSILON));
    const inverseDistScale = config.repelRefDistance / clampedR;

    if (isEntryTick) {
      const burstFactor = inverseDistScale * effectRatio;
      targetVel = Vector3Utils.add(
        predictedVel,
        Vector3Utils.scale(outDir, config.repelBurstSpeed * burstFactor),
      );
    } else if (repelHoldTicks >= config.repelSustainDelayTicks) {
      const sustainFactor = inverseDistScale * inverseDistScale * effectRatio;
      targetVel = Vector3Utils.add(
        predictedVel,
        Vector3Utils.scale(outDir, config.repelSustainAccel * sustainFactor),
      );
    } else {
      return { x: 0, y: 0, z: 0 };
    }
  }

  return calculatePlayerVelocityImpulse({
    targetVelocity: targetVel,
    velocity: currentVel,
    medium,
    onGround,
  });
}
