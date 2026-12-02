import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import {
  calculateVelocityImpulse,
  getMainhandItem,
  isBlockGone,
  isInputButtonPressed,
  isSneakButtonPressed,
  MINECRAFT_DRAG,
  resetFallDistance,
} from "../../../../lib/addon-utils";
import {
  ANTI_GRAVITY_CHARGE_OUTLINE_STYLE,
  ANTI_GRAVITY_FIELD_OUTLINE_STYLE,
  BlockOutlineRenderer,
} from "../../../render";
import { EPSILON } from "../../constants";
import { HookshotSystem } from "../../hookshot-system";
import { HookshotContext } from "../../types";
import { ANTI_GRAVITY_ITEM_ID, antiGravityHookshotConfig } from "./config";
import {
  applyApproachBrake,
  calculateHoverAccel,
  calculateRedirectEndVelocity,
  calculateRedirectVelocity,
  getAxisDrag,
  getCylinderRadius,
  getDefaultHoverHeight,
  getHoverProbeOrigins,
  getPerpendicularBasis,
  getRedirectRatio,
  getResidualPhysics,
  isInsideCylinder,
  isResidualFinished,
  replaceNormalComponent,
  stepVelocity,
  toDominantAxis,
  VANILLA_GRAVITY_DIR,
} from "./math";
import {
  ANTI_GRAVITY_FIELD_EFFECT_ID,
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityActiveField,
  AntiGravityFieldEffectData,
  AntiGravityFieldPlacement,
  AntiGravityResidual,
} from "./type";

const ZERO: Vector3 = { x: 0, y: 0, z: 0 };
/** 低速落下の効果中、下向きに動いているときのバニラの重力 (blocks/tick²) */
const SLOW_FALLING_GRAVITY = 0.01;
/** 床の面までの距離を測る線を、体の面より少し後ろから出す距離（面に触れていても測れるように） */
const PROBE_BACKOFF = 0.05;
/** 浮いたまま止まったとみなす速さ・距離の余裕 */
const HOVER_SETTLE_SPEED = 0.05;
const HOVER_SETTLE_MARGIN = 0.5;
/** 浮いたまま止まった状態から離れたとみなす速さ・距離の余裕（次に止まったときにもう一度消す） */
const HOVER_UNSETTLE_SPEED = 0.3;
const HOVER_UNSETTLE_MARGIN = 1;

function getChestLocation(player: Player): Vector3 {
  return Vector3Utils.add(player.location, { x: 0, y: 1, z: 0 });
}

function spawnParticleSafe(
  player: Player,
  particleId: string,
  location: Vector3,
): void {
  try {
    player.dimension.spawnParticle(particleId, location);
  } catch {}
}

function playSoundSafe(player: Player, soundId: string, pitch?: number): void {
  try {
    player.playSound(soundId, pitch !== undefined ? { pitch } : undefined);
  } catch {}
}

/** 他のフックショットに接続しているか（反重力は接続状態を作らないので、接続状態があれば他のフック） */
function isConnectedToOtherHook(player: Player): boolean {
  const state = HookshotSystem.getActiveState(player);
  return state !== null && HookshotSystem.isStateAnchored(state);
}

function isHoldingAntiGravity(player: Player): boolean {
  return getMainhandItem(player)?.typeId === ANTI_GRAVITY_ITEM_ID;
}

// ---------------------------------------------------------------------------
// 撃つ
// ---------------------------------------------------------------------------

function createResidual(field: AntiGravityActiveField): AntiGravityResidual {
  return {
    gravity: Vector3Utils.scale(
      field.gravityDir,
      antiGravityHookshotConfig.field.gravityMagnitude,
    ),
    gravityDir: field.gravityDir,
    elapsedTicks: 0,
  };
}

/**
 * 今の重力場を解除します。円柱の中にいれば、受けていた重力を残った重力として残します
 * （外にいれば、円柱から出たときの残った重力がそのまま続く）。
 */
