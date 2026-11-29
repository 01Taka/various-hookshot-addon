import { Vector3Utils } from "@minecraft/math";
import { Dimension, MolangVariableMap, Player, system, Vector3, world } from "@minecraft/server";
import {
  calculateVelocityImpulse,
  getDirectionVector,
  MINECRAFT_DRAG,
  MINECRAFT_GRAVITY,
  PlayerStateManager,
} from "../../../../lib/addon-utils";
import { InertiaFlightSystem } from "../../../inertia-flight";
import {
  BlockOutlineRenderer,
  ORBIT_BLOCK_DANGER_OUTLINE_STYLE,
  ORBIT_BLOCK_OUTLINE_STYLE,
  ORBIT_BLOCK_WARN_OUTLINE_STYLE,
} from "../../../render";
import { AeroVestSystem } from "../../../sub-items/aero-vest";
import { EPSILON } from "../../constants";
import { HookshotSystem } from "../../hookshot-system";
import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import { AnchorPosition, HookshotContext, ReelMode } from "../../types";
import {
  ORBIT_LAUNCH_BONUS_KEY,
  ORBIT_POST_DETACH_EFFECT_KEY,
  orbitHookshotConfig,
} from "./config";
import {
  calculateAutoExpandParams,
  calculateCentrifugalAccel,
  calculateOrbitTargetVelocity,
  computeEntryEllipse,
  decomposeEntryVelocity,
  evaluateOrbitFrame,
  resolveOrbitPlaneAndTangent,
  scaleSpeedForRadiusChange,
  slerpUnitVectors,
} from "./math";
import {
  ORBIT_HOOKSHOT_ID,
  OrbitHookshotState,
  OrbitLaunchBonusState,
  OrbitPostDetachEffectState,
} from "./type";

let isOrbitTrackingInitialized = false;

/**
 * 立ち上げボーナス用の接地（または水中・梯子）リセット監視を初期化します。
 */
export function initOrbitHookshotTracking(): void {
  if (isOrbitTrackingInitialized) return;
  isOrbitTrackingInitialized = true;

  InertiaFlightSystem.init();
  InertiaFlightSystem.registerSuppressor((player) => {
    const postEffect =
      PlayerStateManager.get<OrbitPostDetachEffectState | null>(
        player.id,
        ORBIT_POST_DETACH_EFFECT_KEY,
        null,
      );
    return postEffect !== null && postEffect.dragRemainingTicks > 0;
  });

  system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
      if (!player.isValid) continue;

      const bonusState = PlayerStateManager.get<OrbitLaunchBonusState | null>(
        player.id,
        ORBIT_LAUNCH_BONUS_KEY,
        null,
      );
      if (bonusState) {
        const isGrounded =
          player.isOnGround || player.isInWater || player.isClimbing;

        if (!isGrounded) {
          if (!bonusState.hasBeenAirborne) {
            bonusState.hasBeenAirborne = true;
            PlayerStateManager.set(player.id, ORBIT_LAUNCH_BONUS_KEY, bonusState);
          }
        } else {
          // 地上からの初回発射直後など、まだ空中に浮いていない間は消さない
          if (!bonusState.hasBeenAirborne) {
            const active = HookshotSystem.getActiveState(player);
            if (active?.hookshotId === ORBIT_HOOKSHOT_ID) continue;
          }
          PlayerStateManager.delete(player.id, ORBIT_LAUNCH_BONUS_KEY);
        }
      }

      const postEffect =
        PlayerStateManager.get<OrbitPostDetachEffectState | null>(
          player.id,
          ORBIT_POST_DETACH_EFFECT_KEY,
          null,
        );
      if (postEffect) {
        const active = HookshotSystem.getActiveState(player);
        if (
          active !== null ||
          player.isOnGround ||
          player.isInWater ||
          player.isClimbing ||
          player.isGliding ||
          player.isFlying
        ) {
          PlayerStateManager.delete(player.id, ORBIT_POST_DETACH_EFFECT_KEY);
          continue;
        }

        let impX = 0;
        let impY = 0;
        let impZ = 0;

        if (postEffect.gravityRemainingTicks > 0) {
          const gravFactor =
            postEffect.initialGravityCancelFactor *
            (postEffect.gravityRemainingTicks / postEffect.gravityTotalTicks);
          if (gravFactor > EPSILON) {
            impY = gravFactor * MINECRAFT_GRAVITY;
          }
          postEffect.gravityRemainingTicks -= 1;
        }

        if (postEffect.dragRemainingTicks > 0) {
          const vestRetention =
            AeroVestSystem.getEquippedVestInfo(player)?.options.retentionXZ;
          const minRetention = Math.max(
            MINECRAFT_DRAG.air.xz,
            vestRetention ?? MINECRAFT_DRAG.air.xz,
          );
          const startRetention = Math.max(
            minRetention,
            postEffect.initialRetentionXZ,
          );
          const dragT =
            postEffect.dragRemainingTicks / postEffect.dragTotalTicks;
          const targetRetention =
            minRetention + (startRetention - minRetention) * dragT;

          if (targetRetention > MINECRAFT_DRAG.air.xz + EPSILON) {
            const currentVel = player.getVelocity();
            const dragImpulse = calculateVelocityImpulse({
              targetVelocity: {
                x: currentVel.x * targetRetention,
                y: null,
                z: currentVel.z * targetRetention,
              },
              currentVelocity: currentVel,
              dragXZ: MINECRAFT_DRAG.air.xz,
              dragY: MINECRAFT_DRAG.air.y,
              gravity: MINECRAFT_GRAVITY,
            });
            impX = dragImpulse.x;
            impZ = dragImpulse.z;
          }
          postEffect.dragRemainingTicks -= 1;
        }

        if (impX !== 0 || impY !== 0 || impZ !== 0) {
          player.applyImpulse({ x: impX, y: impY, z: impZ });
        }

        if (
          postEffect.gravityRemainingTicks <= 0 &&
          postEffect.dragRemainingTicks <= 0
        ) {
          PlayerStateManager.delete(player.id, ORBIT_POST_DETACH_EFFECT_KEY);
        } else {
          PlayerStateManager.set(
            player.id,
            ORBIT_POST_DETACH_EFFECT_KEY,
            postEffect,
          );
        }
      }
    }
  });
}

