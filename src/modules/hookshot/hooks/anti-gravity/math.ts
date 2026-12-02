import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { MINECRAFT_DRAG } from "../../../../lib/addon-utils";
import { EPSILON } from "../../constants";
import {
  AntiGravityBrakeConfig,
  AntiGravityFieldConfig,
  AntiGravityHoverConfig,
  AntiGravityRedirectConfig,
  AntiGravityResidual,
} from "./type";

/** バニラ重力の向き */
export const VANILLA_GRAVITY_DIR: Vector3 = { x: 0, y: -1, z: 0 };

/**
 * ベクトルの成分が最も大きい軸の向き（東西南北上下の6方向の単位ベクトル）を返します。
 * 同じ大きさなら縦（y）を優先します。ゼロベクトルなら真下を返します。
 */
export function toDominantAxis(v: Vector3): Vector3 {
  const ax = Math.abs(v.x);
  const ay = Math.abs(v.y);
  const az = Math.abs(v.z);
  if (Math.max(ax, ay, az) < EPSILON) return VANILLA_GRAVITY_DIR;
  if (ay >= ax && ay >= az) return { x: 0, y: Math.sign(v.y), z: 0 };
  if (ax >= az) return { x: Math.sign(v.x), y: 0, z: 0 };
  return { x: 0, y: 0, z: Math.sign(v.z) };
}

/** 重力の向きが縦（真上・真下）かどうか */
export function isVerticalDir(dir: Vector3): boolean {
  return Math.abs(dir.y) > 0.5;
}

/** 展開してからの経過 tick t での円柱の半径 R(t) */
export function getCylinderRadius(
  elapsedTicks: number,
  config: AntiGravityFieldConfig,
): number {
  const progress = Math.min(
    1,
    Math.max(0, elapsedTicks / Math.max(config.durationTicks, 1)),
  );
  return (
    config.cylinderRadiusMin +
    (config.cylinderRadiusMax - config.cylinderRadiusMin) * progress
  );
}

/**
 * 点が円柱の中にあるかを返します。
 * 円柱の軸は center から axisDir へ長さ length、半径 radius。
 */
export function isInsideCylinder(
  point: Vector3,
  center: Vector3,
  axisDir: Vector3,
  radius: number,
  length: number,
): boolean {
  const rel = Vector3Utils.subtract(point, center);
  const along = Vector3Utils.dot(rel, axisDir);
  if (along < 0 || along > length) return false;
  const radial = Vector3Utils.magnitude(
    Vector3Utils.subtract(rel, Vector3Utils.scale(axisDir, along)),
  );
  return radial <= radius;
}

/**
 * 反発で曲げる割合 r(t)。展開から holdTicks は 1、その後 fadeTicks で 0 まで線形に下がります。
 */
export function getRedirectRatio(
  elapsedTicks: number,
  config: AntiGravityRedirectConfig,
): number {
  if (elapsedTicks <= config.holdTicks) return 1;
  if (config.fadeTicks <= 0) return 0;
  return Math.max(0, 1 - (elapsedTicks - config.holdTicks) / config.fadeTicks);
}

/**
 * 反発の曲げ終わりの速度 v_end = (1 - r)·v0 + r·|v0|·N
 */
export function calculateRedirectEndVelocity(
  velocity: Vector3,
  gravityDir: Vector3,
  ratio: number,
): Vector3 {
  const speed = Vector3Utils.magnitude(velocity);
  return Vector3Utils.add(
    Vector3Utils.scale(velocity, 1 - ratio),
    Vector3Utils.scale(gravityDir, ratio * speed),
  );
}

/**
 * 反発で速度を曲げている途中の、k tick 目（1〜T）の速度を返します（線形）。
 */
export function calculateRedirectVelocity(
  fromVelocity: Vector3,
  toVelocity: Vector3,
  tick: number,
  totalTicks: number,
): Vector3 {
  const t = Math.min(1, tick / Math.max(totalTicks, 1));
  return Vector3Utils.add(
    fromVelocity,
    Vector3Utils.scale(Vector3Utils.subtract(toVelocity, fromVelocity), t),
  );
}