function releaseField(data: AntiGravityFieldEffectData): void {
  const field = data.field;
  if (!field) return;
  if (field.wasInside) data.residual = createResidual(field);
  data.field = undefined;
  data.redirect = undefined;
}

/**
 * 撃つ処理（定義の customShot）。
 * - ブロックに当たった: 向きを確定し、今の重力場を解除して新しい展開待ちを置く
 * - 空振り: 重力場・展開待ち・残った重力をすべて消す
 * どちらでもクールダウン（固定）を始める。接続状態は作らない。
 */
export function shootAntiGravity(player: Player, ctx: HookshotContext): boolean {
  const config = antiGravityHookshotConfig;
  ctx.startCooldown(player, ANTI_GRAVITY_HOOKSHOT_ID, config.cooldownTicks);
  ctx.playSound(player, config.shotSoundId);

  const target = HookshotSystem.findShotTarget(player, config);
  if (!target || !target.valid) {
    if (HookshotSystem.getAfterEffect(player, ANTI_GRAVITY_FIELD_EFFECT_ID)) {
      HookshotSystem.endAfterEffect(player, ANTI_GRAVITY_FIELD_EFFECT_ID);
      ctx.playSound(player, config.effects.cancelSoundId);
    }
    return true;
  }

  const center: Vector3 = {
    x: target.anchor.x,
    y: target.anchor.y,
    z: target.anchor.z,
  };
  const placement: AntiGravityFieldPlacement = {
    blockLocation: {
      x: target.blockPos.x,
      y: target.blockPos.y,
      z: target.blockPos.z,
    },
    center,
    gravityDir: toDominantAxis(
      Vector3Utils.subtract(center, getChestLocation(player)),
    ),
  };

  const existing = HookshotSystem.getAfterEffect<AntiGravityFieldEffectData>(
    player,
    ANTI_GRAVITY_FIELD_EFFECT_ID,
  );
  if (existing) {
    releaseField(existing);
    existing.pending = { ...placement, elapsedTicks: 0 };
  } else {
    HookshotSystem.startAfterEffect<AntiGravityFieldEffectData>(
      player,
      ANTI_GRAVITY_FIELD_EFFECT_ID,
      { pending: { ...placement, elapsedTicks: 0 }, renderTicks: 0 },
    );
  }

  ctx.playSound(player, config.hitSoundId);
  ctx.consumeDurability(player, config.itemTypeId, player.selectedSlotIndex);
  return true;
}

// ---------------------------------------------------------------------------
// 毎 tick の更新
// ---------------------------------------------------------------------------

/** ラグ中のチャージ音（ピッチを上げながら鳴らす） */
function playChargeSound(player: Player, elapsedTicks: number): void {
  const { field, effects } = antiGravityHookshotConfig;
  if (elapsedTicks % effects.chargeSoundIntervalTicks !== 0) return;
  const progress = Math.min(1, elapsedTicks / Math.max(field.lagTicks, 1));
  playSoundSafe(
    player,
    effects.chargeSoundId,
    effects.chargePitchFrom +
      (effects.chargePitchTo - effects.chargePitchFrom) * progress,
  );
}

/** 展開待ちを進め、ラグが終わったら重力場を展開します */
function stepPending(player: Player, data: AntiGravityFieldEffectData): void {
  const pending = data.pending;
  if (!pending) return;
  if (isBlockGone(player.dimension, pending.blockLocation)) {
    data.pending = undefined;
    return;
  }
  pending.elapsedTicks += 1;
  playChargeSound(player, pending.elapsedTicks);
  if (pending.elapsedTicks < antiGravityHookshotConfig.field.lagTicks) return;

  releaseField(data);
  data.field = {
    blockLocation: pending.blockLocation,
    center: pending.center,
    gravityDir: pending.gravityDir,
    elapsedTicks: 0,
    hoverHeight: getDefaultHoverHeight(
      pending.gravityDir,
      antiGravityHookshotConfig.hover,
    ),
    wasInside: false,
    redirectUsed: false,
    wasBraking: false,
    hoverSettledReset: false,
  };
  data.pending = undefined;
  playSoundSafe(player, antiGravityHookshotConfig.effects.switchSoundId);
}

