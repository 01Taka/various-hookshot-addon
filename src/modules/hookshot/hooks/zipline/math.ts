import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import { MotionOutput, MotionSnapshot } from "../../../../lib/addon-utils";
import { AIR_DRAG_BASE, EPSILON } from "../../constants";
import { calculatePendulumPumpAcceleration } from "../../math/steering-math";
import {
  ZiplineHookshotOptions,
  ZiplineRailStepInput,
  ZiplineRailStepResult,
} from "./type";

/**
 * レール上の1次元アンカー移動物理を計算します。
 * a_rail = F_input - g_rail * sin(theta) - mu * v_rail
 */
export function stepZiplineRailAnchor(
  input: ZiplineRailStepInput,
): ZiplineRailStepResult {
  const {
    railStart,
    railEnd,
    railLength,
    dimensionId,
    jumpPressed,
    sneakPressed,
    inputDirectionSign,
    isOnGround,
    playerLocation,
    config,
  } = input;

  if (railLength <= 0.0001) {
    return {
      railProgress: 0,
      railVelocity: 0,
      anchor: { ...railStart, dimensionId },
    };
  }

  const railVec = Vector3Utils.subtract(railEnd, railStart);
  const railDir = Vector3Utils.scale(railVec, 1 / railLength);
  const sinTheta = railDir.y;

  const isBraking = jumpPressed && sneakPressed;
  let inputAccel = 0;
  if (!isBraking) {
    if (jumpPressed) inputAccel += config.inputAccel * inputDirectionSign;
    if (sneakPressed) inputAccel -= config.inputAccel * inputDirectionSign;
  }

  const mu = isBraking ? config.brakeFriction : config.friction;
  let v = input.railVelocity;
  const accel = inputAccel - config.railGravity * sinTheta - mu * v;
  v += accel;

  // 最大速度クランプ
  if (v > config.maxRailSpeed) v = config.maxRailSpeed;
  if (v < -config.maxRailSpeed) v = -config.maxRailSpeed;

  // 入力なし＆ほぼ水平で微小速度なら停止へスナップ
  if (
    !jumpPressed &&
    !sneakPressed &&
    Math.abs(sinTheta) < 0.02 &&
    Math.abs(v) < config.stopSpeedThreshold
  ) {
    v = 0;
  }

  // 引っかかり時のアンカー待機:
  // アンカーとプレイヤー胴の距離が上限 (6.0m) を超えた場合、プレイヤーから離れる方向の移動を停止
  const currentPos = Vector3Utils.add(
    railStart,
    Vector3Utils.scale(railDir, input.railProgress),
  );
  const torsoPos: Vector3 = {
    x: playerLocation.x,
    y: playerLocation.y + config.torsoHeightOffset,
    z: playerLocation.z,
  };
  const toAnchor = Vector3Utils.subtract(currentPos, torsoPos);
  const distToTorso = Vector3Utils.magnitude(toAnchor);
  const outwardDot = Vector3Utils.dot(railDir, toAnchor);

  // 地上踏ん張り: 地面に立っており無入力（自動滑走・惰性のみ）で鎖が張った状態なら、
  // プレイヤーから離れる向きのアンカー移動を停止する
  if (
    isOnGround &&
    !jumpPressed &&
    !sneakPressed &&
    distToTorso >= config.tautChainLength &&
    v * outwardDot > 0
  ) {
    v = 0;
  }

  if (distToTorso > config.maxAnchorDistance) {
    // railDir と toAnchor の内積が正なら、+progress 方向がプレイヤーから離れる向き
    if (v * outwardDot > 0) {
      v = 0;
    }
  }

  let nextProgress = input.railProgress + v;
  if (nextProgress <= 0) {
    nextProgress = 0;
    if (v < 0) v = 0;
  } else if (nextProgress >= railLength) {
    nextProgress = railLength;
    if (v > 0) v = 0;
  }

  const nextAnchorPos = Vector3Utils.add(
    railStart,
    Vector3Utils.scale(railDir, nextProgress),
  );

  return {
    railProgress: nextProgress,
    railVelocity: v,
    anchor: {
      x: nextAnchorPos.x,
      y: nextAnchorPos.y,
      z: nextAnchorPos.z,
      dimensionId,
    },
  };
}

/**
 * ジップラインの吊り下げ鎖の拘束・ポンプ・分離ダンピングを MotionSystem へ出力します。
 */
