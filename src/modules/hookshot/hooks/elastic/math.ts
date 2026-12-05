import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import {
  MotionOutput,
  MotionSnapshot,
  PlayerDirectionResolver,
} from "../../../../lib/addon-utils";
import { AIR_DRAG_BASE, EPSILON, INPUT_DEADZONE } from "../../constants";
import { getNormalComponent } from "../../math/physics-utils";
import {
  ElasticInputChargeControlConfig,
  ElasticRopeParams,
} from "./type";

/** バニラの標準重力加速度 (blocks/tick^2) */
const VANILLA_GRAVITY = 0.08;

/**
 * 前後入力（W/S）に応じたチャージ中バネ定数の倍率を計算します。
 */
function getChargeStiffnessMultiplier(
  player: Player,
  control: ElasticInputChargeControlConfig,
  isBoosted?: boolean,
): number {
  const inputZ = PlayerDirectionResolver.get(player).input.vector.z;
  if (inputZ > INPUT_DEADZONE) {
    const forwardGain = isBoosted
      ? control.forwardGainBoosted
      : control.forwardGainNormal;
    return 1.0 + Math.min(1.0, inputZ) * forwardGain;
  }
  if (inputZ < -INPUT_DEADZONE) {
    const minMultiplier = isBoosted
      ? control.backwardMinMultiplierBoosted
      : control.backwardMinMultiplierNormal;
    const backwardGain = 1.0 - minMultiplier;
    return Math.max(minMultiplier, 1.0 + Math.max(-1.0, inputZ) * backwardGain);
  }
  return 1.0;
}

/**
 * 横方向入力（A/D）とプレイヤーの向きから、パチンコ射出方向の横曲げオフセットを計算します。
 */
function getLateralLaunchOffset(
  player: Player,
  toAnchor: Vector3,
  maxLateralAngleDeg: number,
): Vector3 {
  if (maxLateralAngleDeg <= 0) return { x: 0, y: 0, z: 0 };

  const inputX = PlayerDirectionResolver.get(player).input.vector.x;
  if (Math.abs(inputX) <= INPUT_DEADZONE) return { x: 0, y: 0, z: 0 };

  const clampedX = Math.max(-1, Math.min(1, inputX));
  const yawRad = (player.getRotation().y * Math.PI) / 180;
  const playerRightXZ: Vector3 = {
    x: -Math.cos(yawRad),
    y: 0,
    z: -Math.sin(yawRad),
  };

  // ロープ方向と直交する成分を取り出し、視線が斜めでも純粋な横曲げ成分のみを抽出
  const dot = Vector3Utils.dot(playerRightXZ, toAnchor);
  const lateralTangent = Vector3Utils.subtract(
    playerRightXZ,
    Vector3Utils.scale(toAnchor, dot),
  );
  const tangentLen = Vector3Utils.magnitude(lateralTangent);
  if (tangentLen <= EPSILON) return { x: 0, y: 0, z: 0 };

  const lateralWeight =
    clampedX * Math.tan((maxLateralAngleDeg * Math.PI) / 180);
  return Vector3Utils.scale(lateralTangent, lateralWeight / tangentLen);
}

export function calculateElasticLaunchVelocity(
  player: Player,
  position: Vector3,
  anchor: Vector3,
  {
    naturalLength,
    extraCharge = 0,
    boostInputChargeControl,
    release,
  }: Pick<
    ElasticRopeParams,
    "naturalLength" | "extraCharge" | "boostInputChargeControl" | "release"
  >,
): Vector3 | null {
  const diff = Vector3Utils.subtract(position, anchor);
  const r = Vector3Utils.magnitude(diff);
  if (r < EPSILON) return null;
  const normal = Vector3Utils.scale(diff, 1 / r);
  const effectiveNaturalLength = naturalLength - extraCharge;
  if (r <= effectiveNaturalLength) return null;
  const stretch = r - effectiveNaturalLength;

  const toAnchor = Vector3Utils.scale(normal, -1);
  const lateralOffset = getLateralLaunchOffset(
    player,
    toAnchor,
    release.maxLateralAngleDeg,
  );
  const biasedDir = {
    x: toAnchor.x + lateralOffset.x,
    y: toAnchor.y + release.upwardBias + lateralOffset.y,
    z: toAnchor.z + lateralOffset.z,
  };
  const launchDir = Vector3Utils.normalize(biasedDir);
  const stretchSpan = Math.max(
    EPSILON,
    release.referenceStretch - release.minStretch,
  );
  const effectiveStretch =
    boostInputChargeControl && release.boostedStretchMultiplier
      ? stretch * release.boostedStretchMultiplier
      : stretch;
  const t = Math.min(
    1,
    Math.max(0, (effectiveStretch - release.minStretch) / stretchSpan),
  );
  const launchSpeed =
    release.minLaunchSpeed +
    (release.maxLaunchSpeed - release.minLaunchSpeed) *
      Math.pow(t, release.launchSpeedExponent);
  return Vector3Utils.scale(launchDir, launchSpeed);
}