/** 胸位置が今の重力場の円柱の中にあるか */
function isPlayerInsideField(
  player: Player,
  field: AntiGravityActiveField,
): boolean {
  const config = antiGravityHookshotConfig.field;
  return isInsideCylinder(
    getChestLocation(player),
    field.center,
    Vector3Utils.scale(field.gravityDir, -1),
    getCylinderRadius(field.elapsedTicks, config),
    config.cylinderLength,
  );
}

/**
 * 反発を始めます（展開からの経過で弱まる割合 r で、速度を重力の向きへ曲げる）。
 * 他のフックショットに接続中・r が 0・速度がほぼ 0 のときは始めない（反発は使ったものとする）。
 */
function startRedirect(
  player: Player,
  data: AntiGravityFieldEffectData,
  field: AntiGravityActiveField,
): boolean {
  if (isConnectedToOtherHook(player)) return false;
  const ratio = getRedirectRatio(
    field.elapsedTicks,
    antiGravityHookshotConfig.redirect,
  );
  if (ratio <= 0) return false;
  const velocity = player.getVelocity();
  if (Vector3Utils.magnitude(velocity) < EPSILON) return false;

  data.redirect = {
    fromVelocity: { x: velocity.x, y: velocity.y, z: velocity.z },
    toVelocity: calculateRedirectEndVelocity(velocity, field.gravityDir, ratio),
    elapsedTicks: 0,
  };
  playSoundSafe(player, antiGravityHookshotConfig.effects.redirectSoundId);
  return true;
}

/**
 * 重力場の時間・消失・円柱への出入り・浮く高さの操作を処理します。
 * 展開してから初めて円柱に入った瞬間なら反発を始め、始めたら true を返します。
 */
function stepField(player: Player, data: AntiGravityFieldEffectData): boolean {
  const field = data.field;
  if (!field) return false;
  const config = antiGravityHookshotConfig;

  if (
    field.elapsedTicks >= config.field.durationTicks ||
    isBlockGone(player.dimension, field.blockLocation)
  ) {
    releaseField(data);
    return false;
  }

  let redirectStarted = false;
  const inside = isPlayerInsideField(player, field);
  if (inside && !field.wasInside) {
    data.residual = undefined;
    if (!field.redirectUsed) {
      field.redirectUsed = true;
      redirectStarted = startRedirect(player, data, field);
    }
  } else if (!inside && field.wasInside) {
    data.residual = createResidual(field);
    data.redirect = undefined;
  }
  field.wasInside = inside;

  // Jump・Shift で浮く高さを変える（反重力フックショットを持っているときだけ）
  if (isHoldingAntiGravity(player)) {
    const hover = config.hover;
    if (isInputButtonPressed(player, "Jump") || player.isJumping) {
      field.hoverHeight = Math.min(
        hover.heightMax,
        field.hoverHeight + hover.heightStep,
      );
    } else if (isSneakButtonPressed(player)) {
      field.hoverHeight = Math.max(0, field.hoverHeight - hover.heightStep);
    }
  }
  return redirectStarted;
}

/**
 * 重力の向き N にある床の面までの距離 d を測ります（数本の線のうち一番近いもの）。
 * maxDistance までに面がなければ Infinity。
 */