function consumeLaunchBonusIfAvailable(player: Player): boolean {
  const existing = PlayerStateManager.get<OrbitLaunchBonusState | null>(
    player.id,
    ORBIT_LAUNCH_BONUS_KEY,
    null,
  );
  if (existing?.hasUsedSinceGrounded) {
    return false;
  }

  const isGrounded = player.isOnGround || player.isInWater || player.isClimbing;
  PlayerStateManager.set(player.id, ORBIT_LAUNCH_BONUS_KEY, {
    hasUsedSinceGrounded: true,
    hasBeenAirborne: !isGrounded,
  } satisfies OrbitLaunchBonusState);
  return true;
}

/**
 * 2. 発射・突入仕様（着弾時の判定フロー）
 */
export function customOrbitShot(player: Player, ctx: HookshotContext): boolean {
  const { maxDistance, physics, sounds, itemTypeId, shotSoundId } =
    orbitHookshotConfig;

  const hit = player.getBlockFromViewDirection({
    maxDistance,
    includeLiquidBlocks: false,
    includePassableBlocks: false,
  });
  if (!hit) {
    return false;
  }

  const bx = Math.floor(hit.block.x);
  const by = Math.floor(hit.block.y);
  const bz = Math.floor(hit.block.z);
  const blockPos: Vector3 = { x: bx, y: by, z: bz };
  const faceNormal = getDirectionVector(hit.face);
  const anchor: AnchorPosition = {
    dimensionId: player.dimension.id,
    x: bx + 0.5,
    y: by + 0.5,
    z: bz + 0.5,
  };

  const velocity = player.getVelocity();
  const totalSpeed = Vector3Utils.magnitude(velocity);

  // 2.1 総速度がデッドゾーン以下の場合のみ不発（耐久・初回ボーナス非消費）
  if (totalSpeed <= physics.entrySpeedDeadzone) {
    ctx.playSound(player, sounds.missSoundId, 0.8);
    return false;
  }

  const { radialDir, radialSpeed, tangentialVel, tangentialSpeed } =
    decomposeEntryVelocity(velocity, player.location, anchor, faceNormal);

  // 2.2 動径成分が極端な安全上限を超える場合は衝撃吸収＆即解除（耐久・初回ボーナス消費）
  const absRadial = Math.abs(radialSpeed);
  if (absRadial > physics.maxRadialCancel) {
    const cancelSign = radialSpeed > 0 ? -1 : 1;
    const cancelImpulse = Vector3Utils.scale(
      radialDir,
      cancelSign * physics.maxRadialCancel,
    );
    player.applyImpulse(cancelImpulse);
    consumeLaunchBonusIfAvailable(player);
    ctx.consumeDurability(player, itemTypeId, player.selectedSlotIndex);
    ctx.playSound(player, sounds.snapSoundId, 1.15);
    return false;
  }

  const rawDistance = Vector3Utils.distance(player.location, anchor);
  const initialRadius = Math.max(physics.minRadius, rawDistance);
  const viewDir = player.getViewDirection();
  const velDir = Vector3Utils.scale(velocity, 1 / totalSpeed);
  const { orbitNormal, tangentDir } = resolveOrbitPlaneAndTangent(
    radialDir,
    velocity,
    tangentialVel,
    tangentialSpeed,
    viewDir,
    physics,
  );

  const ellipse = computeEntryEllipse(
    radialDir,
    tangentDir,
    orbitNormal,
    initialRadius,
    radialSpeed,
    tangentialSpeed,
    physics,
  );

  const cosAngle = Math.max(
    -1,
    Math.min(1, Vector3Utils.dot(velDir, ellipse.ellipseTangentDir)),
  );
  const entryAngle = Math.acos(cosAngle);
  const needsTransition = entryAngle > physics.transitionMinAngleRad;

  // 2.3 立ち上げボーナス（着地後初回のみ）
  const baseSpeed = needsTransition
    ? totalSpeed *
      (1 - (1 - physics.radialConversionEfficiency) * (entryAngle / Math.PI))
    : tangentialSpeed;

  let orbitSpeed = baseSpeed;
  if (consumeLaunchBonusIfAvailable(player)) {
    const maxBonusSpeed = Math.sqrt(
      Math.max(0, physics.launchBonusMaxCentrifugal * ellipse.meanRadius),
    );
    const boostedSpeed = Math.min(
      orbitSpeed + physics.launchBonusSpeed,
      Math.max(orbitSpeed, maxBonusSpeed),
    );
    const appliedBonus = boostedSpeed - orbitSpeed;
    if (appliedBonus > EPSILON) {
      const bonusDir = needsTransition ? velDir : ellipse.ellipseTangentDir;
      player.applyImpulse(Vector3Utils.scale(bonusDir, appliedBonus));
      orbitSpeed = boostedSpeed;
    }
  }

  // 2.4 移行フェーズ／過遠心力緩衝の開始
  let transitionRemainingTicks = 0;
  let transitionVelDir: Vector3 | undefined;
  let autoExpand = { remainingTicks: 0, speedPerTick: 0 };

  if (needsTransition) {
    transitionRemainingTicks = Math.min(
      physics.maxTransitionTicks,
      Math.max(2, Math.ceil(entryAngle / physics.maxTransitionAnglePerTick)),
    );
    transitionVelDir = velDir;
  } else {
    if (absRadial > EPSILON) {
      player.applyImpulse(Vector3Utils.scale(radialDir, -radialSpeed));
    }
    autoExpand = calculateAutoExpandParams(
      orbitSpeed,
      ellipse.meanRadius,
      physics,
    );
  }

  const state: OrbitHookshotState = {
    hookshotId: ORBIT_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor,
    blockPos,
    normal: faceNormal,
    currentLength: ellipse.meanRadius,
    orbitNormal,
    ellipseAxisA: ellipse.axisA,
    ellipseAxisB: ellipse.axisB,
    semiMajorAxis: ellipse.semiMajorAxis,
    semiMinorAxis: ellipse.semiMinorAxis,
    initialMeanRadius: ellipse.meanRadius,
    heightOffset: 0,
    lastPlaneRadialDir: radialDir,
    orbitSpeed,
    autoExpandRemainingTicks: autoExpand.remainingTicks,
    autoExpandSpeedPerTick: autoExpand.speedPerTick,
    ticksActive: 0,
    ticksSinceRadiusChange: 0,
    transitionRemainingTicks,
    transitionVelDir,
  };

  ctx.setActiveState(player, state);
  ctx.playSound(player, shotSoundId, 1.1);
  ctx.playSound(player, sounds.hitSoundId, 1.2);
  return true;
}