/**
 * 伸縮ゴムロープ（elastic）の毎 tick の要求を MotionSystem へ出力します。
 */
export function contributeElasticMotion(
  player: Player,
  anchor: Vector3,
  params: ElasticRopeParams,
  snapshot: MotionSnapshot,
  out: MotionOutput,
): boolean {
  const {
    naturalLength,
    extraCharge = 0,
    maxLength,
    baumgarteFactor,
    stiffness,
    hangElasticity,
    minHangDenominator,
    maxHangDenominator,
    chargeStiffness,
    releaseStiffness,
    damping,
    chargeDamping,
    maxAcceleration,
    isReelingIn,
    isChargeReleasing,
    releaseShotPending,
    inputChargeControl,
    boostInputChargeControl,
    release,
  } = params;

  const diff = Vector3Utils.subtract(snapshot.position, anchor);
  const r = Vector3Utils.magnitude(diff);
  if (r < EPSILON) return false;
  const normal = Vector3Utils.scale(diff, 1 / r);

  const effectiveNaturalLength = naturalLength - extraCharge;
  if (r <= effectiveNaturalLength) return false;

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

  const isCharging = !!isReelingIn;
  const isLaunching = !isCharging && !!isChargeReleasing;
  const stretch = r - effectiveNaturalLength;

  // 1. リリース直後の1Tick目: パチンコ初速を目標速度として射出
  if (isLaunching && releaseShotPending) {
    const launchVel = calculateElasticLaunchVelocity(
      player,
      snapshot.position,
      anchor,
      { naturalLength, extraCharge, boostInputChargeControl, release },
    );
    if (launchVel) {
      out.target({ axes: "xyz", approach: () => launchVel });
      return true;
    }
    return false;
  }

  // 2. 放物線飛行中: 自由運動
  if (isLaunching) {
    return false;
  }

  // 3. チャージ中 / 通常ぶら下がり中: ゴムの復元力＋ダンピング
  let activeStiffness: number;
  if (isCharging) {
    activeStiffness = chargeStiffness;
    if (inputChargeControl.enabled) {
      activeStiffness *= getChargeStiffnessMultiplier(
        player,
        inputChargeControl,
        boostInputChargeControl,
      );
    }
  } else if (stiffness !== undefined || releaseStiffness !== undefined) {
    activeStiffness = stiffness ?? releaseStiffness!;
  } else {
    const denominator = Math.min(
      maxHangDenominator,
      Math.max(minHangDenominator, naturalLength),
    );
    activeStiffness = hangElasticity / denominator;
  }
  const activeDamping = isCharging ? chargeDamping : damping;

  const gravitySupport = isCharging
    ? Math.max(0, -normal.y * VANILLA_GRAVITY)
    : 0;
  const springAccel = Math.min(
    activeStiffness * stretch + gravitySupport,
    maxAcceleration,
  );
  const vn = getNormalComponent(snapshot.velocity, normal);
  const dampingAccel = vn * activeDamping;

  const accel = Vector3Utils.scale(normal, -(springAccel + dampingAccel));
  if (accel.x !== 0 || accel.y !== 0 || accel.z !== 0) {
    out.addAcceleration(accel);
  }

  if (maxLength) {
    out.constraint({
      shape: { kind: "sphereInside", center: anchor, radius: maxLength },
      strength: baumgarteFactor,
    });
  }
  return false;
}