function measureFloorDistance(
  player: Player,
  field: AntiGravityActiveField,
  velocity: Vector3,
  maxDistance: number,
): number {
  const hover = antiGravityHookshotConfig.hover;
  const n = field.gravityDir;
  const tangent = Vector3Utils.subtract(
    velocity,
    Vector3Utils.scale(n, Vector3Utils.dot(velocity, n)),
  );
  const tangentSpeed = Vector3Utils.magnitude(tangent);
  const lookAhead =
    tangentSpeed > EPSILON
      ? Vector3Utils.scale(tangent, hover.lookAheadDistance / tangentSpeed)
      : null;
  const origins = getHoverProbeOrigins(
    player.location,
    n,
    hover.probeInset,
    lookAhead,
  );

  let nearest = Infinity;
  for (const origin of origins) {
    const start = Vector3Utils.subtract(
      origin,
      Vector3Utils.scale(n, PROBE_BACKOFF),
    );
    try {
      const hit = player.dimension.getBlockFromRay(start, n, {
        maxDistance: maxDistance + PROBE_BACKOFF,
        includeLiquidBlocks: false,
        includePassableBlocks: false,
      });
      if (!hit) continue;
      const point = Vector3Utils.add(hit.block.location, hit.faceLocation);
      const distance =
        Vector3Utils.dot(Vector3Utils.subtract(point, start), n) -
        PROBE_BACKOFF;
      nearest = Math.min(nearest, Math.max(0, distance));
    } catch {}
  }
  return nearest;
}

/**
 * プレイヤーへ力を与えます。
 * - 円柱の中: 重力場の重力＋浮く力（反発中は曲げている途中の速度）、最後に接近ブレーキ
 * - 残った重力がある: 残った重力（浮く力・ブレーキはない）
 * 他のフックショットに接続中・接地中は、バニラ重力との差分だけを足す（空気抵抗はバニラのまま）。
 */
function applyForces(
  player: Player,
  data: AntiGravityFieldEffectData,
  redirectStarted: boolean,
): void {
  const config = antiGravityHookshotConfig;
  const g = config.field.gravityMagnitude;
  const vanillaGravity = Vector3Utils.scale(VANILLA_GRAVITY_DIR, g);
  const connected = isConnectedToOtherHook(player);
  const velocity = player.getVelocity();
  const additiveOnly = connected || player.isOnGround;

  let target: Vector3 | null = null;
  let additive: Vector3 = ZERO;
  let resetFall = redirectStarted;

  const field = data.field;
  if (field && field.wasInside) {
    const n = field.gravityDir;
    const normalSpeed = Vector3Utils.dot(velocity, n);
    const probeDistance = Math.max(
      field.hoverHeight + config.hover.probeExtra,
      config.brake.height + Math.max(0, normalSpeed),
    );
    const distance = measureFloorDistance(
      player,
      field,
      velocity,
      probeDistance,
    );

    if (data.redirect && !connected) {
      target = calculateRedirectVelocity(
        data.redirect.fromVelocity,
        data.redirect.toVelocity,
        data.redirect.elapsedTicks + 1,
        Math.max(1, config.redirect.ticks),
      );
    } else {
      const hoverAccel = calculateHoverAccel(
        distance,
        field.hoverHeight,
        normalSpeed,
        g,
        config.hover,
      );
      const accel = Vector3Utils.scale(n, g - hoverAccel);
      if (additiveOnly) {
        additive = Vector3Utils.subtract(accel, vanillaGravity);
      } else {
        target = stepVelocity(
          velocity,
          accel,
          getAxisDrag(
            n,
            config.field.dragAlongGravity,
            config.field.dragAcrossGravity,
          ),
        );
      }
    }

    // 接近ブレーキ（床の面へ向かう速度だけ）
    const predictedNormal = target
      ? Vector3Utils.dot(target, n)
      : normalSpeed + Vector3Utils.dot(additive, n);
    const brakedNormal = applyApproachBrake(
      predictedNormal,
      distance,
      config.brake,
    );
    const braking = brakedNormal < predictedNormal;
    if (braking) {
      if (target) {
        target = replaceNormalComponent(target, n, brakedNormal);
      } else {
        additive = Vector3Utils.add(
          additive,
          Vector3Utils.scale(n, brakedNormal - predictedNormal),
        );
      }
      resetFall = true;
      if (!field.wasBraking) {
        playSoundSafe(
          player,
          config.effects.brakeSoundId,
          config.effects.brakeSoundPitch,
        );
      }
    }
    field.wasBraking = braking;

    // 浮いたまま止まった瞬間に、それまでにためた落下距離を消す（止まるたびに1回）
    if (
      !field.hoverSettledReset &&
      !braking &&
      Math.abs(normalSpeed) < HOVER_SETTLE_SPEED &&
      distance <= field.hoverHeight + HOVER_SETTLE_MARGIN
    ) {
      field.hoverSettledReset = true;
      resetFall = true;
    } else if (
      field.hoverSettledReset &&
      (Math.abs(normalSpeed) > HOVER_UNSETTLE_SPEED ||
        !(distance <= field.hoverHeight + HOVER_UNSETTLE_MARGIN))
    ) {
      field.hoverSettledReset = false;
    }
  } else if (data.residual) {
    const physics = getResidualPhysics(data.residual, config.field);
    if (additiveOnly) {
      additive = Vector3Utils.subtract(physics.gravity, vanillaGravity);
    } else {
      target = stepVelocity(velocity, physics.gravity, physics.drag);
    }
  } else {
    return;
  }

  if (resetFall) resetFallDistance(player);

  const impulse = target
    ? calculateVelocityImpulse({
        targetVelocity: target,
        currentVelocity: velocity,
        dragXZ: MINECRAFT_DRAG.air.xz,
        dragY: MINECRAFT_DRAG.air.y,
        // 低速落下を付けた tick は、下向きに動くときのバニラの重力が変わる
        gravity: resetFall && target.y < 0 ? SLOW_FALLING_GRAVITY : g,
      })
    : additive;
  if (impulse.x !== 0 || impulse.y !== 0 || impulse.z !== 0) {
    try {
      player.applyImpulse(impulse);
    } catch {}
  }
}