/**
 * 4.1 手動解除（即時解除）
 */
export function onOrbitToggleWhileActive(
  player: Player,
  state: OrbitHookshotState,
  ctx: HookshotContext,
): boolean {
  state.detachReason = "manual";
  ctx.setActiveState(player, state);
  return false;
}

export function isOrbitReelBlocked(
  _player: Player,
  state: OrbitHookshotState,
  mode: ReelMode,
): boolean {
  // 移行フェーズ中は半径変更をロック、6 ticks 自動拡張中は Jump（半径縮小）入力をロック
  if (state.transitionRemainingTicks > 0) return true;
  return mode === "shorten" && state.autoExpandRemainingTicks > 0;
}

function scaleEllipseRadii(
  state: OrbitHookshotState,
  prevRadius: number,
  nextRadius: number,
): void {
  const ratio = prevRadius > EPSILON ? nextRadius / prevRadius : 1;
  state.currentLength = nextRadius;
  state.semiMajorAxis *= ratio;
  state.semiMinorAxis *= ratio;
}

function evaluateStateOrbitFrame(
  player: Player,
  state: OrbitHookshotState,
  heightOffset: number = state.heightOffset,
) {
  const { physics } = orbitHookshotConfig;
  return evaluateOrbitFrame(
    player.location,
    state.anchor,
    state.orbitNormal,
    state.ellipseAxisA,
    state.ellipseAxisB,
    state.semiMajorAxis,
    state.semiMinorAxis,
    heightOffset,
    state.lastPlaneRadialDir,
    state.orbitSpeed,
    physics.detachCentrifugalThreshold,
  );
}

