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
 * 突入位置 P0 が厳密に楕円上を通るように軸の向きを合わせます。
 */
export function computeEntryEllipse(
  radialDir: Vector3,
  tangentDir: Vector3,
  orbitNormal: Vector3,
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

  if (e <= 0.03) {
    return {
      axisA: radialDir,
      axisB: tangentDir,
      semiMajorAxis: initialDistance,
      semiMinorAxis: initialDistance,
      meanRadius: initialDistance,
      ellipseTangentDir: tangentDir,
    };
  }

  // phi0 = ±pi/4 に配置し、r(phi0) = initialDistance となるよう meanRadius を逆算
  const phi0 = radialSpeed >= 0 ? -Math.PI / 4 : Math.PI / 4;
  const meanRadius = Math.max(
    physics.minRadius,
    initialDistance / Math.sqrt(1 + e * e),
  );
  const a = Math.max(physics.minRadius, meanRadius * (1 + e));
  const b = Math.max(physics.minRadius * 0.75, meanRadius * (1 - e));

  const qA = a * Math.cos(phi0);
  const qB = b * Math.sin(phi0);
  const alpha0 = Math.atan2(qB, qA);
  const cosA = Math.cos(alpha0);
  const sinA = Math.sin(alpha0);

  // (cosA * axisA + sinA * axisB) = radialDir となるよう逆回転
  const axisA = Vector3Utils.normalize({
    x: cosA * radialDir.x - sinA * tangentDir.x,
    y: cosA * radialDir.y - sinA * tangentDir.y,
    z: cosA * radialDir.z - sinA * tangentDir.z,
  });
  const axisB = Vector3Utils.normalize(Vector3Utils.cross(orbitNormal, axisA));

  // 楕円上の phi0 における接線方向 (-a sin(phi0) u_a + b cos(phi0) u_b)
  const rawTau = {
    x: -a * Math.sin(phi0) * axisA.x + b * Math.cos(phi0) * axisB.x,
    y: -a * Math.sin(phi0) * axisA.y + b * Math.cos(phi0) * axisB.y,
    z: -a * Math.sin(phi0) * axisA.z + b * Math.cos(phi0) * axisB.z,
  };
  const tauMag = Vector3Utils.magnitude(rawTau);
  const ellipseTangentDir =
    tauMag > EPSILON ? Vector3Utils.scale(rawTau, 1 / tauMag) : tangentDir;

  return {
    axisA,
    axisB,
    semiMajorAxis: a,
    semiMinorAxis: b,
    meanRadius: (a + b) * 0.5,
    ellipseTangentDir,
  };
}

/**
 * 現在のプレイヤー位置・アンカー・楕円パラメータから、3D楕円軌道上の現在フレームを計算します。
 */
export function evaluateOrbitFrame(
  playerPos: Vector3,
  anchor: Vector3,
  orbitNormal: Vector3,
  axisA: Vector3,
  axisB: Vector3,
  semiMajorAxis: number,
  semiMinorAxis: number,
  lastPlaneRadialDir: Vector3,
  orbitSpeed: number,
  detachCentrifugalThreshold: number,
): OrbitFrame {
  const rel = Vector3Utils.subtract(playerPos, anchor);
  const a = Math.max(EPSILON, semiMajorAxis);
  const b = Math.max(EPSILON, semiMinorAxis);
  const meanRadius = Math.max(EPSILON, (a + b) * 0.5);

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

  // 重心型楕円の調和振動子速度: v(phi) = orbitSpeed * |tau| / meanRadius
  const localSpeed = orbitSpeed * (tauMag / meanRadius);

  const idealPos = Vector3Utils.add(anchor, idealOffset);
  const sagDistance = idealPos.y - playerPos.y;
  const centrifugalAccel = calculateCentrifugalAccel(localSpeed, idealRadius);
  const centrifugalRatio =
    detachCentrifugalThreshold > EPSILON
      ? centrifugalAccel / detachCentrifugalThreshold
      : 0;

  return {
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
    lastPlaneRadialDir,
    orbitSpeed,
    physics.detachCentrifugalThreshold,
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

  const rel = Vector3Utils.subtract(playerPos, anchor);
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
  // 低速域は重力打ち消し率が減衰し、重力で本来の軌道より下へ垂れ下がる
  let restoreY = 0;
  if (frame.centrifugalAccel > physics.restorationCentrifugalThreshold) {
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
