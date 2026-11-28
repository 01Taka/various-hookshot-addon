import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { MINECRAFT_GRAVITY } from "addon-utils";
import { EPSILON } from "../../constants";
import { OrbitPhysicsConfig } from "./type";

export interface VelocityDecomposition {
  radialDir: Vector3;
  radialSpeed: number;
  tangentialVel: Vector3;
  tangentialSpeed: number;
}

export interface OrbitFrame {
  sliceCenter: Vector3;
  sliceAxisA: number;
  sliceAxisB: number;
  radialDir: Vector3;
  tangentDir: Vector3;
  idealPos: Vector3;
  idealRadius: number;
  phaseAngle: number;
  localSpeed: number;
  sagDistance: number;
  centrifugalAccel: number;
  centrifugalRatio: number;
}

export interface EllipseSetup {
  axisA: Vector3;
  axisB: Vector3;
  semiMajorAxis: number;
  semiMinorAxis: number;
  meanRadius: number;
  ellipseTangentDir: Vector3;
}

/**
 * プレイヤー速度をアンカー方向（動径成分 v_r）と垂直成分（接線成分 v_t）に分解します。
 */
export function decomposeEntryVelocity(
  velocity: Vector3,
  playerPos: Vector3,
  anchor: Vector3,
  fallbackNormal?: Vector3,
): VelocityDecomposition {
  const diff = Vector3Utils.subtract(playerPos, anchor);
  const dist = Vector3Utils.magnitude(diff);
  const radialDir =
    dist > EPSILON
      ? Vector3Utils.scale(diff, 1 / dist)
      : Vector3Utils.normalize(fallbackNormal ?? { x: 0, y: 1, z: 0 });

  const radialSpeed = Vector3Utils.dot(velocity, radialDir);
  const tangentialVel = Vector3Utils.subtract(
    velocity,
    Vector3Utils.scale(radialDir, radialSpeed),
  );
  const tangentialSpeed = Vector3Utils.magnitude(tangentialVel);

  return {
    radialDir,
    radialSpeed,
    tangentialVel,
    tangentialSpeed,
  };
}

/**
 * 突入時の動径方向・接線方向ベクトルから、3D公転軌道面の法線ベクトルを確定します。
 * (orbitNormal × radialDir = tangentDir となる右手系)
 */
export function computeOrbitPlaneNormal(
  radialDir: Vector3,
  tangentDir: Vector3,
): Vector3 {
  const cross = Vector3Utils.cross(radialDir, tangentDir);
  const mag = Vector3Utils.magnitude(cross);
  if (mag > EPSILON) {
    return Vector3Utils.scale(cross, 1 / mag);
  }
  return { x: 0, y: 1, z: 0 };
}

/**
 * 2つの単位ベクトル間を球面線形補間 (Slerp) します。
 */
export function slerpUnitVectors(
  from: Vector3,
  to: Vector3,
  t: number,
): Vector3 {
  const clampedT = Math.max(0, Math.min(1, t));
  const dot = Math.max(-1, Math.min(1, Vector3Utils.dot(from, to)));
  if (dot > 0.9995) {
    const lerped = {
      x: from.x + (to.x - from.x) * clampedT,
      y: from.y + (to.y - from.y) * clampedT,
      z: from.z + (to.z - from.z) * clampedT,
    };
    const mag = Vector3Utils.magnitude(lerped);
    return mag > EPSILON ? Vector3Utils.scale(lerped, 1 / mag) : to;
  }

  // 反平行（180度反対）の場合は外積で直交軸を作る
  if (dot < -0.9995) {
    const ortho =
      Math.abs(from.y) < 0.9
        ? Vector3Utils.cross(from, { x: 0, y: 1, z: 0 })
        : Vector3Utils.cross(from, { x: 1, y: 0, z: 0 });
    const orthoNorm = Vector3Utils.normalize(ortho);
    const theta = Math.PI * clampedT;
    return Vector3Utils.normalize({
      x: from.x * Math.cos(theta) + orthoNorm.x * Math.sin(theta),
      y: from.y * Math.cos(theta) + orthoNorm.y * Math.sin(theta),
      z: from.z * Math.cos(theta) + orthoNorm.z * Math.sin(theta),
    });
  }

  const theta = Math.acos(dot);
  const sinTheta = Math.sin(theta);
  const wFrom = Math.sin((1 - clampedT) * theta) / sinTheta;
  const wTo = Math.sin(clampedT * theta) / sinTheta;

  return Vector3Utils.normalize({
    x: from.x * wFrom + to.x * wTo,
    y: from.y * wFrom + to.y * wTo,
    z: from.z * wFrom + to.z * wTo,
  });
}