export function customApplyOrbitLengthDelta(
  player: Player,
  state: OrbitHookshotState,
  mode: ReelMode,
  delta: number,
): boolean {
  const {
    minRadius,
    momentumExponent,
    verticalMoveRatio,
    maxVerticalOffset,
    verticalOrbitLatitudeThreshold,
  } = orbitHookshotConfig.physics;

  const frameBefore = evaluateStateOrbitFrame(player, state);

  // 半径の線形変更（Jump=縮小・加速 / Shift=初期半径まで戻す）
  const maxRadius = Math.max(minRadius, state.initialMeanRadius);
  const prevRadius = state.currentLength;
  const nextRadius =
    mode === "extend"
      ? Math.min(prevRadius + delta, maxRadius)
      : Math.max(prevRadius - delta, minRadius);

  const radiusChanged = Math.abs(nextRadius - prevRadius) > EPSILON;
  if (radiusChanged) {
    scaleEllipseRadii(state, prevRadius, nextRadius);
    state.orbitSpeed = scaleSpeedForRadiusChange(
      state.orbitSpeed,
      prevRadius,
      nextRadius,
      momentumExponent,
    );
  }

  // 垂直軌道でない場合のみ、上下オフセットを線形変更（Jump=上 / Shift=水平0まで戻す）
  const isVerticalOrbit =
    Math.abs(state.orbitNormal.y) < verticalOrbitLatitudeThreshold;
  let heightChanged = false;
  if (!isVerticalOrbit) {
    const prevHeight = state.heightOffset;
    const heightStep = delta * verticalMoveRatio;
    const nextHeight =
      mode === "shorten"
        ? Math.min(maxVerticalOffset, prevHeight + heightStep)
        : Math.max(0, prevHeight - heightStep);
    if (Math.abs(nextHeight - prevHeight) > EPSILON) {
      state.heightOffset = nextHeight;
      heightChanged = true;
    }
  }

  if (!radiusChanged && !heightChanged) {
    return false;
  }

  state.ticksSinceRadiusChange = 0;
  const frameAfter = evaluateStateOrbitFrame(player, state);
  state.pendingOrbitShiftVel = Vector3Utils.subtract(
    frameAfter.idealPos,
    frameBefore.idealPos,
  );
  return true;
}

function isOrbitBlockBroken(dimension: Dimension, blockPos: Vector3): boolean {
  try {
    const block = dimension.getBlock(blockPos);
    if (!block) return false;
    return block.isAir || block.isLiquid;
  } catch {
    return false;
  }
}

function reverseOrbitDirection(
  player: Player,
  state: OrbitHookshotState,
  ctx: HookshotContext,
): void {
  const { physics, sounds } = orbitHookshotConfig;
  state.orbitNormal = Vector3Utils.scale(state.orbitNormal, -1);
  state.ellipseAxisB = Vector3Utils.scale(state.ellipseAxisB, -1);
  state.orbitSpeed = state.orbitSpeed * physics.collisionBounceRestitution;
  state.collisionCooldownTicks = physics.collisionCooldownTicks;
  if (state.transitionVelDir) {
    state.transitionVelDir = Vector3Utils.scale(state.transitionVelDir, -1);
  }
  ctx.playSound(player, sounds.collisionBounceSoundId, 1.1);
}

function applySlowFallingSafety(player: Player): void {
  try {
    player.addEffect("slow_falling", 2, {
      amplifier: 0,
      showParticles: false,
    });
  } catch {}
}