/**
 * 余韻エフェクトの onTick: 展開待ち → 重力場 → 力の適用 → 時間を進める。
 * 何も残っていなければ false を返して終わる。
 */
export function tickAntiGravityField(
  player: Player,
  data: AntiGravityFieldEffectData,
): boolean {
  const config = antiGravityHookshotConfig;
  stepPending(player, data);
  const redirectStarted = stepField(player, data);
  applyForces(player, data, redirectStarted);

  if (data.field) data.field.elapsedTicks += 1;
  if (data.redirect) {
    data.redirect.elapsedTicks += 1;
    if (data.redirect.elapsedTicks >= Math.max(1, config.redirect.ticks)) {
      data.redirect = undefined;
    }
  }
  if (data.residual) {
    data.residual.elapsedTicks += 1;
    if (isResidualFinished(data.residual, config.field)) {
      data.residual = undefined;
    }
  }
  return !!(data.pending || data.field || data.residual);
}

/** 慣性飛行を止めるか（重力場の影響を受けているか、残った重力がある間） */
export function isAntiGravityAffecting(
  data: AntiGravityFieldEffectData,
): boolean {
  return !!(data.field?.wasInside || data.residual);
}

// ---------------------------------------------------------------------------
// 描画
// ---------------------------------------------------------------------------

/** アンカーブロックの中心から円柱の軸の向き（プレイヤーの側）へ直線を描きます */
function renderAxisLine(
  player: Player,
  placement: AntiGravityFieldPlacement,
): void {
  const { effects } = antiGravityHookshotConfig;
  const axis = Vector3Utils.scale(placement.gravityDir, -1);
  const count = Math.floor(effects.displayLength / effects.lineSpacing);
  for (let i = 0; i <= count; i++) {
    spawnParticleSafe(
      player,
      effects.particleId,
      Vector3Utils.add(
        placement.center,
        Vector3Utils.scale(axis, i * effects.lineSpacing),
      ),
    );
  }
}