export function contributeZiplineMotion(
  player: Player,
  anchor: Vector3,
  ropeLength: number,
  options: ZiplineHookshotOptions,
  snapshot: MotionSnapshot,
  out: MotionOutput,
): void {
  const diff = Vector3Utils.subtract(snapshot.position, anchor);
  const r = Vector3Utils.magnitude(diff);
  if (r < EPSILON) return;
  const normal = Vector3Utils.scale(diff, 1 / r);

  out.drag(
    {
      value: "vanilla",
      situation: {
        air: {
          value: { y: 0.98, xz: AIR_DRAG_BASE },
          method: "max",
          worldAxis: true,
        },
      },
    },
    "active",
  );

  const { physics, steering } = options;
  const isTaut = r >= ropeLength - physics.tautMargin;
  const bottomWeight = Math.max(0, -normal.y);
  const radialWeight = bottomWeight * bottomWeight;
  const inInnerSwingZone =
    !snapshot.onGround &&
    r < ropeLength &&
    r >= ropeLength - physics.innerSwingMargin &&
    radialWeight > 0;

  let accelSum: Vector3 = { x: 0, y: 0, z: 0 };
  let vWork: Vector3 = { ...snapshot.velocity };

  if (!snapshot.onGround && options.swingPumpAccel > 0 && (isTaut || inInnerSwingZone)) {
    let pump = calculatePendulumPumpAcceleration(
      player,
      normal,
      vWork,
      options.swingPumpAccel,
      steering.pumpLowSpeedStart,
      steering.pumpLowSpeedEnd,
    );
    if (options.suppressParallelSwing) {
      const hx = options.railDir.x;
      const hz = options.railDir.z;
      const hLen = Math.hypot(hx, hz);
      if (hLen > EPSILON) {
        const ux = hx / hLen;
        const uz = hz / hLen;
        const parallel = pump.x * ux + pump.z * uz;
        pump = {
          x: pump.x - ux * parallel,
          y: pump.y,
          z: pump.z - uz * parallel,
        };
      }
    }
    if (pump.x !== 0 || pump.y !== 0 || pump.z !== 0) {
      vWork = Vector3Utils.add(vWork, pump);
      accelSum = Vector3Utils.add(accelSum, pump);
    }
  }

  const parallelDamping = options.parallelDamping ?? 0.14;
  const lateralDamping = options.lateralDamping ?? 0.02;
  if ((parallelDamping > 0 || lateralDamping > 0) && !snapshot.onGround) {
    const relX = vWork.x - options.anchorVelocity.x;
    const relZ = vWork.z - options.anchorVelocity.z;
    const horizLen = Math.hypot(options.railDir.x, options.railDir.z);
    if (horizLen > 0.0001) {
      const dx = options.railDir.x / horizLen;
      const dz = options.railDir.z / horizLen;
      const relAlong = relX * dx + relZ * dz;
      const alongX = dx * relAlong;
      const alongZ = dz * relAlong;
      const perpX = relX - alongX;
      const perpZ = relZ - alongZ;
      accelSum = {
        x: accelSum.x - alongX * parallelDamping - perpX * lateralDamping,
        y: accelSum.y,
        z: accelSum.z - alongZ * parallelDamping - perpZ * lateralDamping,
      };
    } else {
      accelSum = {
        x: accelSum.x - relX * parallelDamping,
        y: accelSum.y,
        z: accelSum.z - relZ * parallelDamping,
      };
    }
  }

  if (accelSum.x !== 0 || accelSum.y !== 0 || accelSum.z !== 0) {
    out.addAcceleration(accelSum);
  }

  const vn = Vector3Utils.dot(vWork, normal);
  if (inInnerSwingZone && vn > -physics.inwardEscapeThreshold) {
    out.constraint({
      shape: {
        kind: "sphereSurface",
        center: anchor,
        radius: ropeLength,
        velocity: options.anchorVelocity,
      },
      strength: physics.innerBaumgarteFactor * radialWeight,
      velocityGain: physics.radialCorrectionGain * radialWeight,
    });
  } else {
    out.constraint({
      shape: {
        kind: "sphereInside",
        center: anchor,
        radius: ropeLength,
        velocity: options.anchorVelocity,
      },
      strength: options.baumgarteFactor,
      velocityGain: physics.radialCorrectionGain,
    });
  }
}