function hasForwardBlockCollision(
  player: Player,
  tangentDir: Vector3,
  localSpeed: number,
): boolean {
  const { physics } = orbitHookshotConfig;
  const downwardAmount = Math.max(0, -tangentDir.y);
  const isDescending =
    downwardAmount > physics.collisionDownwardTangentThreshold;
  const lookaheadDist =
    Math.max(
      physics.collisionLookaheadMinDist,
      localSpeed * physics.collisionLookaheadSpeedScale,
    ) + (isDescending ? downwardAmount * physics.collisionDownwardExtraDist : 0);
  const safetyLookaheadDist = isDescending
    ? Math.max(lookaheadDist, localSpeed * 2.2)
    : lookaheadDist;

  const rayOffsetsY = [0.25, 1.55];
  for (const offsetY of rayOffsetsY) {
    try {
      const origin: Vector3 = {
        x: player.location.x,
        y: player.location.y + offsetY,
        z: player.location.z,
      };
      const hit = player.dimension.getBlockFromRay(origin, tangentDir, {
        maxDistance: safetyLookaheadDist,
        includeLiquidBlocks: false,
        includePassableBlocks: false,
      });
      if (hit) {
        if (isDescending) {
          applySlowFallingSafety(player);
        }
        const approxDist = Vector3Utils.distance(origin, {
          x: hit.block.x + 0.5,
          y: hit.block.y + 0.5,
          z: hit.block.z + 0.5,
        });
        if (approxDist <= lookaheadDist + 0.75) {
          return true;
        }
      }
    } catch {}
  }

  // 下り軌道時は足元直下も 2 ticks 先まで先読みし、低速落下付与＋1 tick 距離で折り返す
  if (isDescending) {
    try {
      const reflectGroundDist = 0.8 + downwardAmount * 1.2;
      const safetyGroundDist = 1.2 + downwardAmount * 2.4;
      const groundHit = player.dimension.getBlockFromRay(
        {
          x: player.location.x,
          y: player.location.y + 0.1,
          z: player.location.z,
        },
        { x: 0, y: -1, z: 0 },
        {
          maxDistance: safetyGroundDist,
          includeLiquidBlocks: false,
          includePassableBlocks: false,
        },
      );
      if (groundHit) {
        applySlowFallingSafety(player);
        const gap = player.location.y - (groundHit.block.y + 1);
        if (gap <= reflectGroundDist) {
          return true;
        }
      }
    } catch {}
  }

  return false;
}

export function onOrbitTick(
  player: Player,
  state: OrbitHookshotState,
  _info: { activeReelMode: ReelMode | null; wasReelingIn: boolean },
  ctx: HookshotContext,
): boolean | void {
  const { physics, sounds } = orbitHookshotConfig;

  if (isOrbitBlockBroken(player.dimension, state.blockPos)) {
    state.detachReason = "sag";
    ctx.setActiveState(player, state);
    ctx.unhook(player, { overrideSoundId: sounds.snapSoundId });
    return false;
  }

  state.ticksActive += 1;
  state.ticksSinceRadiusChange += 1;
  if (state.collisionCooldownTicks && state.collisionCooldownTicks > 0) {
    state.collisionCooldownTicks -= 1;
  }

  // 2.4 過遠心力緩衝（6 ticks 自動拡張）
  if (state.autoExpandRemainingTicks > 0) {
    const prevRadius = state.currentLength;
    const nextRadius = Math.min(
      physics.maxOrbitRadius,
      prevRadius + state.autoExpandSpeedPerTick,
    );
    if (nextRadius !== prevRadius) {
      state.ticksSinceRadiusChange = 0;
      scaleEllipseRadii(state, prevRadius, nextRadius);
      state.orbitSpeed = scaleSpeedForRadiusChange(
        state.orbitSpeed,
        prevRadius,
        nextRadius,
        physics.momentumExponent,
      );
    }
    state.autoExpandRemainingTicks -= 1;

    // 6 ticks 経過して自動拡張が止まった時点でまだ閾値を超えていれば強制解除
    if (state.autoExpandRemainingTicks === 0) {
      state.initialMeanRadius = state.currentLength;
      const centrifugal = calculateCentrifugalAccel(
        state.orbitSpeed,
        state.currentLength,
      );
      if (centrifugal > physics.detachCentrifugalThreshold) {
        state.detachReason = "centrifugal";
        ctx.setActiveState(player, state);
        ctx.unhook(player, {
          overrideSoundId: sounds.centrifugalDetachSoundId,
        });
        return false;
      }
    }
  }

  // 現在の軌道面上の動径方向・接線方向を更新
  const frame = evaluateStateOrbitFrame(player, state);
  state.lastPlaneRadialDir = frame.radialDir;

  // ハイブリッド衝突反転判定:
  // 半径変化が 5 ticks 以上なければ進行先のブロック当たり判定を先読みし、それ以外も含め速度急減速をフォールバック検知
  if (
    state.ticksActive >= 2 &&
    !state.collisionCooldownTicks &&
    state.orbitSpeed >= physics.collisionMinOrbitSpeed
  ) {
    const canLookahead =
      state.transitionRemainingTicks === 0 &&
      state.ticksSinceRadiusChange >= physics.collisionLookaheadStableTicks;
    const hitByLookahead =
      canLookahead &&
      hasForwardBlockCollision(player, frame.tangentDir, frame.localSpeed);
    const actualSpeed = hitByLookahead
      ? 0
      : Vector3Utils.magnitude(player.getVelocity());

    if (
      hitByLookahead ||
      actualSpeed < state.orbitSpeed * physics.collisionSpeedDropRatio
    ) {
      reverseOrbitDirection(player, state, ctx);
    }
  }

  // 突入カーブ（Slerp 移行フェーズ）の更新
  if (state.transitionRemainingTicks > 0 && state.transitionVelDir) {
    const rawDist = Vector3Utils.distance(player.location, state.anchor);
    if (rawDist > physics.maxOrbitRadius) {
      state.detachReason = "centrifugal";
      ctx.setActiveState(player, state);
      ctx.unhook(player, { overrideSoundId: sounds.centrifugalDetachSoundId });
      return false;
    }

    const prevRadius = state.currentLength;
    const nextRadius = Math.max(physics.minRadius, rawDist);
    scaleEllipseRadii(state, prevRadius, nextRadius);

    const slerpT = 1 / state.transitionRemainingTicks;
    state.transitionVelDir = slerpUnitVectors(
      state.transitionVelDir,
      frame.tangentDir,
      slerpT,
    );
    state.transitionRemainingTicks -= 1;

    if (state.transitionRemainingTicks === 0) {
      state.transitionVelDir = undefined;
      state.initialMeanRadius = state.currentLength;
      const autoExpand = calculateAutoExpandParams(
        state.orbitSpeed,
        state.currentLength,
        physics,
      );
      state.autoExpandRemainingTicks = autoExpand.remainingTicks;
      state.autoExpandSpeedPerTick = autoExpand.speedPerTick;
    }

    ctx.setActiveState(player, state);
    return;
  }

  // 強制解除判定（高速側: 遠心力超過 / 低速側: 約4m垂れ下がり）
  if (
    state.autoExpandRemainingTicks === 0 &&
    frame.centrifugalAccel > physics.detachCentrifugalThreshold
  ) {
    state.detachReason = "centrifugal";
    ctx.setActiveState(player, state);
    ctx.unhook(player, { overrideSoundId: sounds.centrifugalDetachSoundId });
    return false;
  }

  if (frame.sagDistance >= physics.maxSagDistance) {
    state.detachReason = "sag";
    ctx.setActiveState(player, state);
    ctx.unhook(player, { overrideSoundId: sounds.sagDetachSoundId });
    return false;
  }

  ctx.setActiveState(player, state);
}

