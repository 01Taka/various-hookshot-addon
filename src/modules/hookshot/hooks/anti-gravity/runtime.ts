import { Vector3Utils } from "@minecraft/math";
import {
  Dimension,
  EntityDamageCause,
  EntityHurtBeforeEvent,
  MolangVariableMap,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import {
  getMainhandItem,
  isBlockGone,
  isInputButtonPressed,
  isSneakButtonPressed,
  MotionOutput,
  MotionSnapshot,
  readPlayerMedium,
  resetFallDistance,
  TemporaryLevitationManager,
} from "../../../../lib/addon-utils";
import { motionSystem } from "../../../../lib/addon-utils";
import { MOTION_OWNERS } from "../../../motion-owners";
import { AeroVestSystem } from "../../../sub-items";
import {
  ANTI_GRAVITY_CHARGE_OUTLINE_STYLE,
  ANTI_GRAVITY_FIELD_OUTLINE_STYLE,
  BlockOutlineRenderer,
} from "../../../render";
import { EPSILON } from "../../constants";
import { HookshotSystem } from "../../hookshot-system";
import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import { antiGravityHoverProbe } from "./hover-probe";
import {
  AntiGravityHoverMode,
  antiGravityHoverSettings,
  calculatePreciseNormalTarget,
  convertPreciseTargetToImpulse,
  HoverReading,
  readHoverState,
  rememberHoverTarget,
  resetHoverPrediction,
} from "./hover-precise";
import { HookshotContext } from "../../types";
import { ANTI_GRAVITY_ITEM_ID, antiGravityHookshotConfig } from "./config";
import {
  applyApproachBrake,
  calculateHoverAccel,
  getBodyPhysics,
  getBodyStrength,
  getCylinderRadius,
  getPerpendicularBasis,
  getFloorFaceCenter,
  getProbeOrigins,
  isInsideCylinder,
  replaceNormalComponent,
  isWithinAngle,
  stepVelocity,
  toDominantAxisExcluding,
  VANILLA_AIR_DRAG,
  VANILLA_GRAVITY_DIR,
} from "./math";
import {
  calculateCustomMovement,
  releaseVanillaMovementLock,
  setVanillaMovementLocked,
} from "./movement";
import {
  ANTI_GRAVITY_FIELD_EFFECT_ID,
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityActiveField,
  AntiGravityBody,
  AntiGravityFieldEffectData,
  AntiGravityFieldPlacement,
} from "./type";

const ZERO: Vector3 = { x: 0, y: 0, z: 0 };
/** 床の面までの距離を測る線を、体の面より少し後ろから出す距離（面に触れていても測れるように） */
const PROBE_BACKOFF = 0.05;
/** アンカーの円を、ブロックの中心から軸の向きへずらす距離（撃った面の少し外。ブロックに埋もれないように） */
const ANCHOR_RING_OFFSET = 0.55;

function getChestLocation(player: Player): Vector3 {
  return Vector3Utils.add(player.location, { x: 0, y: 1, z: 0 });
}

function spawnParticleSafe(
  player: Player,
  particleId: string,
  location: Vector3,
  molangVariables?: MolangVariableMap,
): void {
  try {
    player.dimension.spawnParticle(particleId, location, molangVariables);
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

function getEffectData(player: Player): AntiGravityFieldEffectData | null {
  return HookshotSystem.getAfterEffect<AntiGravityFieldEffectData>(
    player,
    ANTI_GRAVITY_FIELD_EFFECT_ID,
  );
}

// ---------------------------------------------------------------------------
// 撃つ
// ---------------------------------------------------------------------------

/**
 * 撃つ処理（定義の customShot）。
 * - ブロックに当たった: 視線の向きから向きを確定し（今受けている体の重力と同じ向きは除く）、
 *   今の重力場を解除して新しい展開待ちを置く（体の重力はそのまま）
 * - 今受けている体の重力の向きから bounceAngleDeg 以内を狙った: 弾かれる（何も変えない。耐久値も消費しない）
 * - 空振り: 弾かれたときと同じく、何も変えない（耐久値も消費しない）
 * どれでもクールダウン（固定）を始める。接続状態は作らない。
 */
export function shootAntiGravity(
  player: Player,
  ctx: HookshotContext,
): boolean {
  const config = antiGravityHookshotConfig;
  ctx.startCooldown(player, ANTI_GRAVITY_HOOKSHOT_ID, config.cooldownTicks);
  ctx.playSound(player, config.shotSoundId);

  // 空振りは弾かれたときと同じく、何も変えない（解除は Shift の長押し。§6.4・§8.2）
  const target = HookshotSystem.findShotTarget(player, config);
  if (!target || !target.valid) {
    ctx.playSound(player, config.effects.bounceSoundId);
    return true;
  }

  // 今受けている体の重力（円柱から出て弱まっている間も含む）と同じ向きにはしない（§3.3）。
  // 同じ向きをほぼまっすぐ狙ったら弾かれる
  const existing = getEffectData(player);
  const excluded = existing?.body?.gravityDir ?? null;
  const view = player.getViewDirection();
  if (excluded && isWithinAngle(view, excluded, config.field.bounceAngleDeg)) {
    ctx.playSound(player, config.effects.bounceSoundId);
    return true;
  }

  const center: Vector3 = {
    x: target.anchor.x,
    y: target.anchor.y,
    z: target.anchor.z,
  };
  const pending = {
    blockLocation: {
      x: target.blockPos.x,
      y: target.blockPos.y,
      z: target.blockPos.z,
    },
    center,
    gravityDir: toDominantAxisExcluding(view, excluded),
    elapsedTicks: 0,
  };

  // 今の重力場をすぐ解除する。新しい円柱に入るまでは円柱の外なので、ワープしない（§6.10）
  if (existing) {
    existing.field = undefined;
    existing.pending = pending;
  } else {
    HookshotSystem.startAfterEffect<AntiGravityFieldEffectData>(
      player,
      ANTI_GRAVITY_FIELD_EFFECT_ID,
      { pending, renderTicks: 0 },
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

  data.field = {
    blockLocation: pending.blockLocation,
    center: pending.center,
    gravityDir: pending.gravityDir,
    elapsedTicks: 0,
    entered: false,
  };
  data.pending = undefined;
  playSoundSafe(player, antiGravityHookshotConfig.effects.switchSoundId);
}

/** 胸位置が重力場の円柱の中にあるか */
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
  );
}

/**
 * 重力場の消失を判定し、円柱の中にいれば体の重力を満タンにします（効果時間はない）。
 * 初めて入った瞬間は浮く高さを基準に戻し、展開してすぐなら反発します（反発するなら true）。
 */
function stepField(player: Player, data: AntiGravityFieldEffectData): boolean {
  const field = data.field;
  if (!field) return false;
  const config = antiGravityHookshotConfig;

  if (field.exitSoundCooldownTicks && field.exitSoundCooldownTicks > 0) {
    field.exitSoundCooldownTicks -= 1;
  }

  if (isBlockGone(player.dimension, field.blockLocation)) {
    data.field = undefined;
    return false;
  }
  if (!isPlayerInsideField(player, field)) {
    if (
      field.wasInside &&
      !(field.exitSoundCooldownTicks && field.exitSoundCooldownTicks > 0)
    ) {
      playSoundSafe(player, config.effects.fieldExitSoundId);
      field.exitSoundCooldownTicks = config.effects.fieldExitSoundCooldownTicks;
    }
    field.wasInside = false;
    // 広がりきった後に円柱の外にいれば、もう入ることはまずないので解除する（§5.1）
    if (field.elapsedTicks >= config.field.radiusGrowTicks)
      data.field = undefined;
    return false;
  }
  field.wasInside = true;

  const firstEntry = !field.entered;
  field.entered = true;
  if (!data.body || firstEntry) {
    data.body = {
      gravityDir: field.gravityDir,
      elapsedTicks: 0,
      hoverHeight: config.hover.height,
      wasBraking: data.body?.wasBraking ?? false,
      anchorCenter: field.center,
    };
  } else {
    const dirChanged =
      data.body.gravityDir.x !== field.gravityDir.x ||
      data.body.gravityDir.y !== field.gravityDir.y ||
      data.body.gravityDir.z !== field.gravityDir.z;
    data.body.gravityDir = field.gravityDir;
    data.body.elapsedTicks = 0;
    data.body.anchorCenter = field.center;
    if (dirChanged) {
      data.body.stableFloorCoord = undefined;
      data.body.stepSwitchOrigin = undefined;
    }
  }

  if (
    !firstEntry ||
    field.elapsedTicks > config.field.redirectWindowTicks ||
    isConnectedToOtherHook(player) ||
    Vector3Utils.magnitude(player.getVelocity()) < EPSILON
  ) {
    return false;
  }
  // 速い反発の直後に、刺し直したアンカーへすぐワープしないようにする（§6.10）
  const { warp } = config;
  if (
    Vector3Utils.magnitude(player.getVelocity()) >=
    getWarpSpeedThreshold(player) * warp.graceRatio
  ) {
    data.warpHoldTicks = Math.max(data.warpHoldTicks ?? 0, warp.graceTicks);
  }
  playSoundSafe(player, config.effects.redirectSoundId);
  return true;
}

/**
 * ホバー中か: 前の tick に測った床の面が、浮く力の届く範囲（浮く高さ + probeExtra）にある（接地を含む）。
 */
function isHovering(body: AntiGravityBody): boolean {
  const distance = body.floorDistance;
  return (
    distance !== undefined &&
    distance <= body.hoverHeight + antiGravityHookshotConfig.hover.probeExtra
  );
}

/**
 * Jump・Shift で浮く高さを変えます（§6.4）。反重力フックショット、またはフックショット以外のアイテム（素手含む）を持ち、ホバー中のときに効く。
 * - Jump を押している間: heightMax まで上がる
 * - Shift を押している間: heightMin まで下がる。下げきってから一定間隔で予告音を鳴らし、
 *   cancelHoldTicks 押し続けたら true（すべて解除する）
 * - どちらも押していない（またはホバー中でない・他のフックショットを持っている）: 基準の高さへ戻る
 */
function stepHoverInput(player: Player, body: AntiGravityBody): boolean {
  const { hover, effects } = antiGravityHookshotConfig;
  const mainhandId = getMainhandItem(player)?.typeId;
  const isOtherHookshot =
    mainhandId !== undefined &&
    mainhandId !== ANTI_GRAVITY_ITEM_ID &&
    HookshotSystem.isHookshotItem(mainhandId);
  const active = !isOtherHookshot && isHovering(body);
  const jump =
    active && (isInputButtonPressed(player, "Jump") || player.isJumping);
  const sneak = active && !jump && isSneakButtonPressed(player);

  const delay = Math.max(0, hover.cancelBeepDelayTicks);
  const interval = Math.max(1, hover.cancelBeepIntervalTicks);
  if (!sneak) {
    if ((body.shiftHoldTicks ?? 0) >= delay && !jump) {
      body.edgeHoldTicks = hover.edgeHoldGraceTicks;
    } else if (!jump && body.edgeHoldTicks && body.edgeHoldTicks > 0) {
      body.edgeHoldTicks -= 1;
    }
    body.shiftHoldTicks = 0;
  }
  if (jump) {
    body.edgeHoldTicks = 0;
    body.hoverHeight = Math.min(
      hover.heightMax,
      body.hoverHeight + hover.heightStep,
    );
  } else if (sneak) {
    if (body.hoverHeight > hover.heightMin) {
      body.hoverHeight = Math.max(
        hover.heightMin,
        body.hoverHeight - hover.heightStep,
      );
      if (body.hoverHeight <= hover.heightMin) {
        body.shiftHoldTicks = 0;
        body.edgeHoldTicks = 0;
      }
    } else {
      const ticks = (body.shiftHoldTicks ?? 0) + 1;
      body.shiftHoldTicks = ticks;
      body.edgeHoldTicks = 0;
      if (ticks >= delay && (ticks - delay) % interval === 0) {
        const beepIndex = (ticks - delay) / interval;
        if (beepIndex < hover.cancelBeepCount) {
          playSoundSafe(
            player,
            effects.hoverBottomSoundId,
            0.8 + 0.2 * beepIndex,
          );
        }
      }
      if (ticks >= hover.cancelHoldTicks) return true;
    }
  } else if ((body.edgeHoldTicks ?? 0) > 0) {
    body.hoverHeight = hover.heightMin;
  } else if (body.hoverHeight < hover.height) {
    body.hoverHeight = Math.min(
      hover.height,
      body.hoverHeight + hover.heightStep,
    );
  } else if (body.hoverHeight > hover.height) {
    body.hoverHeight = Math.max(
      hover.height,
      body.hoverHeight - hover.heightStep,
    );
  }
  body.sneakingEdgeHold = sneak && body.hoverHeight <= hover.height;
  return false;
}

/**
 * 自前の移動（§6.9）を使うか: 体の重力がある間、滑空・飛行していなければ使う
 * （浮いている・接地・他のフックショットに接続のどれでも。このときバニラの移動の許可を切る）。
 */
function shouldUseCustomMovement(player: Player): boolean {
  if (!antiGravityHookshotConfig.movement.disableVanillaMovement) return false;
  return !player.isGliding && !player.isFlying;
}

/**
 * 接地中の追加の力に自前の移動を足し、水平の速度にかかる地面の摩擦を空中の空気抵抗に置き換えます。
 * 接地中はエンジンが水平の速度に地面の摩擦を掛けるので、狙う速度を摩擦で割って逆算する。
 */
function addGroundMovement(
  velocity: Vector3,
  additive: Vector3,
  moveAccel: Vector3,
): Vector3 {
  const friction = antiGravityHookshotConfig.movement.vanillaGroundFriction;
  const result = Vector3Utils.add(additive, moveAccel);
  const targetX = (velocity.x + result.x) * VANILLA_AIR_DRAG.x;
  const targetZ = (velocity.z + result.z) * VANILLA_AIR_DRAG.z;
  return {
    x: targetX / friction - velocity.x,
    y: result.y,
    z: targetZ / friction - velocity.z,
  };
}

/** 段差とみなす床面の軸座標の差 (blocks) */
const STEP_HEIGHT_THRESHOLD = 0.2;
/** 同じ床面とみなす軸座標の誤差 (blocks) */
const SAME_FLOOR_EPSILON = 0.05;
/** カウントダウン中の縁止まりで「段差を降りる」とみなす深さの差 (blocks) */
const EDGE_DROP_THRESHOLD = 0.25;

/** 重力の向き n に垂直なワールド座標軸の単位ベクトル2本を返します */
function getTangentWorldAxes(gravityDir: Vector3): [Vector3, Vector3] {
  if (Math.abs(gravityDir.y) > 0.5) {
    return [
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
    ];
  }
  if (Math.abs(gravityDir.x) > 0.5) {
    return [
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: 1 },
    ];
  }
  return [
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
  ];
}

/**
 * 床側の面の4隅のみ（先読みなし）から床までの最小距離を測ります。
 * 縁止まり判定用。
 */
function measureCornerFloorDistance(
  player: Player,
  originBase: Vector3,
  gravityDir: Vector3,
  maxDistance: number,
): number {
  let nearest = Infinity;
  for (const origin of getProbeOrigins(originBase, gravityDir, null)) {
    const start = Vector3Utils.subtract(
      origin,
      Vector3Utils.scale(gravityDir, PROBE_BACKOFF),
    );
    try {
      const hit = player.dimension.getBlockFromRay(start, gravityDir, {
        maxDistance: maxDistance + PROBE_BACKOFF,
        includeLiquidBlocks: false,
        includePassableBlocks: false,
      });
      if (!hit) continue;
      const block = hit.block.location;
      const point = {
        x: block.x + Math.max(0, -gravityDir.x),
        y: block.y + Math.max(0, -gravityDir.y),
        z: block.z + Math.max(0, -gravityDir.z),
      };
      const distance = Math.max(
        0,
        Vector3Utils.dot(Vector3Utils.subtract(point, start), gravityDir) -
          PROBE_BACKOFF,
      );
      if (distance < nearest) nearest = distance;
    } catch {}
  }
  return nearest;
}

/**
 * 段差付近でのぶれ防止（ヒステリシス）を適用して採用する距離を返します。
 * 前回採用した床面と今回の最短床面に段差があり、かつ両方の床面がプローブに見えている（境界を跨いでいる）場合、
 * 境界を検出した位置から床面に沿って stepMargin 以上移動するまでは前回の床面の距離を維持します。
 */
function resolveFloorDistanceWithMargin(
  body: AntiGravityBody,
  originBase: Vector3,
  gravityDir: Vector3,
  nearestDist: number,
  nearestFloorCoord: number,
  prevDist: number,
): number {
  const prevFloorCoord = body.stableFloorCoord;
  if (
    prevFloorCoord !== undefined &&
    Number.isFinite(nearestDist) &&
    Number.isFinite(prevDist) &&
    Math.abs(nearestFloorCoord - prevFloorCoord) >= STEP_HEIGHT_THRESHOLD
  ) {
    if (!body.stepSwitchOrigin) {
      body.stepSwitchOrigin = {
        x: originBase.x,
        y: originBase.y,
        z: originBase.z,
      };
      return prevDist;
    }
    const delta = Vector3Utils.subtract(originBase, body.stepSwitchOrigin);
    const tangentDelta = Vector3Utils.subtract(
      delta,
      Vector3Utils.scale(gravityDir, Vector3Utils.dot(delta, gravityDir)),
    );
    if (
      Vector3Utils.magnitude(tangentDelta) <
      antiGravityHookshotConfig.hover.stepMargin
    ) {
      return prevDist;
    }
  }

  body.stableFloorCoord = Number.isFinite(nearestFloorCoord)
    ? nearestFloorCoord
    : undefined;
  body.stepSwitchOrigin = undefined;
  return nearestDist;
}

/**
 * 重力の向き N にある床の面までの距離 d を測ります（床側の面の4つの角と、移動している向きの前側の角の少し先。一番近いもの）。
 * maxDistance までに面がなければ Infinity。
 */
function measureFloorDistance(
  player: Player,
  gravityDir: Vector3,
  velocity: Vector3,
  maxDistance: number,
  originBase: Vector3 = player.location,
  body?: AntiGravityBody,
): number {
  const tangent = Vector3Utils.subtract(
    velocity,
    Vector3Utils.scale(gravityDir, Vector3Utils.dot(velocity, gravityDir)),
  );
  const tangentSpeed = Vector3Utils.magnitude(tangent);
  const lookAhead =
    tangentSpeed > EPSILON
      ? Vector3Utils.scale(
          tangent,
          antiGravityHookshotConfig.hover.lookAheadDistance / tangentSpeed,
        )
      : null;

  let nearest = Infinity;
  let nearestFloorCoord = Infinity;
  let prevDist = Infinity;
  const prevFloorCoord = body?.stableFloorCoord;

  for (const origin of getProbeOrigins(originBase, gravityDir, lookAhead)) {
    const start = Vector3Utils.subtract(
      origin,
      Vector3Utils.scale(gravityDir, PROBE_BACKOFF),
    );
    try {
      const hit = player.dimension.getBlockFromRay(start, gravityDir, {
        maxDistance: maxDistance + PROBE_BACKOFF,
        includeLiquidBlocks: false,
        includePassableBlocks: false,
      });
      if (!hit) continue;
      // hit.faceLocation は面の向きによって 1 ブロック奥にずれる（MCPE-223452。note/bug.md）ので使わない。
      // レイは軸に沿って撃つので、手前の面は N が負の軸ならブロックの座標 + 1、正ならブロックの座標そのまま。
      const block = hit.block.location;
      const point = {
        x: block.x + Math.max(0, -gravityDir.x),
        y: block.y + Math.max(0, -gravityDir.y),
        z: block.z + Math.max(0, -gravityDir.z),
      };
      const distance = Math.max(
        0,
        Vector3Utils.dot(Vector3Utils.subtract(point, start), gravityDir) -
          PROBE_BACKOFF,
      );
      const floorCoord = Vector3Utils.dot(point, gravityDir);
      if (distance < nearest) {
        nearest = distance;
        nearestFloorCoord = floorCoord;
      }
      if (
        prevFloorCoord !== undefined &&
        Math.abs(floorCoord - prevFloorCoord) <= SAME_FLOOR_EPSILON
      ) {
        prevDist = Math.min(prevDist, distance);
      }
    } catch {}
  }

  if (!body) return nearest;
  return resolveFloorDistanceWithMargin(
    body,
    originBase,
    gravityDir,
    nearest,
    nearestFloorCoord,
    prevDist,
  );
}

/**
 * 体の重力からプレイヤーへ力を与えます（円柱の中でも外でも同じ1通り）。
 * 重力（強さでバニラと補間）＋浮く力 → 接近ブレーキ。反発の tick は速度を重力の向きへ曲げる。
 * 他のフックショットに接続中・接地中は、バニラ重力との差分だけを足す（空気抵抗はバニラのまま）。
 * customMove のときは、自前の移動の加速度も含める（接地中は地面の摩擦を空気抵抗に置き換える。§6.9）。
 */
function applyBodyForces(
  player: Player,
  body: AntiGravityBody,
  redirect: boolean,
  customMove: boolean,
): void {
  const config = antiGravityHookshotConfig;
  const g = config.body.gravityMagnitude;
  const n = body.gravityDir;
  const strength = getBodyStrength(body.elapsedTicks, config.body);
  const physics = getBodyPhysics(n, strength, config.body);
  const velocity = player.getVelocity();
  const connected = isConnectedToOtherHook(player);
  const additiveOnly = connected || player.isOnGround;

  const normalSpeed = Vector3Utils.dot(velocity, n);
  const distance = measureFloorDistance(
    player,
    n,
    velocity,
    Math.max(
      body.hoverHeight + config.hover.probeExtra,
      config.brake.height + Math.max(0, normalSpeed),
    ),
    player.location,
    body,
  );
  // 床の面の円（§10.3）に使う
  body.floorDistance = distance;

  const precise = antiGravityHoverSettings.method === "precise";
  const location = player.location;
  /** precise で浮かせる計算に使った読み取り（古い読み取りなら予測） */
  let reading: HoverReading | null = null;
  let target: Vector3 | null = null;
  let additive: Vector3 = ZERO;
  if (redirect) {
    target = Vector3Utils.scale(n, Vector3Utils.magnitude(velocity));
  } else {
    const hoverAccel = calculateHoverAccel(
      distance,
      body.hoverHeight,
      normalSpeed,
      strength,
      g,
      config.hover,
    );
    const accel = Vector3Utils.subtract(
      physics.gravity,
      Vector3Utils.scale(n, hoverAccel),
    );
    let moveAccel = customMove ? calculateCustomMovement(player, body) : ZERO;
    if (additiveOnly) {
      additive = Vector3Utils.subtract(
        accel,
        Vector3Utils.scale(VANILLA_GRAVITY_DIR, g),
      );
      if (customMove) {
        // 他のフックショットに接続中: 空中なので、加速度をそのまま足せば空気抵抗がかかる
        // 接地中: 地面の摩擦を打ち消して、空中と同じ空気抵抗にする
        additive =
          player.isOnGround && !connected
            ? addGroundMovement(velocity, additive, moveAccel)
            : Vector3Utils.add(additive, moveAccel);
      }
    } else if (precise) {
      // 計測した物理に合わせた計算（hover-precise.ts）。床の向きは速度の制御、それ以外は体の重力のまま
      reading = readHoverState(player, location, velocity, distance, n);
      const base = stepVelocity(
        reading.velocity,
        Vector3Utils.add(physics.gravity, moveAccel),
        physics.drag,
      );
      const targetN = calculatePreciseNormalTarget({
        normalSpeed: Vector3Utils.dot(reading.velocity, n),
        distance: reading.distance,
        hoverHeight: body.hoverHeight,
        strength,
        gravityN: Vector3Utils.dot(physics.gravity, n),
        dragN:
          Math.abs(n.x) * physics.drag.x +
          Math.abs(n.y) * physics.drag.y +
          Math.abs(n.z) * physics.drag.z,
        maxAccel: config.hover.maxAccel,
        probeExtra: config.hover.probeExtra,
      });
      target = replaceNormalComponent(base, n, targetN);
    } else {
      target = stepVelocity(
        velocity,
        Vector3Utils.add(accel, moveAccel),
        physics.drag,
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
    strength,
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
    if (!body.wasBraking) {
      playSoundSafe(
        player,
        config.effects.brakeSoundId,
        config.effects.brakeSoundPitch,
      );
    }
  }
  body.wasBraking = braking;

  let impulse: Vector3;
  if (!target) {
    impulse = additive;
  } else if (precise) {
    impulse = convertPreciseTargetToImpulse(
      target,
      reading ? reading.velocity : velocity,
      readPlayerMedium(player),
      player.isOnGround,
    );
  } else {
    impulse = convertTargetVelocityToImpulse(player, target);
  }
  if (reading && target)
    rememberHoverTarget(player, location, reading, target, n);
  else resetHoverPrediction(player);
  motionSystem.addImpulse(player, MOTION_OWNERS.antiGravity, impulse);
  if (antiGravityHoverProbe.active) {
    antiGravityHoverProbe.emit({
      player,
      location,
      velocity,
      method: antiGravityHoverSettings.method,
      predicted: reading?.predicted ?? false,
      gravityDir: n,
      hoverHeight: body.hoverHeight,
      distance,
      normalSpeed,
      strength,
      onGround: player.isOnGround,
      additive: target === null,
      redirect,
      braking,
      impulse,
      staleRatio: 0,
      hoverMode: "normal",
      bobPhase: null,
      stepOut: false,
    });
  }
}

const LAG_ENTER_STALE_RATIO = 0.15;
const LAG_EXIT_STALE_RATIO = 0.05;
const LAG_EXIT_CALM_TICKS = 40;
const LAG_BLEND_STEP = 1 / 6;
const BOB_HALF_BAND = 0.3;
const BOB_UP_SPEED = 0.035;
const BOB_DOWN_SPEED = 0.025;
const FAST_DOWN_SPEED = 0.12;
const BOB_VELOCITY_GAIN = 0.15;
const POS_VEL_MAX_HISTORY_TICKS = 12;
const POS_VEL_STALE_FALLBACK_TICKS = 10;
const POS_VEL_MIN_DT = 4;
const POS_VEL_MAX_DT = 6;
const POS_VEL_TARGET_DT = 5;
const STEP_DETECT_WINDOW_TICKS = 3;
const STEP_FLOOR_JUMP_THRESHOLD = 0.3;

interface FreshPositionSample {
  tick: number;
  pos: Vector3;
}

interface FloorCoordSample {
  tick: number;
  coord: number;
}

interface HoverLagState {
  active: boolean;
  calmTicks: number;
  phase: "up" | "down";
  blend: number;
  posHistory: FreshPositionSample[];
  floorHistory: FloorCoordSample[];
  stepRecovery: boolean;
}

const hoverLagStates = new Map<string, HoverLagState>();
const hoverLevitation = new TemporaryLevitationManager();

function getOrCreateLagState(playerId: string): HoverLagState {
  let s = hoverLagStates.get(playerId);
  if (!s) {
    s = {
      active: false,
      calmTicks: 0,
      phase: "up",
      blend: 0,
      posHistory: [],
      floorHistory: [],
      stepRecovery: false,
    };
    hoverLagStates.set(playerId, s);
  }
  return s;
}

function detectFloorJump(
  lagState: HoverLagState,
  nowTick: number,
  floorCoord: number,
): boolean {
  const hist = lagState.floorHistory;
  while (hist.length > 0 && nowTick - hist[0].tick > STEP_DETECT_WINDOW_TICKS) {
    hist.shift();
  }
  let jumped = false;
  for (const sample of hist) {
    if (Math.abs(floorCoord - sample.coord) >= STEP_FLOOR_JUMP_THRESHOLD) {
      jumped = true;
      break;
    }
  }
  const last = hist.length > 0 ? hist[hist.length - 1] : null;
  if (!last || last.tick !== nowTick) {
    hist.push({ tick: nowTick, coord: floorCoord });
  }
  return jumped;
}

function recordFreshPosition(
  lagState: HoverLagState,
  tick: number,
  pos: Vector3,
): void {
  const hist = lagState.posHistory;
  const last = hist.length > 0 ? hist[hist.length - 1] : null;
  if (last && last.tick === tick) return;
  hist.push({ tick, pos: { x: pos.x, y: pos.y, z: pos.z } });
  while (hist.length > 0 && tick - hist[0].tick > POS_VEL_MAX_HISTORY_TICKS) {
    hist.shift();
  }
}

function computePosNormalVelocity(
  hist: FreshPositionSample[],
  nowTick: number,
  gravityDir: Vector3,
): number | null {
  if (hist.length < 2) return null;
  const latest = hist[hist.length - 1];
  if (nowTick - latest.tick > POS_VEL_STALE_FALLBACK_TICKS) return null;

  let best: FreshPositionSample | null = null;
  let bestDist = Infinity;
  for (let i = hist.length - 2; i >= 0; i--) {
    const sample = hist[i];
    const dt = latest.tick - sample.tick;
    if (dt >= POS_VEL_MIN_DT && dt <= POS_VEL_MAX_DT) {
      const d = Math.abs(dt - POS_VEL_TARGET_DT);
      if (d < bestDist) {
        best = sample;
        bestDist = d;
      }
    }
  }
  if (!best) return null;
  const dt = latest.tick - best.tick;
  if (dt <= 0) return null;
  return (
    Vector3Utils.dot(Vector3Utils.subtract(latest.pos, best.pos), gravityDir) /
    dt
  );
}

function clearLagState(player: Player): void {
  hoverLevitation.clear(player);
  hoverLagStates.delete(player.id);
}

function updateLagMode(
  lagState: HoverLagState,
  staleRatio: number,
  normalSpeed: number,
): boolean {
  const override = antiGravityHoverSettings.lagMode;
  const prevActive = lagState.active;
  if (override === "off") {
    lagState.active = false;
    lagState.calmTicks = 0;
  } else if (
    override === "slow" ||
    override === "fastdown" ||
    override === "effect"
  ) {
    lagState.active = true;
    lagState.calmTicks = 0;
  } else {
    if (!lagState.active) {
      if (staleRatio >= LAG_ENTER_STALE_RATIO) {
        lagState.active = true;
        lagState.calmTicks = 0;
      }
    } else if (staleRatio <= LAG_EXIT_STALE_RATIO) {
      lagState.calmTicks += 1;
      if (lagState.calmTicks >= LAG_EXIT_CALM_TICKS) {
        lagState.active = false;
        lagState.calmTicks = 0;
      }
    } else {
      lagState.calmTicks = 0;
    }
  }
  if (!prevActive && lagState.active) {
    lagState.phase = normalSpeed < 0 ? "up" : "down";
  }
  lagState.blend = lagState.active
    ? Math.min(1, lagState.blend + LAG_BLEND_STEP)
    : Math.max(0, lagState.blend - LAG_BLEND_STEP);
  return lagState.active;
}

interface PendingAntiGravityMotionInput {
  tick: number;
  body: AntiGravityBody;
  strength: number;
  redirect: boolean;
  customMove: boolean;
}

const pendingSystemInputs = new Map<string, PendingAntiGravityMotionInput>();
const pendingHoverProbeSamples = new Map<
  string,
  {
    location: Vector3;
    velocity: Vector3;
    predicted: boolean;
    gravityDir: Vector3;
    hoverHeight: number;
    distance: number;
    normalSpeed: number;
    strength: number;
    onGround: boolean;
    additive: boolean;
    redirect: boolean;
    braking: boolean;
    staleRatio: number;
    hoverMode: string;
    bobPhase: "up" | "down" | null;
    stepOut: boolean;
  }
>();

function contributeAntiGravityMotion(
  player: Player,
  snapshot: MotionSnapshot,
  out: MotionOutput,
): void {
  const input = pendingSystemInputs.get(player.id);
  if (!input || input.tick !== system.currentTick) return;
  pendingSystemInputs.delete(player.id);

  const { body, strength, redirect, customMove } = input;
  const config = antiGravityHookshotConfig;
  const g = config.body.gravityMagnitude;
  const n = body.gravityDir;
  if (strength <= 0) return;

  const physics = getBodyPhysics(n, strength, config.body);
  const connected = isConnectedToOtherHook(player);
  const normalSpeed = Vector3Utils.dot(snapshot.velocity, n);
  const distance = measureFloorDistance(
    player,
    n,
    snapshot.velocity,
    Math.max(
      body.hoverHeight + config.hover.probeExtra,
      config.brake.height + Math.max(0, normalSpeed),
    ),
    snapshot.position,
    body,
  );
  body.floorDistance = distance;
  let moveAccel = customMove ? calculateCustomMovement(player, body) : ZERO;

  let braking = false;
  let hoverMode: string = "normal";
  let bobPhase: "up" | "down" | null = null;
  let stepOut = false;
  const lagState = getOrCreateLagState(player.id);
  const nowTick = system.currentTick;
  if (!snapshot.predicted) {
    recordFreshPosition(lagState, nowTick, snapshot.position);
  }
  const lagMode = antiGravityHoverSettings.lagMode;
  const alwaysEffect = lagMode === "effect";
  if (alwaysEffect) {
    hoverMode = "effect";
    hoverLevitation.apply(player);
  }
  if (connected) {
    if (!alwaysEffect) hoverLevitation.clear(player);
    const hoverAccel = calculateHoverAccel(
      distance,
      body.hoverHeight,
      normalSpeed,
      strength,
      g,
      config.hover,
    );
    out.gravity({ kind: "vector", value: physics.gravity }, "ambient");
    out.addAcceleration(
      Vector3Utils.add(moveAccel, Vector3Utils.scale(n, -hoverAccel)),
    );
  } else if (redirect) {
    if (!alwaysEffect) hoverLevitation.clear(player);
    out.gravity({ kind: "vector", value: physics.gravity }, "active");
    if (!snapshot.onGround || customMove) {
      out.drag({ kind: "constant", drag: physics.drag }, "active");
    }
    const speed = Vector3Utils.magnitude(snapshot.velocity);
    out.target({
      axes: "xyz",
      approach: () => Vector3Utils.scale(n, speed),
    });
  } else {
    const dragN =
      Math.abs(n.x) * physics.drag.x +
      Math.abs(n.y) * physics.drag.y +
      Math.abs(n.z) * physics.drag.z;
    const gravityN = Vector3Utils.dot(physics.gravity, n);
    const hovering =
      body.hoverHeight > 0 &&
      distance <= body.hoverHeight + config.hover.probeExtra;

    const bobBand = Math.min(
      BOB_HALF_BAND,
      Math.max(0.1, body.hoverHeight * 0.4),
    );
    const useEffectCandidate = lagMode === "effect" || lagMode === "auto";
    // 床面の座標（dot(pos, n) + distance）が数 tick で 0.3 以上急に変わったとき、
    // または 1m 以上大きく外れたときだけ段差復帰（stepRecovery）に入り、幅の中に戻るまで通常制御で復帰する
    if (hovering && Number.isFinite(distance)) {
      const floorCoord = Vector3Utils.dot(snapshot.position, n) + distance;
      const floorJumped = detectFloorJump(lagState, nowTick, floorCoord);
      const absErr = Math.abs(distance - body.hoverHeight);
      if (
        (floorJumped && absErr > bobBand) ||
        absErr > Math.max(1.0, bobBand * 3)
      ) {
        lagState.stepRecovery = true;
        if (!useEffectCandidate) lagState.blend = 0;
      } else if (lagState.stepRecovery && absErr <= bobBand) {
        lagState.stepRecovery = false;
      }
    } else {
      lagState.floorHistory = [];
      lagState.stepRecovery = false;
    }
    stepOut = lagState.stepRecovery;
    const lagActive = hovering
      ? updateLagMode(lagState, snapshot.staleRatio, normalSpeed)
      : false;
    const useEffect = alwaysEffect || (lagActive && useEffectCandidate);

    out.gravity({ kind: "vector", value: physics.gravity }, "active");
    if (!snapshot.onGround || customMove) {
      out.drag({ kind: "constant", drag: physics.drag }, "active");
    }

    // Shift を押していて通常高度以下の間、および最初のカウントダウン音後に Shift を離してから edgeHoldGraceTicks の間は段差から落ちないようにする
    if (
      hovering &&
      (body.sneakingEdgeHold || (body.edgeHoldTicks ?? 0) > 0)
    ) {
      const maxCheckDist = body.hoverHeight + config.hover.probeExtra;
      const currentCornerDist = measureCornerFloorDistance(
        player,
        snapshot.position,
        n,
        maxCheckDist,
      );
      if (Number.isFinite(currentCornerDist)) {
        const [axisA, axisB] = getTangentWorldAxes(n);
        const dragA =
          Math.abs(axisA.x) * physics.drag.x +
          Math.abs(axisA.y) * physics.drag.y +
          Math.abs(axisA.z) * physics.drag.z;
        const dragB =
          Math.abs(axisB.x) * physics.drag.x +
          Math.abs(axisB.y) * physics.drag.y +
          Math.abs(axisB.z) * physics.drag.z;
        const stepA =
          (Vector3Utils.dot(snapshot.velocity, axisA) +
            Vector3Utils.dot(moveAccel, axisA)) *
          dragA;
        const stepB =
          (Vector3Utils.dot(snapshot.velocity, axisB) +
            Vector3Utils.dot(moveAccel, axisB)) *
          dragB;
        const dropLimit = currentCornerDist + EDGE_DROP_THRESHOLD;

        let blockA = false;
        if (Math.abs(stepA) > EPSILON) {
          const posA = Vector3Utils.add(
            snapshot.position,
            Vector3Utils.scale(axisA, stepA),
          );
          if (
            measureCornerFloorDistance(player, posA, n, maxCheckDist) >
            dropLimit
          ) {
            blockA = true;
          }
        }

        let blockB = false;
        if (Math.abs(stepB) > EPSILON) {
          const basePosB = blockA
            ? snapshot.position
            : Vector3Utils.add(
                snapshot.position,
                Vector3Utils.scale(axisA, stepA),
              );
          const posB = Vector3Utils.add(
            basePosB,
            Vector3Utils.scale(axisB, stepB),
          );
          if (
            measureCornerFloorDistance(player, posB, n, maxCheckDist) >
            dropLimit
          ) {
            blockB = true;
          }
        }

        if (blockA) {
          moveAccel = Vector3Utils.subtract(
            moveAccel,
            Vector3Utils.scale(axisA, Vector3Utils.dot(moveAccel, axisA)),
          );
          out.addVelocity(
            Vector3Utils.scale(
              axisA,
              -Vector3Utils.dot(snapshot.velocity, axisA) * dragA,
            ),
          );
        }
        if (blockB) {
          moveAccel = Vector3Utils.subtract(
            moveAccel,
            Vector3Utils.scale(axisB, Vector3Utils.dot(moveAccel, axisB)),
          );
          out.addVelocity(
            Vector3Utils.scale(
              axisB,
              -Vector3Utils.dot(snapshot.velocity, axisB) * dragB,
            ),
          );
        }
      }
    }

    if (customMove) out.addAcceleration(moveAccel);

    const hoverTargetN = calculatePreciseNormalTarget({
      normalSpeed,
      distance,
      hoverHeight: body.hoverHeight,
      strength,
      gravityN,
      dragN,
      maxAccel: config.hover.maxAccel,
      probeExtra: config.hover.probeExtra,
    });
    const predictedNormal = hovering
      ? hoverTargetN
      : (normalSpeed + gravityN + Vector3Utils.dot(moveAccel, n)) * dragN;
    const brakedNormal = applyApproachBrake(
      predictedNormal,
      distance,
      strength,
      config.brake,
    );
    braking = brakedNormal < predictedNormal;
    if (braking && !body.wasBraking) {
      playSoundSafe(
        player,
        config.effects.brakeSoundId,
        config.effects.brakeSoundPitch,
      );
    }
    body.wasBraking = braking;

    if (useEffect) {
      hoverMode = "effect";
      if (!alwaysEffect) hoverLevitation.apply(player);
    } else {
      hoverLevitation.clear(player);
    }

    if (hovering || braking) {
      let targetN = braking ? brakedNormal : hoverTargetN;
      if (
        !useEffectCandidate &&
        hovering &&
        !braking &&
        !stepOut &&
        lagState.blend > 0
      ) {
        const fastDown = antiGravityHoverSettings.lagMode === "fastdown";
        hoverMode = lagState.active
          ? fastDown
            ? "fastdown"
            : "slow"
          : "normal";
        const err = distance - body.hoverHeight;
        let desiredBobN: number;
        if (Math.abs(err) <= bobBand) {
          if (err <= -bobBand) lagState.phase = "up";
          else if (err >= bobBand) lagState.phase = "down";
          if (fastDown && lagState.phase === "down") {
            // fastdown の下降：減速せず急速に下端まで落とす
            desiredBobN = FAST_DOWN_SPEED;
          } else {
            // 幅の中：sin で端に近づくほど減速し、上下の切り替えをなめらかにする（最小 0.25 倍）
            const u = Math.max(-1, Math.min(1, err / bobBand));
            const progress =
              lagState.phase === "up" ? (u + 1) * 0.5 : (1 - u) * 0.5;
            const speedScale = Math.max(0.25, Math.sin(Math.PI * progress));
            const maxBobSpeed =
              lagState.phase === "up" ? -BOB_UP_SPEED : BOB_DOWN_SPEED;
            desiredBobN = maxBobSpeed * speedScale;
          }
        } else {
          // 幅の外：戻る向きへ切り替え、1.0 倍＋ずれ比例（上限 0.10、fastdown 下降は FAST_DOWN_SPEED 以上）で速やかに幅の中へ戻す
          lagState.phase = err > bobBand ? "down" : "up";
          const baseSpeed =
            lagState.phase === "up"
              ? BOB_UP_SPEED
              : fastDown
                ? FAST_DOWN_SPEED
                : BOB_DOWN_SPEED;
          const mag = Math.min(
            Math.max(0.1, baseSpeed),
            baseSpeed + 0.06 * (Math.abs(err) - bobBand),
          );
          desiredBobN = lagState.phase === "up" ? -mag : mag;
        }
        bobPhase = lagState.phase;

        const posVelN = computePosNormalVelocity(
          lagState.posHistory,
          nowTick,
          n,
        );
        // 位置差分の速度は「どれだけ加速するか（deltaN）」の計算にだけ使い、
        // 目標速度は dragN * normalSpeed + deltaN にして solver の読み取り速度との差に乱れを入れない
        const accelRefSpeed = posVelN ?? normalSpeed;
        const deltaN =
          BOB_VELOCITY_GAIN * (desiredBobN - dragN * accelRefSpeed);
        const slowTargetN = dragN * normalSpeed + deltaN;
        targetN = hoverTargetN + lagState.blend * (slowTargetN - hoverTargetN);
      }
      out.target({
        axes: { dir: n },
        approach: () => Vector3Utils.scale(n, targetN),
      });
    }
  }

  if (antiGravityHoverProbe.active) {
    pendingHoverProbeSamples.set(player.id, {
      location: snapshot.position,
      velocity: snapshot.velocity,
      predicted: snapshot.predicted,
      gravityDir: n,
      hoverHeight: body.hoverHeight,
      distance,
      normalSpeed,
      strength,
      onGround: snapshot.onGround,
      additive: connected,
      redirect,
      braking,
      staleRatio: snapshot.staleRatio,
      hoverMode,
      bobPhase,
      stepOut,
    });
  }
}

/**
 * 空中にいる間、採掘速度上昇を短く付け直し、空中での採掘速度の低下（1/5）を打ち消します。
 * 接地したら付け直しをやめ、効果は自然に切れる（removeEffect は他の採掘速度上昇まで消すので使わない）。
 */
function refreshMiningHaste(player: Player): void {
  if (player.isOnGround) return;
  const { mining } = antiGravityHookshotConfig;
  try {
    player.addEffect("haste", mining.hasteDurationTicks, {
      amplifier: mining.hasteAmplifier,
      showParticles: false,
    });
  } catch {}
}

// ---------------------------------------------------------------------------
// 速度の上限（ワープ。§6.10）
// ---------------------------------------------------------------------------

/** ワープ先で、体を面から離す距離 (blocks) */
const WARP_FACE_GAP = 0.05;

/** ワープのしきい値 (blocks/tick)。エアロベスト（ファントム含む）装備時は引き上げる */
function getWarpSpeedThreshold(player: Player): number {
  const { warp } = antiGravityHookshotConfig;
  return AeroVestSystem.isEquipped(player) ? warp.aeroVestSpeed : warp.speed;
}

/** 重力の向きの速さ v_N の、ワープのしきい値に対する割合（負なら 0） */
function getWarpRatio(player: Player, body: AntiGravityBody): number {
  const vN = Vector3Utils.dot(player.getVelocity(), body.gravityDir);
  return Math.max(0, vN / getWarpSpeedThreshold(player));
}

/**
 * ワープを一時的に判定しないか: 速い反発の後 graceTicks の間（§6.10）。
 * 反発で保った速さで、刺し直したアンカーへすぐ戻されないようにする。
 */
function isWarpSuspended(data: AntiGravityFieldEffectData): boolean {
  return (data.warpHoldTicks ?? 0) > 0;
}

/**
 * 今の重力場の円柱の中にいるか。ワープと予告は円柱の中だけ（§6.10）。
 * 撃ってから新しい円柱に入るまで（展開待ち・円柱が広がって届くまで）は外。
 */
function isInsideCurrentField(
  player: Player,
  data: AntiGravityFieldEffectData,
): boolean {
  return !!data.field && isPlayerInsideField(player, data.field);
}

/**
 * ワープ先を、体がちょうど1列のマス（縦2マス）に収まる位置にそろえます（§6.10）。
 * 重力の軸以外の2軸だけをそろえる: 水平の軸はブロックの中心（整数 + 0.5）、横向きの重力での高さ（足元）は整数。
 * 重力の軸は、アンカーの面（ブロックの境目）からの WARP_FACE_GAP と 1 ブロック単位のずらしで、もともとそろっている。
 */
function snapToWarpGrid(feet: Vector3, gravityDir: Vector3): Vector3 {
  const center = (v: number) => Math.floor(v) + 0.5;
  if (Math.abs(gravityDir.y) > 0.5) {
    return { x: center(feet.x), y: feet.y, z: center(feet.z) };
  }
  if (Math.abs(gravityDir.x) > 0.5) {
    return { x: feet.x, y: Math.round(feet.y), z: center(feet.z) };
  }
  return { x: center(feet.x), y: Math.round(feet.y), z: feet.z };
}

/**
 * ワープ先（足元）を返します: 軸からのずれを保ったまま、重力の向きに沿って平行移動し、
 * 体の重力の向きを向いた面が、アンカーの面（中心から -N へ 0.5）の WARP_FACE_GAP 手前に来る位置を、
 * 体が1列のマスに収まるようにそろえたもの（snapToWarpGrid）。
 * 埋まるかどうかは確かめない（findWarpDestination で確かめる）。
 */
export function getWarpDestination(
  feet: Vector3,
  anchorCenter: Vector3,
  gravityDir: Vector3,
): Vector3 {
  const face = Vector3Utils.subtract(
    anchorCenter,
    Vector3Utils.scale(gravityDir, 0.5),
  );
  const extreme = getFloorFaceCenter(feet, gravityDir);
  const shift =
    Vector3Utils.dot(face, gravityDir) -
    WARP_FACE_GAP -
    Vector3Utils.dot(extreme, gravityDir);
  return snapToWarpGrid(
    Vector3Utils.add(feet, Vector3Utils.scale(gravityDir, shift)),
    gravityDir,
  );
}

/** 体が入っても埋まらないブロックか（空気・水。溶岩などほかの液体は除く） */
function isWarpSpaceBlock(dimension: Dimension, location: Vector3): boolean {
  try {
    const block = dimension.getBlock(location);
    if (!block) return false;
    return (
      block.isAir ||
      block.typeId === "minecraft:water" ||
      block.typeId === "minecraft:flowing_water"
    );
  } catch {
    return false;
  }
}

/**
 * 足元 feet に立ったとき、体が入る2マスが空いているか。
 * ワープ先は体がちょうど1列のマス（縦2マス）に収まる位置にそろえている（snapToWarpGrid）ので、
 * 足のマスとその上のマスだけを見ればよく、空いていれば埋まらずに出られる。
 */
function isStandingSpaceFree(dimension: Dimension, feet: Vector3): boolean {
  const x = Math.floor(feet.x);
  const y = Math.floor(feet.y + 0.01);
  const z = Math.floor(feet.z);
  return (
    isWarpSpaceBlock(dimension, { x, y, z }) &&
    isWarpSpaceBlock(dimension, { x, y: y + 1, z })
  );
}

/**
 * ワープ先の候補を、探す順に返します（§6.10）:
 * 軸からのずれを保ったアンカーの面 → 後ろ（重力の逆向き）へ 1〜searchBlocks → 前（重力の向き）へ 1〜searchBlocks。
 * 1 ブロック単位でずらすので、面からのすき間（WARP_FACE_GAP）はブロックの境目にそろったまま。
 */
export function getWarpCandidates(
  feet: Vector3,
  anchorCenter: Vector3,
  gravityDir: Vector3,
  searchBlocks: number,
): Vector3[] {
  const base = getWarpDestination(feet, anchorCenter, gravityDir);
  const candidates = [base];
  for (let k = 1; k <= searchBlocks; k++) {
    candidates.push(
      Vector3Utils.subtract(base, Vector3Utils.scale(gravityDir, k)),
    );
  }
  for (let k = 1; k <= searchBlocks; k++) {
    candidates.push(Vector3Utils.add(base, Vector3Utils.scale(gravityDir, k)));
  }
  return candidates;
}

/**
 * 候補がすべて埋まっていたときのワープ先（足元）: アンカーの手前（§6.10）。
 * 軸からのずれを 0 にし、体の床側の面をアンカーの面に合わせる（横向きなら足元をアンカーのブロックの下の面の高さに）。
 * 撃ったときの線が通った「面に接した手前の 1 マス」に、体の床側が入る。
 */
export function getWarpFallback(
  anchorCenter: Vector3,
  gravityDir: Vector3,
): Vector3 {
  const feetOnAxis = {
    x: anchorCenter.x,
    y: Math.abs(gravityDir.y) > 0.5 ? anchorCenter.y : anchorCenter.y - 0.5,
    z: anchorCenter.z,
  };
  return getWarpDestination(feetOnAxis, anchorCenter, gravityDir);
}

/**
 * ワープ先を決めます: 候補（getWarpCandidates）のうち最初に空いている位置。
 * どれも埋まっていれば、アンカーの手前へ強制的に移す（getWarpFallback）。
 */
function findWarpDestination(player: Player, body: AntiGravityBody): Vector3 {
  const candidates = getWarpCandidates(
    player.location,
    body.anchorCenter,
    body.gravityDir,
    antiGravityHookshotConfig.warp.searchBlocks,
  );
  for (const feet of candidates) {
    if (isStandingSpaceFree(player.dimension, feet)) return feet;
  }
  return getWarpFallback(body.anchorCenter, body.gravityDir);
}

/** ワープの音とパーティクルを出します */
function playWarpEffect(player: Player, feet: Vector3): void {
  const { warp } = antiGravityHookshotConfig;
  const center = Vector3Utils.add(feet, { x: 0, y: 1, z: 0 });
  try {
    player.dimension.playSound(warp.soundId, center);
  } catch {}
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    spawnParticleSafe(
      player,
      warp.particleId,
      Vector3Utils.add(center, {
        x: Math.cos(angle) * 0.5,
        y: (i % 3) * 0.4 - 0.4,
        z: Math.sin(angle) * 0.5,
      }),
    );
  }
}

/**
 * ワープします: 軸に沿ってアンカーの面へテレポートし（埋まっていれば前後に空きを探し、なければアンカーの手前）、
 * 速度を 0 にして落下距離を消し、
 * 重力場を解除する。体の重力は残し、経過時間を 0 に戻す（展開待ちはそのまま）。
 */
function warpToAnchor(
  player: Player,
  data: AntiGravityFieldEffectData,
  body: AntiGravityBody,
): void {
  const origin = player.location;
  const destination = findWarpDestination(player, body);
  playWarpEffect(player, origin);
  try {
    player.teleport(destination, { dimension: player.dimension });
    motionSystem.teleported(player, MOTION_OWNERS.antiGravity);
    clearLagState(player);
    playWarpEffect(player, destination);
  } catch {}
  try {
    player.clearVelocity();
  } catch {}
  resetFallDistance(player);
  data.field = undefined;
  body.elapsedTicks = 0;
  body.wasBraking = false;
}

/**
 * ワープの判定と予告。円柱の中で、他のフックショットに接続しておらず、速い反発の直後でもなければ、
 * しきい値を超えたらワープして true（この tick は力を与えない）。
 * 予告の音は速さの目安として、ワープしない場面（円柱の外・接続中・反発の直後）でも速さだけで鳴らす。
 */
function stepWarp(
  player: Player,
  data: AntiGravityFieldEffectData,
  body: AntiGravityBody,
): boolean {
  const { warp } = antiGravityHookshotConfig;
  const ratio = getWarpRatio(player, body);
  if (
    ratio >= 1 &&
    !isWarpSuspended(data) &&
    !isConnectedToOtherHook(player) &&
    isInsideCurrentField(player, data)
  ) {
    warpToAnchor(player, data, body);
    return true;
  }
  if (
    ratio >= warp.warnRatio &&
    system.currentTick % warp.warnSoundIntervalTicks === 0
  ) {
    const progress = Math.min(
      1,
      (ratio - warp.warnRatio) / (1 - warp.warnRatio),
    );
    playSoundSafe(
      player,
      warp.warnSoundId,
      warp.warnPitchFrom + (warp.warnPitchTo - warp.warnPitchFrom) * progress,
    );
  }
  return false;
}

/**
 * 余韻エフェクトの onTick: 展開待ち → 重力場（体の重力を満タンにする）→ ワープの判定 → 体の重力の力 → 時間を進める。
 * 何も残っていなければ false を返して終わる。
 */
export function tickAntiGravityField(
  player: Player,
  data: AntiGravityFieldEffectData,
): boolean {
  const config = antiGravityHookshotConfig;
  stepPending(player, data);
  const redirect = stepField(player, data);

  const body = data.body;
  if (body) {
    const warped = stepWarp(player, data, body);
    if (stepHoverInput(player, body)) {
      // Shift の長押しで、重力場・展開待ち・体の重力をすべて解除する（§8.2）。
      // false を返すと余韻エフェクトが終わり、onEnd で落下距離を消し、移動の許可を戻す
      playSoundSafe(player, config.effects.cancelSoundId);
      return false;
    }
    const customMove = shouldUseCustomMovement(player);
    setVanillaMovementLocked(player, customMove);
    if (!warped) {
      if (antiGravityHoverSettings.method === "system") {
        resetHoverPrediction(player);
        pendingSystemInputs.set(player.id, {
          tick: system.currentTick,
          body,
          strength: getBodyStrength(body.elapsedTicks, config.body),
          redirect,
          customMove,
        });
      } else {
        pendingSystemInputs.delete(player.id);
        clearLagState(player);
        applyBodyForces(player, body, redirect, customMove);
      }
    } else {
      pendingSystemInputs.delete(player.id);
      clearLagState(player);
    }
    refreshMiningHaste(player);
    body.elapsedTicks += 1;
    if (getBodyStrength(body.elapsedTicks, config.body) <= 0) {
      data.body = undefined;
      pendingSystemInputs.delete(player.id);
      clearLagState(player);
      // 体の重力があった間にためた落下距離を、消えた後の着地に持ち越さない
      resetFallDistance(player);
      releaseVanillaMovementLock(player);
    }
  } else {
    pendingSystemInputs.delete(player.id);
    clearLagState(player);
  }
  if (data.field) data.field.elapsedTicks += 1;
  if (data.warpHoldTicks) data.warpHoldTicks -= 1;

  return !!(data.pending || data.field || data.body);
}

/**
 * 体の重力の今の強さ（0〜1）を返します。体の重力がなければ null（HUD 表示用）。
 */
export function getAntiGravityStrength(player: Player): number | null {
  const body = getEffectData(player)?.body;
  if (!body) return null;
  return getBodyStrength(body.elapsedTicks, antiGravityHookshotConfig.body);
}

/**
 * 重力の向きの速さの、ワープのしきい値に対する割合（0〜）と、予告の割合を超えているかを返します。
 * 体の重力がなければ null（HUD 表示用。§10.5）。
 */
export function getAntiGravityWarpStatus(
  player: Player,
): { ratio: number; warning: boolean } | null {
  const body = getEffectData(player)?.body;
  if (!body) return null;
  const ratio = getWarpRatio(player, body);
  return {
    ratio,
    warning: ratio >= antiGravityHookshotConfig.warp.warnRatio,
  };
}

// ---------------------------------------------------------------------------
// 落下ダメージ
// ---------------------------------------------------------------------------

/**
 * 体の重力がある間の落下ダメージを取り消します（world.beforeEvents.entityHurt）。
 * このイベントが使えない版では何もしない。
 */
function subscribeFallDamageCancel(): void {
  const signal = (
    world.beforeEvents as {
      entityHurt?: typeof world.beforeEvents.entityHurt;
    }
  ).entityHurt;
  if (!signal) return;
  try {
    signal.subscribe(
      (event: EntityHurtBeforeEvent) => {
        const entity = event.hurtEntity;
        if (entity.typeId !== "minecraft:player") return;
        if (event.damageSource.cause !== EntityDamageCause.fall) return;
        if (getEffectData(entity as Player)?.body) event.cancel = true;
      },
      { allowedDamageCauses: [EntityDamageCause.fall] },
    );
  } catch {}
}

// ---------------------------------------------------------------------------
// 描画
// ---------------------------------------------------------------------------

/**
 * 軸の上での、プレイヤー（胸位置）の位置を返します（アンカーの中心からの、軸の向き A = -N への距離）。
 * 円柱は軸の向きに無限に続くので、直線と流れる円はこの位置の前後に描く。
 */
function getPlayerAlongAxis(
  player: Player,
  placement: AntiGravityFieldPlacement,
): number {
  return -Vector3Utils.dot(
    Vector3Utils.subtract(getChestLocation(player), placement.center),
    placement.gravityDir,
  );
}

/**
 * 軸の上の位置 along の点を返します（アンカーの中心から A = -N の向きへ along）。
 */
function getAxisPoint(
  placement: AntiGravityFieldPlacement,
  along: number,
): Vector3 {
  return Vector3Utils.subtract(
    placement.center,
    Vector3Utils.scale(placement.gravityDir, along),
  );
}

/**
 * 軸の直線を、プレイヤーの位置の前後 lineLength / 2 ずつに描きます。
 * 粒子は軸の上の決まった位置（lineSpacing の倍数）に置くので、プレイヤーが動いてもちらつかない。
 */
function renderAxisLine(
  player: Player,
  placement: AntiGravityFieldPlacement,
): void {
  const { effects } = antiGravityHookshotConfig;
  const spacing = effects.lineSpacing;
  const center = getPlayerAlongAxis(player, placement);
  const half = effects.lineLength / 2;
  const from = Math.ceil((center - half) / spacing) * spacing;
  for (let along = from; along <= center + half; along += spacing) {
    spawnParticleSafe(
      player,
      effects.lineParticleId,
      getAxisPoint(placement, along),
    );
  }
}

/**
 * 円の粒子の大きさ: 半径が cylinderRadiusMin で ringParticleSizeMin、cylinderRadiusMax で
 * ringParticleSizeMax になるよう、半径に比例して大きくする（範囲の外は端の値）。
 */
function getRingParticleSize(radius: number): number {
  const { field, effects } = antiGravityHookshotConfig;
  const span = field.cylinderRadiusMax - field.cylinderRadiusMin;
  const t =
    span > 0
      ? Math.min(1, Math.max(0, (radius - field.cylinderRadiusMin) / span))
      : 1;
  return (
    effects.ringParticleSizeMin +
    (effects.ringParticleSizeMax - effects.ringParticleSizeMin) * t
  );
}

/**
 * 軸に垂直な面に、center を中心とする円を描きます。
 * 粒子の大きさは半径で決める（Molang: variable.ring_size）。
 */
function drawRing(
  player: Player,
  particleId: string,
  center: Vector3,
  basis: [Vector3, Vector3],
  radius: number,
): void {
  const pointCount = antiGravityHookshotConfig.effects.ringPointCount;
  const [u, v] = basis;
  const vars = new MolangVariableMap();
  vars.setFloat("variable.ring_size", getRingParticleSize(radius));
  for (let i = 0; i < pointCount; i++) {
    const angle = (i / pointCount) * Math.PI * 2;
    spawnParticleSafe(
      player,
      particleId,
      Vector3Utils.add(
        center,
        Vector3Utils.add(
          Vector3Utils.scale(u, Math.cos(angle) * radius),
          Vector3Utils.scale(v, Math.sin(angle) * radius),
        ),
      ),
      vars,
    );
  }
}

/**
 * 円柱の範囲を示す今の半径の円を描きます。
 * - アンカーの円（撃った面の少し外）は動かない
 * - 流れる円は、プレイヤーの位置の前後 ringLength / 2 ずつの範囲に、ringSpacing の間隔で並び、
 *   重力の向きへ流れる。範囲の端から出た円は、反対の端から入る（等間隔なので途切れない）。
 *   円の位置は軸の上で決まっているので、プレイヤーが動いても円は一緒に動かない
 */
function renderRings(
  player: Player,
  placement: AntiGravityFieldPlacement,
  radius: number,
  elapsedTicks: number,
): void {
  if (radius <= 0) return;
  const { effects } = antiGravityHookshotConfig;
  const axis = Vector3Utils.scale(placement.gravityDir, -1);
  const basis = getPerpendicularBasis(axis);
  const drawAt = (along: number) =>
    drawRing(
      player,
      effects.ringParticleId,
      along === 0
        ? Vector3Utils.add(
            placement.center,
            Vector3Utils.scale(axis, ANCHOR_RING_OFFSET),
          )
        : getAxisPoint(placement, along),
      basis,
      radius,
    );

  drawAt(0);
  const spacing = effects.ringSpacing;
  const center = getPlayerAlongAxis(player, placement);
  const half = effects.ringLength / 2;
  // 重力の向き（along が減る向き）へ流れる: 円の位置は along ≡ phase (mod spacing)
  const flow = elapsedTicks * effects.ringFlowSpeed;
  const phase = ((-flow % spacing) + spacing) % spacing;
  const from = Math.ceil((center - half - phase) / spacing) * spacing + phase;
  for (let along = from; along < center + half; along += spacing) {
    // アンカーの円と重なる位置（アンカーのブロックの中）は描かない
    if (Math.abs(along) < ANCHOR_RING_OFFSET) continue;
    drawAt(along);
  }
}

/**
 * アンカーに残す同心円: 最大の半径を anchorRingCount 等分した半径（今の円を除く）のうち、
 * 今の半径が超えたものに円を描く。広がるごとに円が増え、最後は今の円と合わせて anchorRingCount 重になる。
 */
function renderAnchorRings(
  player: Player,
  placement: AntiGravityFieldPlacement,
  radius: number,
): void {
  const { effects, field } = antiGravityHookshotConfig;
  const count = effects.anchorRingCount;
  const axis = Vector3Utils.scale(placement.gravityDir, -1);
  const basis = getPerpendicularBasis(axis);
  const center = Vector3Utils.add(
    placement.center,
    Vector3Utils.scale(axis, ANCHOR_RING_OFFSET),
  );
  for (let k = 1; k < count; k++) {
    const ringRadius = (field.cylinderRadiusMax * k) / count;
    if (ringRadius > radius) break;
    drawRing(player, effects.anchorRingParticleId, center, basis, ringRadius);
  }
}

/** 重力の向き N に垂直な面に、center を中心とする小さな点の円を描きます */
function drawIndicatorRing(
  player: Player,
  center: Vector3,
  gravityDir: Vector3,
): void {
  const { effects } = antiGravityHookshotConfig;
  const [u, v] = getPerpendicularBasis(gravityDir);
  for (let i = 0; i < effects.indicatorDotCount; i++) {
    const angle = (i / effects.indicatorDotCount) * Math.PI * 2;
    spawnParticleSafe(
      player,
      effects.indicatorParticleId,
      Vector3Utils.add(
        center,
        Vector3Utils.add(
          Vector3Utils.scale(u, Math.cos(angle) * effects.indicatorRadius),
          Vector3Utils.scale(v, Math.sin(angle) * effects.indicatorRadius),
        ),
      ),
    );
  }
}

/**
 * 体の円と床の面の円を描きます（§10.3）。
 * - 体の円: 重力の向きに垂直な面に、足元と腰の間を中心に描く。横向きの重力では、体に隠れないよう床の側へずらす
 * - 床の面の円: 床の面までの距離が測れていれば、その面の上（少し浮かせる）に描く
 */
function renderGravityIndicator(player: Player, body: AntiGravityBody): void {
  const { effects } = antiGravityHookshotConfig;
  const n = body.gravityDir;
  const sideways = Math.abs(n.y) < 0.5;
  const bodyCenter = Vector3Utils.add(
    Vector3Utils.add(player.location, {
      x: 0,
      y: effects.indicatorHeight,
      z: 0,
    }),
    sideways ? Vector3Utils.scale(n, effects.indicatorSideOffset) : ZERO,
  );
  drawIndicatorRing(player, bodyCenter, n);

  const distance = body.floorDistance;
  if (distance === undefined || !Number.isFinite(distance)) return;
  const faceCenter = getFloorFaceCenter(player.location, n);
  drawIndicatorRing(
    player,
    Vector3Utils.add(
      faceCenter,
      Vector3Utils.scale(n, Math.max(0, distance - effects.floorIndicatorLift)),
    ),
    n,
  );
}

/**
 * 余韻エフェクトの render: アンカーブロックの輪郭・軸の直線・円・体の円・床の面の円。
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
      const radius = getCylinderRadius(field.elapsedTicks, config.field);
      if (ticks % effects.ringIntervalTicks === 0) {
        renderRings(player, field, radius, field.elapsedTicks);
      }
      if (ticks % effects.anchorRingIntervalTicks === 0) {
        renderAnchorRings(player, field, radius);
      }
    }
  }

  if (data.body && ticks % effects.indicatorIntervalTicks === 0) {
    renderGravityIndicator(player, data.body);
  }
}

// ---------------------------------------------------------------------------
// 登録
// ---------------------------------------------------------------------------

/** 重力場の余韻エフェクトと、落下ダメージの取り消しを登録します */
export function registerAntiGravityFieldEffect(): void {
  HookshotSystem.registerAfterEffect<AntiGravityFieldEffectData>({
    id: ANTI_GRAVITY_FIELD_EFFECT_ID,
    hookshotId: ANTI_GRAVITY_HOOKSHOT_ID,
    onTick: (player, data) => tickAntiGravityField(player, data),
    render: (player, data) => renderAntiGravityField(player, data),
    // Shift の長押しでの解除・ディメンション移動などで体の重力ごと消えたときも、落下距離を持ち越さない
    // バニラの移動の許可を切っていれば戻す
    onEnd: (player, data) => {
      pendingSystemInputs.delete(player.id);
      pendingHoverProbeSamples.delete(player.id);
      clearLagState(player);
      if (data.body) resetFallDistance(player);
      releaseVanillaMovementLock(player);
    },
    endOn: { dimension: true },
    suppressesInertia: (_player, data) => !!data.body,
  });
  motionSystem.register(MOTION_OWNERS.antiGravity, {
    order: 10,
    contribute: contributeAntiGravityMotion,
  });
  motionSystem.probe.subscribe((sample) => {
    const pending = pendingHoverProbeSamples.get(sample.player.id);
    if (!pending) return;
    pendingHoverProbeSamples.delete(sample.player.id);
    if (!antiGravityHoverProbe.active) return;
    antiGravityHoverProbe.emit({
      player: sample.player,
      ...pending,
      method: "system",
      impulse: sample.result.impulse,
    });
  });
  subscribeFallDamageCancel();
}
