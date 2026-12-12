import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import {
  MotionOutput,
  MotionSnapshot,
  predictPlayerFreeVelocity,
} from "../../../../core";
import { getPlayerAxisModels } from "../../../../core/physics/player-axis-model";
import { EPSILON, PLAYER_CHEST_HEIGHT_OFFSET } from "../../constants";
import { getDirectionAndDistance } from "../../math/physics-utils";
import {
  MAGNET_ARRIVAL_MIN_SPEED,
  MAGNET_ARRIVAL_STOP_OFFSET,
} from "./config";
import {
  MagnetContactAxis,
  MagnetForceMode,
  MagnetPhysicsConfig,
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

/** 吸引の速さの倍率（設定の関数が 0 以上の有限の値を返さなければ 1） */
export function speedScaleFor(config: MagnetPhysicsConfig, snapshot: Pick<MotionSnapshot, "situation">): number {
  const k = config.attractSpeedScale(snapshot.situation);
  return Number.isFinite(k) && k >= 0 ? k : 1;
}

/**
 * 距離ゾーン effectRatio(r) に基づき、マグネットフックの吸引・反発を MotionSystem に出力します。
 * - attract: 初速→加速の無重力ランプ補間（吸着中の保持は hold-stick.ts で処理）
 * - repel: 初回バースト (1/r) ＋ 5tick後から持続反発 (1/r²)
 */
export function contributeMagnetHookshotMotion(
  snapshot: MotionSnapshot,
  out: MotionOutput,
  mode: MagnetForceMode,
  anchor: Vector3,
  isEntryTick: boolean,
  attractHoldTicks: number,
  repelHoldTicks: number,
  config: MagnetPhysicsConfig,
): void {
  if (mode === "none") return;

  const chestPos: Vector3 = {
    x: snapshot.position.x,
    y: snapshot.position.y + PLAYER_CHEST_HEIGHT_OFFSET,
    z: snapshot.position.z,
  };

  const { dir, distance } = getDirectionAndDistance(chestPos, anchor);
  const effectRatio = calculateMagnetEffectRatio(distance, config);
  if (effectRatio <= EPSILON) return;

  const currentVel = snapshot.velocity;
  const medium = snapshot.medium;
  const onGround = snapshot.onGround;
  const predictedVel = predictPlayerFreeVelocity(currentVel, medium, onGround);
  const gravityDrop = -getPlayerAxisModels(medium, currentVel.y, onGround, {
    holdGravityBias: 0,
  }).y.offset;

  if (mode === "attract") {
    // 引っ張る速さは状況で変える（倍率は設定の attractSpeedScale）。状況は MotionSystem が抵抗・重力を選ぶのと同じ判定
    // （snapshot.situation）を使い、媒質を自分で判定しない。今の速度を引き継ぐので、出力ではなく設定値に掛ける
    const k = speedScaleFor(config, snapshot);
    const initialSpeed = config.attractInitialSpeed * k;
    const rawNextSpeed = isEntryTick
      ? initialSpeed
      : Math.min(
          config.attractMaxSpeed * k,
          Math.max(Vector3Utils.dot(currentVel, dir), initialSpeed) +
            config.attractAccel * k,
        );
    const maxArrivalSpeed = Math.max(
      MAGNET_ARRIVAL_MIN_SPEED,
      distance - MAGNET_ARRIVAL_STOP_OFFSET,
    );
    const nextSpeed = Math.min(rawNextSpeed, maxArrivalSpeed);
    const desiredVel = Vector3Utils.scale(dir, nextSpeed);
    let targetVel = Vector3Utils.lerp(predictedVel, desiredVel, effectRatio);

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
    out.target({
      axes: "xyz",
      approach: () => targetVel,
    });
    return;
  }

  const outDir =
    distance >= EPSILON ? Vector3Utils.scale(dir, -1) : { x: 0, y: 1, z: 0 };
  const clampedR = Math.max(distance, Math.max(config.repelRefDistance, EPSILON));
  const inverseDistScale = config.repelRefDistance / clampedR;

  if (isEntryTick) {
    const burstFactor = inverseDistScale * effectRatio;
    const delta = Vector3Utils.scale(outDir, config.repelBurstSpeed * burstFactor);
    out.addVelocity(delta);
  } else if (repelHoldTicks >= config.repelSustainDelayTicks) {
    const sustainFactor = inverseDistScale * inverseDistScale * effectRatio;
    const delta = Vector3Utils.scale(outDir, config.repelSustainAccel * sustainFactor);
    out.addVelocity(delta);
  }
}