export function calculateOrbitImpulse(
  player: Player,
  state: OrbitHookshotState,
): Vector3 {
  if (state.transitionRemainingTicks > 0 && state.transitionVelDir) {
    const { physics } = orbitHookshotConfig;
    const dist = Vector3Utils.distance(player.location, state.anchor);
    const targetVel = Vector3Utils.scale(
      state.transitionVelDir,
      state.orbitSpeed,
    );
    // アンカー中心付近（minRadius 未満）での特異点通過を防ぐため外向き押し戻しを加える
    if (dist < physics.minRadius) {
      const pushOut = (physics.minRadius - dist) * physics.radialSpringGain;
      targetVel.x += state.lastPlaneRadialDir.x * pushOut;
      targetVel.y += state.lastPlaneRadialDir.y * pushOut;
      targetVel.z += state.lastPlaneRadialDir.z * pushOut;
    }
    return convertTargetVelocityToImpulse(player, targetVel);
  }

  const targetVel = calculateOrbitTargetVelocity(
    player.location,
    player.getVelocity(),
    state.anchor,
    state.orbitNormal,
    state.ellipseAxisA,
    state.ellipseAxisB,
    state.semiMajorAxis,
    state.semiMinorAxis,
    state.heightOffset,
    state.lastPlaneRadialDir,
    state.orbitSpeed,
    orbitHookshotConfig.physics,
  );
  if (state.pendingOrbitShiftVel) {
    targetVel.x += state.pendingOrbitShiftVel.x;
    targetVel.y += state.pendingOrbitShiftVel.y;
    targetVel.z += state.pendingOrbitShiftVel.z;
    state.pendingOrbitShiftVel = undefined;
  }
  return convertTargetVelocityToImpulse(player, targetVel);
}