/** 軸に沿って一定間隔で、円柱の範囲を示す円を描きます */
function renderRings(
  player: Player,
  placement: AntiGravityFieldPlacement,
  radius: number,
): void {
  if (radius <= 0) return;
  const { effects } = antiGravityHookshotConfig;
  const axis = Vector3Utils.scale(placement.gravityDir, -1);
  const [u, v] = getPerpendicularBasis(axis);
  for (
    let along = effects.ringSpacing;
    along <= effects.displayLength + 0.001;
    along += effects.ringSpacing
  ) {
    const ringCenter = Vector3Utils.add(
      placement.center,
      Vector3Utils.scale(axis, along),
    );
    for (let i = 0; i < effects.ringPointCount; i++) {
      const angle = (i / effects.ringPointCount) * Math.PI * 2;
      spawnParticleSafe(
        player,
        effects.ringParticleId,
        Vector3Utils.add(
          ringCenter,
          Vector3Utils.add(
            Vector3Utils.scale(u, Math.cos(angle) * radius),
            Vector3Utils.scale(v, Math.sin(angle) * radius),
          ),
        ),
      );
    }
  }
}

/** 胸位置から、今実際に受けている重力の向きへ点を並べます */
function renderGravityIndicator(
  player: Player,
  gravity: Vector3,
  dotCount: number,
): void {
  const { effects } = antiGravityHookshotConfig;
  const magnitude = Vector3Utils.magnitude(gravity);
  if (magnitude < EPSILON || dotCount <= 0) return;
  const dir = Vector3Utils.scale(gravity, 1 / magnitude);
  const chest = getChestLocation(player);
  for (let i = 0; i < dotCount; i++) {
    spawnParticleSafe(
      player,
      effects.particleId,
      Vector3Utils.add(
        chest,
        Vector3Utils.scale(
          dir,
          effects.indicatorStartOffset + effects.indicatorDotSpacing * i,
        ),
      ),
    );
  }
}

/**
 * 余韻エフェクトの render: アンカーブロックの輪郭・軸の直線・円・胸の点。
 */
export function renderAntiGravityField(
  player: Player,
  data: AntiGravityFieldEffectData,
): void {
  const config = antiGravityHookshotConfig;
  const { effects } = config;
  const ticks = data.renderTicks;
  data.renderTicks += 1;

  const pending = data.pending;
  if (pending) {
    BlockOutlineRenderer.drawBlockOutline(
      player.dimension,
      pending.blockLocation,
      ANTI_GRAVITY_CHARGE_OUTLINE_STYLE,
    );
    if (ticks % effects.lineIntervalTicks === 0) {
      renderAxisLine(player, pending);
    }
  }

  const field = data.field;
  if (field) {
    BlockOutlineRenderer.drawBlockOutline(
      player.dimension,
      field.blockLocation,
      ANTI_GRAVITY_FIELD_OUTLINE_STYLE,
    );
    // 次の展開待ちがある間は、その演出と重ならないよう直線と円を描かない
    if (!pending) {
      if (ticks % effects.lineIntervalTicks === 0) {
        renderAxisLine(player, field);
      }
      if (ticks % effects.ringIntervalTicks === 0) {
        renderRings(
          player,
          field,
          getCylinderRadius(field.elapsedTicks, config.field),
        );
      }
    }
  }

  if (ticks % effects.indicatorIntervalTicks !== 0) return;
  if (field?.wasInside) {
    renderGravityIndicator(
      player,
      Vector3Utils.scale(field.gravityDir, config.field.gravityMagnitude),
      effects.indicatorDotCount,
    );
  } else if (data.residual) {
    const physics = getResidualPhysics(data.residual, config.field);
    renderGravityIndicator(
      player,
      physics.gravity,
      Math.ceil(effects.indicatorDotCount * (1 - physics.fade)),
    );
  }
}

// ---------------------------------------------------------------------------
// 登録
// ---------------------------------------------------------------------------

/** 重力場の余韻エフェクトを共通システムに登録します */
export function registerAntiGravityFieldEffect(): void {
  HookshotSystem.registerAfterEffect<AntiGravityFieldEffectData>({
    id: ANTI_GRAVITY_FIELD_EFFECT_ID,
    hookshotId: ANTI_GRAVITY_HOOKSHOT_ID,
    onTick: (player, data) => tickAntiGravityField(player, data),
    render: (player, data) => renderAntiGravityField(player, data),
    endOn: { dimension: true },
    suppressesInertia: (_player, data) => isAntiGravityAffecting(data),
  });
}
