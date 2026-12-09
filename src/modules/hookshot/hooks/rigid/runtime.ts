import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import {
  MotionOutput,
  MotionSnapshot,
} from "../../../../core";
import { AeroVestSystem } from "../../../sub-items/aero-vest";
import { EPSILON, HOOKSHOT_AIR_DRAG } from "../../constants";
import {
  calculateAboveAnchorDecayFactor,
  calculatePendulumPumpAcceleration,
  calculateReelSpeedMultiplier,
  calculateRigidSteering,
} from "../../math/steering-math";
import { HookshotContext, ReelMode } from "../../types";
import { rigidHookshotConfig } from "./config";
import { RigidHookshotState } from "./type";

export function isRigidReelBlocked(
  player: Player,
  state: RigidHookshotState,
  mode: ReelMode,
  ctx: HookshotContext,
): boolean {
  if (mode !== "shorten") return false;
  const { maxSpeed, ticks, restoreDiff } = rigidHookshotConfig.stallReelStop;
  const distance = Vector3Utils.distance(player.location, state.anchor);
  const diff = distance - state.currentLength;
  const speed = Vector3Utils.magnitude(player.getVelocity());
  const prevTicks = state.stallReelTicks ?? 0;

  if (speed <= maxSpeed && diff >= restoreDiff - 0.01) {
    if (prevTicks >= ticks) {
      if (diff > restoreDiff) {
        state.currentLength = Math.min(
          rigidHookshotConfig.maxDistance,
          distance - restoreDiff,
        );
        ctx.setActiveState(player, state);
      }
      return true;
    }
    if (diff > restoreDiff) {
      const nextTicks = prevTicks + 1;
      state.stallReelTicks = nextTicks;
      if (nextTicks >= ticks) {
        state.currentLength = Math.min(
          rigidHookshotConfig.maxDistance,
          distance - restoreDiff,
        );
        ctx.setActiveState(player, state);
        return true;
      }
      ctx.setActiveState(player, state);
      return false;
    }
  }

  if (prevTicks !== 0) {
    state.stallReelTicks = 0;
    ctx.setActiveState(player, state);
  }
  return false;
}

export function modifyRigidReelSpeed(
  player: Player,
  state: RigidHookshotState,
  mode: ReelMode,
  baseSpeed: number,
): number {
  if (mode === "shorten" && rigidHookshotConfig.enableSteering) {
    const multiplier = calculateReelSpeedMultiplier(
      player,
      state.anchor,
      state.currentLength,
      rigidHookshotConfig.steering,
    );
    return baseSpeed * multiplier;
  }
  return baseSpeed;
}

export function onRigidLengthChanged(
  player: Player,
  state: RigidHookshotState,
  mode: ReelMode,
  _prevLength: number,
  nextLength: number,
): void {
  const outward = rigidHookshotConfig.reelLengthDiffLimit?.outward;
  if (mode === "shorten" && outward !== undefined && state.isReelingIn) {
    const distance = Vector3Utils.distance(player.location, state.anchor);
    const minAllowedByDiff = distance - outward;
    if (nextLength <= minAllowedByDiff) {
      state.isReelingIn = false;
    }
  }
}

export function onRigidTick(
  player: Player,
  state: RigidHookshotState,
  activeReelMode: ReelMode | null,
  ctx: HookshotContext,
): void {
  let dirty = false;

  if (activeReelMode !== "shorten" && state.stallReelTicks) {
    state.stallReelTicks = 0;
    dirty = true;
  }

  const maxAboveTicks = rigidHookshotConfig.steering.aboveAnchorDecayTicks;
  const currentAboveTicks = state.aboveAnchorTicks ?? 0;
  const currentBelowTicks = state.belowAnchorTicks ?? 0;

  // 減衰は「空中でアンカーより上にいる」間だけ進める。地面に立っている間は進めず、アンカーより下にいるときと同じく回復させる
  // （アンカーより高い足場に立っているだけで減衰が溜まり、飛び出したときにステアリングが効かなくならないように）
  if (player.location.y >= state.anchor.y && !player.isOnGround) {
    if (currentBelowTicks !== 0) {
      state.belowAnchorTicks = 0;
      dirty = true;
    }
    if (currentAboveTicks < maxAboveTicks) {
      state.aboveAnchorTicks = currentAboveTicks + 1;
      dirty = true;
    }
  } else if (currentAboveTicks > 0) {
    const nextBelowTicks = currentBelowTicks + 1;
    if (nextBelowTicks !== currentBelowTicks) {
      state.belowAnchorTicks = nextBelowTicks;
      dirty = true;
    }
    const recoveryDelayTicks =
      rigidHookshotConfig.steering.belowAnchorRecoveryDelayTicks ?? 4;
    const recoveryRate =
      rigidHookshotConfig.steering.belowAnchorRecoveryRate ?? 1;
    if (nextBelowTicks >= recoveryDelayTicks) {
      const nextAboveTicks = Math.max(0, currentAboveTicks - recoveryRate);
      if (nextAboveTicks !== currentAboveTicks) {
        state.aboveAnchorTicks = nextAboveTicks;
        if (nextAboveTicks === 0) {
          state.belowAnchorTicks = 0;
        }
        dirty = true;
      }
    }
  } else if (currentBelowTicks !== 0) {
    state.belowAnchorTicks = 0;
    dirty = true;
  }

  const remaining = state.autoTakeUpRemainingTicks ?? 0;
  if (remaining > 0) {
    if (activeReelMode !== null) {
      state.autoTakeUpRemainingTicks = 0;
      dirty = true;
    } else {
      const distance = Vector3Utils.distance(player.location, state.anchor);
      const minLength = rigidHookshotConfig.minRopeLength;
      if (distance < state.currentLength) {
        state.currentLength = Math.max(
          minLength,
          distance,
          state.currentLength - rigidHookshotConfig.autoTakeUp.speed,
        );
      }
      state.autoTakeUpRemainingTicks =
        state.currentLength <= minLength ? 0 : remaining - 1;
      dirty = true;
    }
  }

  if (dirty) {
    ctx.setActiveState(player, state);
  }
}