export function onOrbitDetach(
  player: Player,
  state: OrbitHookshotState,
  _ctx: HookshotContext,
): void {
  if (state.detachReason === "sag") return;

  const { physics } = orbitHookshotConfig;
  const frame = evaluateStateOrbitFrame(player, state);

  const releaseDir =
    state.transitionRemainingTicks > 0 && state.transitionVelDir
      ? state.transitionVelDir
      : frame.tangentDir;

  // 遠心力過多による強制解除時は、接線方向への綺麗な射出速度を保証する
  if (state.detachReason === "centrifugal") {
    const tangentVel = Vector3Utils.scale(releaseDir, frame.localSpeed);
    const currentVel = player.getVelocity();
    const diff = Vector3Utils.subtract(tangentVel, currentVel);
    if (Vector3Utils.magnitude(diff) > EPSILON) {
      player.applyImpulse(diff);
    }
  }

  // 解除時の接線方向への追加ブーストインパルス
  if (state.detachReason === "manual" || state.detachReason === "centrifugal") {
    const boost = Vector3Utils.scale(releaseDir, physics.manualDetachBoostSpeed);
    player.applyImpulse(boost);
  }

  // 解除後もしばらくの間、線形に減衰する重力打ち消し・低空気抵抗効果を残す
  const gravCancel =
    state.transitionRemainingTicks > 0 ||
    frame.centrifugalAccel >= physics.lowCentrifugalThreshold
      ? 1.0
      : Math.pow(
          Math.max(0, frame.centrifugalAccel) /
            Math.max(physics.lowCentrifugalThreshold, EPSILON),
          2,
        );
  const gravTicks =
    gravCancel > EPSILON ? physics.postDetachGravityTicks : 0;
  const dragTicks = physics.postDetachDragTicks;

  if (gravTicks > 0 || dragTicks > 0) {
    PlayerStateManager.set(player.id, ORBIT_POST_DETACH_EFFECT_KEY, {
      gravityRemainingTicks: gravTicks,
      gravityTotalTicks: Math.max(1, gravTicks),
      initialGravityCancelFactor: gravCancel,
      dragRemainingTicks: dragTicks,
      dragTotalTicks: Math.max(1, dragTicks),
      initialRetentionXZ: physics.postDetachInitialRetentionXZ,
    } satisfies OrbitPostDetachEffectState);
  }
}

/**
 * 5. UI・ビジュアル仕様: 空間軌道パーティクル描画（ワイヤーは描画しない）
 */
export function renderOrbitRing(player: Player, state: OrbitHookshotState): void {
  const { orbitRender } = orbitHookshotConfig;
  const frame = evaluateStateOrbitFrame(player, state);

  const a = frame.sliceAxisA;
  const b = frame.sliceAxisB;
  const center = frame.sliceCenter;
  const meanRadius = (a + b) * 0.5;
  const circumference = 2 * Math.PI * meanRadius;
  const effectiveSpacing = Math.min(
    orbitRender.maxPointSpacing,
    orbitRender.pointSpacing + meanRadius * orbitRender.spacingRadiusFactor,
  );
  const numPoints = Math.max(
    orbitRender.minRingPoints,
    Math.min(
      orbitRender.maxRingPoints,
      Math.round(circumference / effectiveSpacing),
    ),
  );

  const u = state.ellipseAxisA;
  const v = state.ellipseAxisB;
  const dim = player.dimension;

  const isDanger = frame.centrifugalRatio >= orbitRender.dangerCentrifugalRatio;
  const isWarn =
    !isDanger && frame.centrifugalRatio >= orbitRender.warnCentrifugalRatio;

  const outlineStyle = isDanger
    ? ORBIT_BLOCK_DANGER_OUTLINE_STYLE
    : isWarn
      ? ORBIT_BLOCK_WARN_OUTLINE_STYLE
      : ORBIT_BLOCK_OUTLINE_STYLE;

  BlockOutlineRenderer.drawBlockOutline(dim, state.blockPos, outlineStyle);

  const halfWidth = orbitRender.ringLaneHalfWidth;
  const innerA = Math.max(0.5, a - halfWidth);
  const innerB = Math.max(0.5, b - halfWidth);
  const outerA = a + halfWidth;
  const outerB = b + halfWidth;
  const halfStep = Math.PI / numPoints;

  const particleId = isDanger
    ? orbitRender.dangerParticleId
    : isWarn
      ? orbitRender.warnParticleId
      : orbitRender.ringParticleId;

  const spawnRingPoint = (rx: number, ry: number, phi: number): void => {
    const cosP = Math.cos(phi);
    const sinP = Math.sin(phi);
    const pos: Vector3 = {
      x: center.x + u.x * rx * cosP + v.x * ry * sinP,
      y: center.y + u.y * rx * cosP + v.y * ry * sinP,
      z: center.z + u.z * rx * cosP + v.z * ry * sinP,
    };
    try {
      dim.spawnParticle(particleId, pos);
    } catch {}
  };

  for (let i = 0; i < numPoints; i++) {
    const innerPhi = frame.phaseAngle + (i / numPoints) * 2 * Math.PI;
    spawnRingPoint(innerA, innerB, innerPhi);
    spawnRingPoint(outerA, outerB, innerPhi + halfStep);
  }

  // アンカー中心から輪切り円周上のランダムな点へ向かう風ビームパーティクル
  if (system.currentTick % orbitRender.windBeamIntervalTicks === 0) {
    const beamPhi = Math.random() * 2 * Math.PI;
    const cosB = Math.cos(beamPhi);
    const sinB = Math.sin(beamPhi);
    const targetOnRing: Vector3 = {
      x: center.x + u.x * a * cosB + v.x * b * sinB,
      y: center.y + u.y * a * cosB + v.y * b * sinB,
      z: center.z + u.z * a * cosB + v.z * b * sinB,
    };
    const beamVec = Vector3Utils.subtract(targetOnRing, state.anchor);
    const beamDist = Vector3Utils.magnitude(beamVec);
    if (beamDist > EPSILON) {
      const beamDir = Vector3Utils.scale(beamVec, 1 / beamDist);
      const lifetime = Math.min(1.0, Math.max(0.25, beamDist / 21));
      const baseSpeed = beamDist / lifetime;
      const segmentSpacing = 0.45;

      for (let k = 0; k < 3; k++) {
        const spawnPos = Vector3Utils.add(
          state.anchor,
          Vector3Utils.scale(beamDir, k * segmentSpacing),
        );
        const molang = new MolangVariableMap();
        molang.setFloat("variable.dir_x", beamDir.x);
        molang.setFloat("variable.dir_y", beamDir.y);
        molang.setFloat("variable.dir_z", beamDir.z);
        molang.setFloat("variable.speed", baseSpeed);
        molang.setFloat("variable.lifetime", lifetime);
        try {
          dim.spawnParticle(
            orbitRender.windBeamParticleId,
            spawnPos,
            molang,
          );
        } catch {}
      }
    }
  }
}