/**
 * 突入時の接線速度が微小な場合に、プレイヤーの視線方向からフォールバックの接線方向を決定します。
 */
export function resolveEntryTangentDir(
  radialDir: Vector3,
  tangentialVel: Vector3,
  tangentialSpeed: number,
  tangentDeadzone: number,
  viewDir: Vector3,
): Vector3 {
  if (tangentialSpeed > tangentDeadzone) {
    return Vector3Utils.scale(tangentialVel, 1 / tangentialSpeed);
  }

  const radialProj = Vector3Utils.dot(viewDir, radialDir);
  const viewPerp = Vector3Utils.subtract(
    viewDir,
    Vector3Utils.scale(radialDir, radialProj),
  );
  const viewPerpMag = Vector3Utils.magnitude(viewPerp);
  if (viewPerpMag > EPSILON) {
    return Vector3Utils.scale(viewPerp, 1 / viewPerpMag);
  }

  const fallbackAxis =
    Math.abs(radialDir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  return Vector3Utils.normalize(Vector3Utils.cross(radialDir, fallbackAxis));
}

/**
 * 案A: 水平成分を優先し、縦速度支配時・真上/真下アンカー時のみ斜め/縦の3D軌道を許可して
 * 軌道面法線と目標接線方向を決定します。
 */
export function resolveOrbitPlaneAndTangent(
  radialDir: Vector3,
  velocity: Vector3,
  tangentialVel: Vector3,
  tangentialSpeed: number,
  viewDir: Vector3,
  physics: OrbitPhysicsConfig,
): { orbitNormal: Vector3; tangentDir: Vector3 } {
  const horizontalSpeed = Math.hypot(velocity.x, velocity.z);
  const verticalSpeed = Math.abs(velocity.y);
  const isVerticalDominant =
    horizontalSpeed <= physics.tangentDeadzone ||
    verticalSpeed > horizontalSpeed * physics.verticalDominanceRatio;
  const isNearVerticalAnchor =
    Math.abs(radialDir.y) > physics.verticalAnchorThreshold;

  if (!isVerticalDominant && !isNearVerticalAnchor) {
    // 水平優先: プレイヤーとアンカーを結ぶ動径ベクトルを含みつつ最も水平な平面の法線を作る
    // cross(r, v).y = r.z * v.x - r.x * v.z で回転の向き（上向き/下向き法線）を決定
    let crossY = radialDir.z * velocity.x - radialDir.x * velocity.z;
    if (Math.abs(crossY) <= EPSILON) {
      crossY = radialDir.z * viewDir.x - radialDir.x * viewDir.z;
    }
    const signY = crossY >= 0 ? 1 : -1;
    const up = { x: 0, y: signY, z: 0 };
    const dotUpR = Vector3Utils.dot(up, radialDir);
    const flatNormal = Vector3Utils.subtract(
      up,
      Vector3Utils.scale(radialDir, dotUpR),
    );
    const flatMag = Vector3Utils.magnitude(flatNormal);
    if (flatMag > EPSILON) {
      const orbitNormal = Vector3Utils.scale(flatNormal, 1 / flatMag);
      const tangentDir = Vector3Utils.normalize(
        Vector3Utils.cross(orbitNormal, radialDir),
      );
      return { orbitNormal, tangentDir };
    }
  }

  // 必然のケース（急降下/急上昇・真上/真下アンカー）のみ 3D 軌道面を使用
  const tangentDir = resolveEntryTangentDir(
    radialDir,
    tangentialVel,
    tangentialSpeed,
    physics.tangentDeadzone,
    viewDir,
  );
  const orbitNormal = computeOrbitPlaneNormal(radialDir, tangentDir);
  return { orbitNormal, tangentDir };
}

/**
 * 遠心力加速度 (v^2 / R) を計算します。
 */
export function calculateCentrifugalAccel(
  orbitSpeed: number,
  radius: number,
): number {
  return (orbitSpeed * orbitSpeed) / Math.max(radius, EPSILON);
}

/**
 * 半径変更時の角運動量保存則に基づく周回速度の更新値を計算します。
 */
export function scaleSpeedForRadiusChange(
  prevSpeed: number,
  prevRadius: number,
  nextRadius: number,
  exponent: number,
): number {
  if (prevRadius <= EPSILON || nextRadius <= EPSILON) return prevSpeed;
  return prevSpeed * Math.pow(prevRadius / nextRadius, exponent);
}

/**
 * 突入時点で遠心力が解除閾値を超えている場合、6 ticks 後の目標半径と毎Tick拡張速度を算出します。
 */
export function calculateAutoExpandParams(
  orbitSpeed: number,
  currentRadius: number,
  physics: OrbitPhysicsConfig,
): { remainingTicks: number; speedPerTick: number } {
  const initialCentrifugal = calculateCentrifugalAccel(orbitSpeed, currentRadius);
  if (initialCentrifugal <= physics.detachCentrifugalThreshold) {
    return { remainingTicks: 0, speedPerTick: 0 };
  }

  // 角運動量保存 (v * R^e = const) を考慮して遠心力が閾値に収まる目標半径を求める:
  // v(R)^2 / R = v0^2 * (R0/R)^(2e) / R = threshold => R^(2e+1) = v0^2 * R0^(2e) / threshold
  const power = 2 * physics.momentumExponent + 1;
  const targetRadius = Math.min(
    physics.maxOrbitRadius,
    Math.pow(
      (orbitSpeed *
        orbitSpeed *
        Math.pow(currentRadius, 2 * physics.momentumExponent)) /
        physics.detachCentrifugalThreshold,
      1 / power,
    ),
  );

  const requiredDelta = Math.max(0, targetRadius - currentRadius);
  const speedPerTick = Math.min(
    physics.maxAutoExpandSpeedPerTick,
    requiredDelta / physics.autoExpandTicks,
  );

  return {
    remainingTicks: physics.autoExpandTicks,
    speedPerTick,
  };
}

/**
 * 突入時の動径・接線速度から、アンカーを重心（中心）とする楕円軌道の軸と長短半径を算出します。
 * 常に長軸を突入時の動径方向 (radialDir) に固定し、長半径 a = initialDistance として短半径 b を縮めます。
 */
export function computeEntryEllipse(
  radialDir: Vector3,
  tangentDir: Vector3,
  _orbitNormal: Vector3,
  initialDistance: number,
  radialSpeed: number,
  tangentialSpeed: number,
  physics: OrbitPhysicsConfig,
): EllipseSetup {
  const absRadial = Math.abs(radialSpeed);
  const radialRatio =
    absRadial / Math.max(absRadial + Math.abs(tangentialSpeed), EPSILON);
  const e = Math.min(
    physics.maxEllipticity,
    radialRatio * physics.ellipticityScale,
  );

  const a = initialDistance;
  const b =
    e <= 0.03
      ? initialDistance
      : Math.max(
          physics.minRadius * 0.75,
          initialDistance * ((1 - e) / (1 + e)),
        );

  return {
    axisA: radialDir,
    axisB: tangentDir,
    semiMajorAxis: a,
    semiMinorAxis: b,
    meanRadius: (a + b) * 0.5,
    ellipseTangentDir: tangentDir,
  };
}

/**
 * 現在のプレイヤー位置・アンカー・楕円パラメータ・緯度角から、3D楕円球上の輪切り軌道フレームを計算します。
 */
export function evaluateOrbitFrame(
  playerPos: Vector3,
  anchor: Vector3,
  orbitNormal: Vector3,
  axisA: Vector3,
  axisB: Vector3,
  semiMajorAxis: number,
  semiMinorAxis: number,
  latitudeAngle: number,
  lastPlaneRadialDir: Vector3,
  orbitSpeed: number,
  detachCentrifugalThreshold: number,
  minRadius: number = 2.0,
  polarFlattenScale: number = 0.45,
  maxPoleHeight: number = 9.0,
): OrbitFrame {
  const aBase = Math.max(EPSILON, semiMajorAxis);
  const bBase = Math.max(EPSILON, semiMinorAxis);
  const meanRadius = Math.max(EPSILON, (aBase + bBase) * 0.5);

  const cosLat = Math.cos(latitudeAngle);
  const sinLat = Math.sin(latitudeAngle);
  const poleDir =
    orbitNormal.y >= 0 ? orbitNormal : Vector3Utils.scale(orbitNormal, -1);
  const polarRadius = Math.min(maxPoleHeight, meanRadius * polarFlattenScale);
  const sliceCenter =
    Math.abs(sinLat) > EPSILON
      ? Vector3Utils.add(
          anchor,
          Vector3Utils.scale(poleDir, polarRadius * sinLat),
        )
      : anchor;

  const minSliceRadius = Math.max(0.5, minRadius * 0.5);
  const a = Math.max(minSliceRadius, aBase * cosLat);
  const b = Math.max(minSliceRadius, bBase * cosLat);
  const sliceMeanRadius = Math.max(EPSILON, (a + b) * 0.5);

  const rel = Vector3Utils.subtract(playerPos, sliceCenter);

  const xa = Vector3Utils.dot(rel, axisA);
  const xb = Vector3Utils.dot(rel, axisB);
  const phaseAngle =
    Math.abs(xa) > EPSILON || Math.abs(xb) > EPSILON
      ? Math.atan2(xb / b, xa / a)
      : Math.atan2(
          Vector3Utils.dot(lastPlaneRadialDir, axisB) / b,
          Vector3Utils.dot(lastPlaneRadialDir, axisA) / a,
        );

  const cosP = Math.cos(phaseAngle);
  const sinP = Math.sin(phaseAngle);

  const idealOffset = {
    x: a * cosP * axisA.x + b * sinP * axisB.x,
    y: a * cosP * axisA.y + b * sinP * axisB.y,
    z: a * cosP * axisA.z + b * sinP * axisB.z,
  };
  const idealRadius = Vector3Utils.magnitude(idealOffset);
  const radialDir =
    idealRadius > EPSILON
      ? Vector3Utils.scale(idealOffset, 1 / idealRadius)
      : Vector3Utils.normalize(lastPlaneRadialDir);

  const rawTau = {
    x: -a * sinP * axisA.x + b * cosP * axisB.x,
    y: -a * sinP * axisA.y + b * cosP * axisB.y,
    z: -a * sinP * axisA.z + b * cosP * axisB.z,
  };
  const tauMag = Vector3Utils.magnitude(rawTau);
  const tangentDir =
    tauMag > EPSILON
      ? Vector3Utils.scale(rawTau, 1 / tauMag)
      : Vector3Utils.normalize(Vector3Utils.cross(orbitNormal, radialDir));

  // 重心型楕円の調和振動子速度: v(phi) = orbitSpeed * |tau| / sliceMeanRadius
  const localSpeed = orbitSpeed * (tauMag / sliceMeanRadius);

  const idealPos = Vector3Utils.add(sliceCenter, idealOffset);
  const sagDistance = idealPos.y - playerPos.y;
  const centrifugalAccel = calculateCentrifugalAccel(localSpeed, idealRadius);
  const centrifugalRatio =
    detachCentrifugalThreshold > EPSILON
      ? centrifugalAccel / detachCentrifugalThreshold
      : 0;

  return {
    sliceCenter,
    sliceAxisA: a,
    sliceAxisB: b,
    radialDir,
    tangentDir,
    idealPos,
    idealRadius,
    phaseAngle,
    localSpeed,
    sagDistance,
    centrifugalAccel,
    centrifugalRatio,
  };
}

/**
 * 周回中の目標速度ベクトルを計算します。
 */
export function calculateOrbitTargetVelocity(
  playerPos: Vector3,
  currentVel: Vector3,
  anchor: Vector3,
  orbitNormal: Vector3,
  axisA: Vector3,
  axisB: Vector3,
  semiMajorAxis: number,
  semiMinorAxis: number,
  latitudeAngle: number,
  lastPlaneRadialDir: Vector3,
  orbitSpeed: number,
  physics: OrbitPhysicsConfig,
): Vector3 {
  const frame = evaluateOrbitFrame(
    playerPos,
    anchor,
    orbitNormal,
    axisA,
    axisB,
    semiMajorAxis,
    semiMinorAxis,
    latitudeAngle,
    lastPlaneRadialDir,
    orbitSpeed,
    physics.detachCentrifugalThreshold,
    physics.minRadius,
    physics.polarFlattenScale,
    physics.maxPoleHeight,
  );

  // 高速側: 遠心力が解除閾値に近づくほど外側へオフセットして危険度を視認させる
  const clampedRatio = Math.min(1, Math.max(0, frame.centrifugalRatio));
  const gravCancel =
    frame.centrifugalAccel >= physics.lowCentrifugalThreshold
      ? 1.0
      : Math.pow(
          Math.max(0, frame.centrifugalAccel) /
            Math.max(physics.lowCentrifugalThreshold, EPSILON),
          2,
        );

  const outwardOffset =
    gravCancel >= 1.0
      ? physics.maxOutwardVisualOffset * clampedRatio * clampedRatio
      : 0;

  const rel = Vector3Utils.subtract(playerPos, frame.sliceCenter);
  const currentRadialDist = Vector3Utils.dot(rel, frame.radialDir);
  const targetRadialDist = frame.idealRadius + outwardOffset;
  const radialSpeedCorrection =
    (targetRadialDist - currentRadialDist) * physics.radialSpringGain;

  const orbitVelX =
    frame.tangentDir.x * frame.localSpeed +
    frame.radialDir.x * radialSpeedCorrection;
  const orbitVelZ =
    frame.tangentDir.z * frame.localSpeed +
    frame.radialDir.z * radialSpeedCorrection;

  // Y軸: 適正〜高速域は重力100%打ち消し + 軌道高さへの復元力（負の重力）
  // 緯度移動時（latitudeAngle != 0）は重力100%打ち消し域で常に目標緯度高さへ追従させる
  let restoreY = 0;
  if (
    frame.centrifugalAccel > physics.restorationCentrifugalThreshold ||
    (gravCancel >= 1.0 && Math.abs(latitudeAngle) > EPSILON)
  ) {
    const heightError = frame.idealPos.y - playerPos.y;
    restoreY = Math.max(
      -physics.maxRestorationAccel,
      Math.min(physics.maxRestorationAccel, heightError * physics.restorationGain),
    );
  }

  const idealOrbitVelY =
    frame.tangentDir.y * frame.localSpeed +
    frame.radialDir.y * radialSpeedCorrection +
    restoreY;
  const freefallVelY = currentVel.y - MINECRAFT_GRAVITY;
  const orbitVelY =
    gravCancel * idealOrbitVelY + (1 - gravCancel) * freefallVelY;

  return {
    x: orbitVelX,
    y: orbitVelY,
    z: orbitVelZ,
  };
}