export function formatRigidHudText(
  player: Player,
  state: RigidHookshotState,
  distance: number,
): string {
  const decayFactor = calculateAboveAnchorDecayFactor(
    state.aboveAnchorTicks ?? 0,
    rigidHookshotConfig.steering,
  );
  const decayPercent = Math.round((1 - decayFactor) * 100);

  const steerResult = calculateRigidSteering(
    player,
    state.anchor,
    rigidHookshotConfig.steering,
  );
  const maxTiltRad =
    (rigidHookshotConfig.steering.maxUpwardTiltDeg * Math.PI) / 180;
  const rawEffectRatio =
    maxTiltRad > EPSILON
      ? Math.min(1, steerResult.targetTiltRad / maxTiltRad)
      : 0;
  const effectPercent = Math.round(rawEffectRatio * decayFactor * 100);

  return `${distance.toFixed(1)}m / ${state.currentLength.toFixed(1)}m | 減衰:${decayPercent}% 効果:${effectPercent}%`;
}

/**
 * 剛体ロープ（rigid）の毎 tick の要求を MotionSystem へ出力します。
 */
export function contributeRigidMotion(
  player: Player,
  state: RigidHookshotState,
  snapshot: MotionSnapshot,
  out: MotionOutput,
): void {
  const diff = Vector3Utils.subtract(snapshot.position, state.anchor);
  const r = Vector3Utils.magnitude(diff);
  if (r < EPSILON) return;
  const normal = Vector3Utils.scale(diff, 1 / r);

  const hasAeroVest = AeroVestSystem.isEquipped(player);
  const { physics, steering, baumgarteFactor, enableSteering } = rigidHookshotConfig;
  const ropeLength = state.currentLength;
  const isReelingIn = !!state.isReelingIn;

  // 1. 巻き取り中のエアロベスト重力軽減
  const gravityScale =
    hasAeroVest && isReelingIn
      ? Math.max(0, Math.min(1, physics.reelGravityScaleVest ?? 1.0))
      : 1.0;
  if (gravityScale < 1.0 - EPSILON) {
    out.gravity({ value: gravityScale, method: "scale" }, "active");
  }

  // 2. ステアリング・3D遠心力
  const isTaut = r >= ropeLength - physics.tautMargin;
  const isSteeringActive = !!(enableSteering && isReelingIn && isTaut);
  const steerResult = isSteeringActive
    ? calculateRigidSteering(player, state.anchor, steering, hasAeroVest)
    : null;
  const isSteeringApplied = !!(
    steerResult &&
    (steerResult.steerRatio > 0 ||
      (!steering.requireADInput && steerResult.centrifugal3DRatio > 0))
  );
  const c3D = steerResult ? steerResult.centrifugal3DRatio : 0;

  const baseDragXZ = HOOKSHOT_AIR_DRAG.xz;
  const effectiveDragXZ =
    isSteeringApplied && c3D > 0
      ? baseDragXZ + (1.0 - baseDragXZ) * c3D
      : baseDragXZ;
  out.drag(
    {
      value: "vanilla",
      situation: {
        air: {
          value: { y: HOOKSHOT_AIR_DRAG.y, xz: effectiveDragXZ },
          method: "max",
          worldAxis: true,
        },
        gliding: {
          value: "vanilla",
        },
      },
    },
    "active",
  );

  let vWork: Vector3 = { ...snapshot.velocity };
  let accelSum: Vector3 = { x: 0, y: 0, z: 0 };

  if (isSteeringApplied && steerResult) {
    const effectiveMaxSteeringSpeed = hasAeroVest
      ? physics.maxSteeringSpeed
      : (physics.maxSteeringSpeedNormal ?? physics.maxSteeringSpeed);

    const currentLat = Vector3Utils.dot(vWork, steerResult.lateralDir);
    let baseLat = currentLat;
    if (currentLat > 0 && steerResult.steerRatio > 0) {
      const vnBefore = Vector3Utils.dot(vWork, normal);
      if (vnBefore > 0) {
        const maxCurveOutward = (currentLat * currentLat) / Math.max(r, 1.5);
        const curveOutward = Math.min(vnBefore, maxCurveOutward);
        const arcSpeed = Math.hypot(currentLat, curveOutward);
        baseLat = currentLat + (arcSpeed - currentLat) * steerResult.steerRatio;
      }
    }

    const targetLat =
      steerResult.tangentialAccel > 0
        ? Math.max(
            baseLat,
            Math.min(effectiveMaxSteeringSpeed, baseLat + steerResult.tangentialAccel),
          )
        : baseLat;
    const deltaLat = targetLat - currentLat;
    if (deltaLat !== 0) {
      const addLat = Vector3Utils.scale(steerResult.lateralDir, deltaLat);
      vWork = Vector3Utils.add(vWork, addLat);
      accelSum = Vector3Utils.add(accelSum, addLat);
    }

    const aboveAnchorDecayFactor = calculateAboveAnchorDecayFactor(
      state.aboveAnchorTicks ?? 0,
      steering,
    );
    const vLat = Vector3Utils.dot(vWork, steerResult.lateralDir);
    const vUp = Vector3Utils.dot(vWork, steerResult.upNormal);
    if (
      steerResult.isBelowAnchor &&
      aboveAnchorDecayFactor > 0 &&
      vLat > EPSILON &&
      c3D > 0
    ) {
      const planeSpeed = Math.min(effectiveMaxSteeringSpeed, Math.hypot(vLat, vUp));
      const currentTiltRad = Math.atan2(vUp, vLat);
      if (steerResult.targetTiltRad > currentTiltRad) {
        const rate =
          Math.max(0, Math.min(1, steering.tiltRatePerTick)) *
          c3D *
          aboveAnchorDecayFactor;
        const nextTiltRad =
          currentTiltRad + (steerResult.targetTiltRad - currentTiltRad) * rate;
        const nextLat = planeSpeed * Math.cos(nextTiltRad);
        const nextUp = planeSpeed * Math.sin(nextTiltRad);
        const addTilt = Vector3Utils.add(
          Vector3Utils.scale(steerResult.lateralDir, nextLat - vLat),
          Vector3Utils.scale(steerResult.upNormal, nextUp - vUp),
        );
        vWork = Vector3Utils.add(vWork, addTilt);
        accelSum = Vector3Utils.add(accelSum, addTilt);
      }
    }
  }

  // 3. 内側スイング継続ゾーン & 非巻き取り時の振り子ポンプ加速
  const bottomWeight = Math.max(0, -normal.y);
  const radialWeight = bottomWeight * bottomWeight;
  const inInnerSwingZone =
    !snapshot.onGround &&
    !isReelingIn &&
    r < ropeLength &&
    r >= ropeLength - physics.innerSwingMargin &&
    radialWeight > 0;

  const swingPumpAccel = hasAeroVest
    ? physics.swingPumpAccelVest
    : physics.swingPumpAccelNormal;
  if (
    !snapshot.onGround &&
    !snapshot.medium.gliding &&
    !isReelingIn &&
    swingPumpAccel > 0 &&
    (isTaut || inInnerSwingZone)
  ) {
    const pump = calculatePendulumPumpAcceleration(
      player,
      normal,
      vWork,
      swingPumpAccel,
      steering.pumpLowSpeedStart,
      steering.pumpLowSpeedEnd,
    );
    if (pump.x !== 0 || pump.y !== 0 || pump.z !== 0) {
      accelSum = Vector3Utils.add(accelSum, pump);
    }
  }

  if (accelSum.x !== 0 || accelSum.y !== 0 || accelSum.z !== 0) {
    out.addAcceleration(accelSum);
  }

  // 4. 拘束
  const vn = Vector3Utils.dot(vWork, normal);
  if (inInnerSwingZone && vn > -physics.inwardEscapeThreshold) {
    out.constraint({
      shape: { kind: "sphereSurface", center: state.anchor, radius: ropeLength },
      strength: physics.innerBaumgarteFactor * radialWeight,
      velocityGain: physics.radialCorrectionGain * radialWeight,
    });
  } else {
    out.constraint({
      shape: { kind: "sphereInside", center: state.anchor, radius: ropeLength },
      strength: baumgarteFactor,
      velocityGain: physics.radialCorrectionGain,
    });
  }
}