/**
 * 楕円の長短軸比 a:b を、短い方を常に 1 とした小数表記（例: 1.4:1 / 1:1.4）に整形します。
 */
function formatEllipseRatio(a: number, b: number): string {
  if (a <= EPSILON || b <= EPSILON) return "1:1";
  const swapped = b > a;
  const major = swapped ? b : a;
  const minor = swapped ? a : b;
  const ratioStr = (major / minor).toFixed(1);
  if (ratioStr === "1.0") return "1:1";
  return swapped ? `1:${ratioStr}` : `${ratioStr}:1`;
}

export function formatOrbitHudText(
  player: Player,
  state: OrbitHookshotState,
  _distance: number,
): string {
  const { physics } = orbitHookshotConfig;
  const frame = evaluateStateOrbitFrame(player, state);

  const radiusStr = frame.idealRadius.toFixed(1);
  const ratioStr = formatEllipseRatio(
    frame.sliceAxisA,
    frame.sliceAxisB,
  );
  const speedBps = (frame.localSpeed * 20).toFixed(1);
  const pct = Math.min(999, Math.round(frame.centrifugalRatio * 100));
  const heightPart =
    Math.abs(state.heightOffset) >= 0.3
      ? ` §f| §3H${state.heightOffset >= 0 ? "+" : ""}${state.heightOffset.toFixed(1)}m`
      : "";

  if (state.transitionRemainingTicks > 0) {
    return `§bR:${radiusStr}m §f| §d${ratioStr}${heightPart} §f| §e${speedBps}m/s §f| §b突入カーブ(${state.transitionRemainingTicks}t)`;
  }
  if (state.autoExpandRemainingTicks > 0) {
    return `§bR:${radiusStr}m §f| §d${ratioStr}${heightPart} §f| §e${speedBps}m/s §f| §6自動拡張(${state.autoExpandRemainingTicks}t)`;
  }
  if (frame.sagDistance > 0.5) {
    const sagStr = frame.sagDistance.toFixed(1);
    return `§bR:${radiusStr}m §f| §d${ratioStr}${heightPart} §f| §7${speedBps}m/s §f| §c垂れ:${sagStr}/${physics.maxSagDistance.toFixed(1)}m`;
  }

  const color = pct >= 90 ? "§c" : pct >= 72 ? "§6" : "§a";
  return `§bR:${radiusStr}m §f| §d${ratioStr}${heightPart} §f| §e${speedBps}m/s §f| 遠心力:${color}${pct}%`;
}