/** 重力の向きに応じた基準の浮く高さ */
export function getDefaultHoverHeight(
  gravityDir: Vector3,
  config: AntiGravityHoverConfig,
): number {
  return isVerticalDir(gravityDir)
    ? config.heightVertical
    : config.heightHorizontal;
}

/**
 * 浮く力の大きさ f（-N の向き）を返します。
 *   f = clamp(g + k·(h - d) + c·v_N, 0, f_max)
 * - distance: 床の面までの距離 d（面が見つからなければ Infinity）
 * - normalSpeed: 床の面へ向かう速度 v_N（正で近づいている）
 * 面が h + probeExtra より遠い、または浮く高さが 0 以下なら 0 を返します。
 */
export function calculateHoverAccel(
  distance: number,
  hoverHeight: number,
  normalSpeed: number,
  gravityMagnitude: number,
  config: AntiGravityHoverConfig,
): number {
  if (hoverHeight <= 0) return 0;
  if (!(distance <= hoverHeight + config.probeExtra)) return 0;
  const raw =
    gravityMagnitude +
    config.spring * (hoverHeight - distance) +
    config.damping * normalSpeed;
  return Math.min(config.maxAccel, Math.max(0, raw));
}

/**
 * 接近ブレーキをかけた後の v_N を返します。
 * v_N > v_b かつ d - v_N <= H_b のとき max(v_b, (1 - p)·v_N)、それ以外はそのまま。
 */
export function applyApproachBrake(
  normalSpeed: number,
  distance: number,
  config: AntiGravityBrakeConfig,
): number {
  if (normalSpeed <= config.speed) return normalSpeed;
  if (!(distance - normalSpeed <= config.height)) return normalSpeed;
  return Math.max(config.speed, (1 - config.ratio) * normalSpeed);
}

/**
 * 重力の軸を along、それ以外の2軸を across とした、各軸の空気抵抗を返します。
 */
export function getAxisDrag(
  gravityDir: Vector3,
  along: number,
  across: number,
): Vector3 {
  return {
    x: Math.abs(gravityDir.x) > 0.5 ? along : across,
    y: Math.abs(gravityDir.y) > 0.5 ? along : across,
    z: Math.abs(gravityDir.z) > 0.5 ? along : across,
  };
}

/** バニラの空中の空気抵抗（各軸） */
export const VANILLA_AIR_DRAG: Vector3 = {
  x: MINECRAFT_DRAG.air.xz,
  y: MINECRAFT_DRAG.air.y,
  z: MINECRAFT_DRAG.air.xz,
};

/** 2つのベクトルを線形補間します */
export function lerpVector(a: Vector3, b: Vector3, t: number): Vector3 {
  return Vector3Utils.add(a, Vector3Utils.scale(Vector3Utils.subtract(b, a), t));
}

/**
 * 残った重力の、今の重力と空気抵抗を返します。
 * 残留時間の間は記録したまま、減衰時間の間はバニラ重力・バニラの空気抵抗へ線形に近づけます。
 * fade は減衰の割合 u（0〜1）。
 */
export function getResidualPhysics(
  residual: AntiGravityResidual,
  config: AntiGravityFieldConfig,
): { gravity: Vector3; drag: Vector3; fade: number } {
  const fadeElapsed = residual.elapsedTicks - config.residualHoldTicks;
  const fade =
    fadeElapsed <= 0
      ? 0
      : Math.min(1, fadeElapsed / Math.max(config.residualFadeTicks, 1));
  const recordedDrag = getAxisDrag(
    residual.gravityDir,
    config.dragAlongGravity,
    config.dragAcrossGravity,
  );
  return {
    gravity: lerpVector(
      residual.gravity,
      Vector3Utils.scale(VANILLA_GRAVITY_DIR, config.gravityMagnitude),
      fade,
    ),
    drag: lerpVector(recordedDrag, VANILLA_AIR_DRAG, fade),
    fade,
  };
}

/** 残った重力の時間が終わったか */
export function isResidualFinished(
  residual: AntiGravityResidual,
  config: AntiGravityFieldConfig,
): boolean {
  return (
    residual.elapsedTicks >= config.residualHoldTicks + config.residualFadeTicks
  );
}

/**
 * 次 tick の速度を予測します（加速度を足してから各軸の空気抵抗を掛ける。バニラと同じ順）。
 */
export function stepVelocity(
  velocity: Vector3,
  acceleration: Vector3,
  drag: Vector3,
): Vector3 {
  return {
    x: (velocity.x + acceleration.x) * drag.x,
    y: (velocity.y + acceleration.y) * drag.y,
    z: (velocity.z + acceleration.z) * drag.z,
  };
}

/**
 * 速度の N 成分を newNormalSpeed に置き換えます（他の成分はそのまま）。
 */
export function replaceNormalComponent(
  velocity: Vector3,
  gravityDir: Vector3,
  newNormalSpeed: number,
): Vector3 {
  const current = Vector3Utils.dot(velocity, gravityDir);
  return Vector3Utils.add(
    velocity,
    Vector3Utils.scale(gravityDir, newNormalSpeed - current),
  );
}

/**
 * 軸 axisDir に垂直な単位ベクトル2本（円を描くための基底）を返します。
 */
export function getPerpendicularBasis(axisDir: Vector3): [Vector3, Vector3] {
  const helper =
    Math.abs(axisDir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const u = Vector3Utils.normalize(Vector3Utils.cross(axisDir, helper));
  const v = Vector3Utils.normalize(Vector3Utils.cross(axisDir, u));
  return [u, v];
}

/** プレイヤーの当たり判定（幅・高さ） */
export const PLAYER_HALF_WIDTH = 0.3;
export const PLAYER_HEIGHT = 1.8;

/**
 * 床の面までの距離を測る線の始点を返します。
 * 当たり判定の、重力の向き N に向いた側の面の四隅（inset だけ内側）と中心、
 * および中心を lookAhead だけずらした点（移動している向きの少し先）。
 * feet はプレイヤーの足元（player.location）。
 */
export function getHoverProbeOrigins(
  feet: Vector3,
  gravityDir: Vector3,
  inset: number,
  lookAhead: Vector3 | null,
): Vector3[] {
  const half = PLAYER_HALF_WIDTH - inset;
  const center: Vector3 = {
    x: feet.x + gravityDir.x * PLAYER_HALF_WIDTH,
    y:
      feet.y +
      (gravityDir.y < -0.5
        ? 0
        : gravityDir.y > 0.5
          ? PLAYER_HEIGHT
          : PLAYER_HEIGHT / 2),
    z: feet.z + gravityDir.z * PLAYER_HALF_WIDTH,
  };
  // 面の上の2方向（面の広がり）
  let spanA: Vector3;
  let spanB: Vector3;
  let halfA: number;
  let halfB: number;
  if (isVerticalDir(gravityDir)) {
    spanA = { x: 1, y: 0, z: 0 };
    spanB = { x: 0, y: 0, z: 1 };
    halfA = half;
    halfB = half;
  } else {
    spanA = { x: 0, y: 1, z: 0 };
    spanB =
      Math.abs(gravityDir.x) > 0.5 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    halfA = PLAYER_HEIGHT / 2 - inset;
    halfB = half;
  }
  const origins: Vector3[] = [center];
  for (const sa of [-1, 1]) {
    for (const sb of [-1, 1]) {
      origins.push(
        Vector3Utils.add(
          center,
          Vector3Utils.add(
            Vector3Utils.scale(spanA, sa * halfA),
            Vector3Utils.scale(spanB, sb * halfB),
          ),
        ),
      );
    }
  }
  if (lookAhead) origins.push(Vector3Utils.add(center, lookAhead));
  return origins;
}
