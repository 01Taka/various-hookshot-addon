import { Vector3Utils } from "@minecraft/math";
import { Dimension, Player, system, Vector3 } from "@minecraft/server";
import {
  getDirectionVector,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "addon-utils";
import {
  BlockOutlineRenderer,
  CYCLONE_BLOCK_OUTLINE_STYLE,
} from "../../../render";
import { EPSILON } from "../../constants";
import { AnchorPosition, HookshotContext } from "../../types";
import { cycloneHookshotConfig } from "./config";
import {
  calculateCycloneCannonImpulse,
  calculateCycloneHeightFactor,
  calculateCycloneLimitRatio,
  calculateCycloneSwirlImpulse,
  calculateRadiusScale,
  calculateSwirlKinematics,
  CycloneColumn,
  CycloneFrame,
  evaluateCycloneColumn,
  evaluateCycloneFrame,
  getFallbackPerpDir,
  resolveCycloneSpinSign,
} from "./math";
import { CYCLONE_HOOKSHOT_ID, CycloneHookshotState } from "./type";

/** 接続直後、目への到達（大砲確定）を受け付けない猶予tick */
const CANNON_ARM_TICKS = 5;
/** 接続直後、遠心力による飛び出しを判定しない猶予tick */
const FLING_ARM_TICKS = 2;

function isCycloneBlockBroken(
  dimension: Dimension,
  blockPos: Vector3,
): boolean {
  try {
    const block = dimension.getBlock(blockPos);
    if (!block) return false;
    return block.isAir || block.isLiquid;
  } catch {
    return false;
  }
}

function evaluateStateFrame(
  player: Player,
  state: CycloneHookshotState,
): CycloneFrame {
  return evaluateCycloneFrame(
    player.location,
    state.anchor,
    state.axisNormal,
    state.spinSign,
    state.lastPerpDir,
  );
}

/**
 * 現在のフェーズに応じた風柱（大砲中は確定時の半径スケールで固定）を評価します。
 */
function evaluateStateColumn(
  state: CycloneHookshotState,
  frame: CycloneFrame,
): { column: CycloneColumn; radiusScale: number } {
  const { physics } = cycloneHookshotConfig;
  const radiusScale =
    state.phase === "cannon"
      ? state.cannonRadiusScale
      : calculateRadiusScale(state.targetRadius, physics);
  return {
    column: evaluateCycloneColumn(frame.axialDist, radiusScale, physics),
    radiusScale,
  };
}

export function customCycloneShot(
  player: Player,
  ctx: HookshotContext,
): boolean {
  const { maxDistance, physics, sounds, shotSoundId } = cycloneHookshotConfig;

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
  const axisNormal = getDirectionVector(hit.face);
  const anchor: AnchorPosition = {
    dimensionId: player.dimension.id,
    x: bx + 0.5,
    y: by + 0.5,
    z: bz + 0.5,
  };

  const fallbackPerp = getFallbackPerpDir(axisNormal);
  const viewSpin = resolveCycloneSpinSign(
    axisNormal,
    fallbackPerp,
    { x: 0, y: 0, z: 0 },
    player.getViewDirection(),
    physics.tangentSpinDeadzone,
  );
  const probe = evaluateCycloneFrame(
    player.location,
    anchor,
    axisNormal,
    viewSpin,
    fallbackPerp,
  );

  // 渦の外（中心軸から遠すぎる・面の裏側）からは接続できない
  if (
    probe.perpDist > physics.entryMaxRadius ||
    probe.axialDist < physics.entryMinAxialDist
  ) {
    ctx.playSound(player, sounds.missSoundId, 0.85);
    return false;
  }

  const velocity = player.getVelocity();
  const spinSign = resolveCycloneSpinSign(
    axisNormal,
    probe.radialDir,
    velocity,
    player.getViewDirection(),
    physics.tangentSpinDeadzone,
  );
  const frame = evaluateCycloneFrame(
    player.location,
    anchor,
    axisNormal,
    spinSign,
    probe.radialDir,
  );

  // 突入時の接線速度は、初期エネルギー（角運動量）と保持力ボーナスになる
  const entryTangent = Math.max(0, Vector3Utils.dot(velocity, frame.tangentDir));
  const entryRadius = Math.max(physics.minCalcRadius, frame.perpDist);
  const angularMomentum = Math.min(
    physics.maxAngularMomentum,
    Math.max(physics.windAngularMomentum, entryTangent * entryRadius),
  );
  const grip = Math.min(
    physics.maxGrip,
    physics.baseGrip + entryTangent * physics.entryGripGain,
  );

  const state: CycloneHookshotState = {
    hookshotId: CYCLONE_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor,
    blockPos,
    normal: axisNormal,
    axisNormal,
    spinSign,
    lastPerpDir: frame.radialDir,
    currentLength: Vector3Utils.distance(player.location, anchor),
    phase: "swirl",
    angularMomentum,
    // 基本半径より外から突入した場合はその半径の渦になる（内側からなら基本半径へ押し出される）
    targetRadius: Math.max(physics.baseRadius, frame.perpDist),
    grip,
    cannonRadiusScale: 1,
    cannonEntrySpeed: 0,
    cannonTicks: 0,
    ticksActive: 0,
    stallTicks: 0,
  };

  ctx.setActiveState(player, state);
  ctx.playSound(player, shotSoundId, 1.05);
  ctx.playSound(player, sounds.hitSoundId, 1.1);
  return true;
}

/**
 * 風柱の上限超過・頂上での失速を判定し、離脱した場合は true を返します。
 */
function checkColumnExit(
  player: Player,
  state: CycloneHookshotState,
  column: CycloneColumn,
  vAxial: number,
  ctx: HookshotContext,
): boolean {
  const { physics, sounds } = cycloneHookshotConfig;

  if (column.isAbove) {
    ctx.unhook(player, {
      overrideSoundId:
        state.phase === "cannon"
          ? sounds.cannonExitSoundId
          : sounds.columnExitSoundId,
    });
    return true;
  }

  // 減衰帯で押し上げきれず失速し続けたら、風柱の頂上から放り出す（ホバリング禁止）
  if (column.isInFade && vAxial <= physics.columnStallSpeed) {
    state.stallTicks += 1;
    if (state.stallTicks >= physics.columnStallDetachTicks) {
      ctx.unhook(player, { overrideSoundId: sounds.columnExitSoundId });
      return true;
    }
  } else {
    state.stallTicks = 0;
  }
  return false;
}

export function onCycloneTick(
  player: Player,
  state: CycloneHookshotState,
  _info: unknown,
  ctx: HookshotContext,
): boolean | void {
  const { physics, sounds } = cycloneHookshotConfig;

  if (isCycloneBlockBroken(player.dimension, state.blockPos)) {
    ctx.unhook(player, { overrideSoundId: sounds.blockBrokenSoundId });
    return false;
  }

  state.ticksActive += 1;

  const frame = evaluateStateFrame(player, state);
  state.lastPerpDir = frame.radialDir;
  const velocity = player.getVelocity();
  const vAxial = Vector3Utils.dot(velocity, state.axisNormal);

  // ---- 段階B: 大砲（発射確定後は入力に関係なく法線方向へ加速するだけ） ----
  if (state.phase === "cannon") {
    state.cannonTicks += 1;
    const { column } = evaluateStateColumn(state, frame);
    if (checkColumnExit(player, state, column, vAxial, ctx)) return false;
    ctx.setActiveState(player, state);
    return;
  }

  // ---- 段階A: 旋回 ----
  let jumpPressed = false;
  let sneakPressed = false;
  try {
    jumpPressed = isInputButtonPressed(player, "Jump") || player.isJumping;
    sneakPressed = isSneakButtonPressed(player);
  } catch {}

  // エネルギー: 風の供給量を超えた分は時間で減衰し、Jump で加算する
  state.angularMomentum =
    physics.windAngularMomentum +
    Math.max(0, state.angularMomentum - physics.windAngularMomentum) *
      physics.angularDecay;
  if (jumpPressed) {
    state.angularMomentum = Math.min(
      physics.maxAngularMomentum,
      state.angularMomentum + physics.jumpAngularRate,
    );
  }

  // 半径: Shift で絞り、離すと時間経過で基本半径へ戻る
  if (sneakPressed) {
    state.targetRadius = Math.max(
      physics.minRadius,
      state.targetRadius - physics.shrinkRate,
    );
  } else if (state.targetRadius < physics.baseRadius) {
    state.targetRadius = Math.min(
      physics.baseRadius,
      state.targetRadius + physics.relaxRate,
    );
  }

  const { column, radiusScale } = evaluateStateColumn(state, frame);
  if (checkColumnExit(player, state, column, vAxial, ctx)) return false;

  // 保持力を超えずに目まで絞り切ったら、大砲が確定する
  if (
    state.ticksActive >= CANNON_ARM_TICKS &&
    state.targetRadius <= physics.eyeRadius &&
    frame.perpDist <= physics.eyeRadius
  ) {
    state.phase = "cannon";
    state.cannonEntrySpeed = Vector3Utils.magnitude(velocity);
    state.cannonRadiusScale = radiusScale;
    state.cannonTicks = 0;
    state.stallTicks = 0;
    ctx.playSound(player, sounds.cannonFireSoundId, 1.2);
    ctx.setActiveState(player, state);
    return;
  }

  // 遠心力が保持力を超えたら、接線方向へ外に飛び出す
  const { centrifugalAccel } = calculateSwirlKinematics(
    state.angularMomentum,
    frame.perpDist,
    physics,
  );
  // （目の半径の内側では判定しない: 目は安全地帯で、外側の危険帯だけが飛び出しの対象）
  if (
    state.ticksActive > FLING_ARM_TICKS &&
    frame.perpDist > physics.eyeRadius &&
    column.heightFactor > EPSILON &&
    centrifugalAccel > state.grip
  ) {
    ctx.unhook(player, { overrideSoundId: sounds.flingSoundId });
    return false;
  }

  // 風切り音: 限界（遠心力 / 保持力。絞っている先の半径も含む）に近いほど高く・速く、
  //           風が弱いほど小さく
  const limitRatio = Math.min(
    1,
    calculateCycloneLimitRatio(
      state.angularMomentum,
      frame.perpDist,
      state.targetRadius,
      sneakPressed,
      state.grip,
      physics,
    ),
  );
  const interval = Math.round(
    sounds.whirlSlowIntervalTicks +
      (sounds.whirlFastIntervalTicks - sounds.whirlSlowIntervalTicks) *
        limitRatio,
  );
  if (
    state.lastWhirlSoundTick === undefined ||
    system.currentTick - state.lastWhirlSoundTick >= interval
  ) {
    state.lastWhirlSoundTick = system.currentTick;
    const pitch =
      sounds.whirlMinPitch +
      (sounds.whirlMaxPitch - sounds.whirlMinPitch) * limitRatio;
    const volume =
      sounds.whirlMinVolume +
      (sounds.whirlMaxVolume - sounds.whirlMinVolume) * column.heightFactor;
    try {
      player.playSound(sounds.whirlSoundId, { pitch, volume });
    } catch {}
  }

  ctx.setActiveState(player, state);
}

export function calculateCycloneImpulse(
  player: Player,
  state: CycloneHookshotState,
): Vector3 {
  const { physics } = cycloneHookshotConfig;
  const frame = evaluateStateFrame(player, state);
  const { column, radiusScale } = evaluateStateColumn(state, frame);

  if (state.phase === "cannon") {
    return calculateCycloneCannonImpulse(
      player.getVelocity(),
      state.axisNormal,
      state.cannonTicks === 0,
      state.cannonEntrySpeed,
      radiusScale,
      column.heightFactor,
      physics,
    );
  }

  return calculateCycloneSwirlImpulse(
    player.getVelocity(),
    state.axisNormal,
    frame,
    state.angularMomentum,
    state.targetRadius,
    radiusScale,
    column.heightFactor,
    physics,
  );
}

function axisPoint(
  state: CycloneHookshotState,
  u: Vector3,
  v: Vector3,
  h: number,
  r: number,
  phi: number,
): Vector3 {
  const n = state.axisNormal;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  return {
    x: state.anchor.x + n.x * h + (u.x * cosP + v.x * sinP) * r,
    y: state.anchor.y + n.y * h + (u.y * cosP + v.y * sinP) * r,
    z: state.anchor.z + n.z * h + (u.z * cosP + v.z * sinP) * r,
  };
}

export function renderCycloneVortex(
  player: Player,
  state: CycloneHookshotState,
): void {
  const { cycloneRender } = cycloneHookshotConfig;
  const dim = player.dimension;

  BlockOutlineRenderer.drawBlockOutline(
    dim,
    state.blockPos,
    CYCLONE_BLOCK_OUTLINE_STYLE,
  );

  const frame = evaluateStateFrame(player, state);
  const { column } = evaluateStateColumn(state, frame);
  const u = frame.radialDir;
  const v = frame.tangentDir;
  const phaseShift = (system.currentTick * 0.35) % (2 * Math.PI);

  const spawn = (particleId: string, pos: Vector3) => {
    try {
      dim.spawnParticle(particleId, pos);
    } catch {}
  };

  if (state.phase === "cannon") {
    // 大砲: プレイヤーの先に細く速い芯の螺旋を描く
    const coreStart = Math.max(0.6, frame.axialDist);
    const coreLen = Math.max(0, column.maxHeight - coreStart);
    const corePhase = (system.currentTick * 0.9) % (2 * Math.PI);
    for (let i = 0; i < cycloneRender.cannonCorePoints; i++) {
      const t = i / cycloneRender.cannonCorePoints;
      spawn(
        cycloneRender.vortexParticleId,
        axisPoint(
          state,
          u,
          v,
          coreStart + t * coreLen,
          cycloneRender.cannonCoreRadius,
          t * 6 * Math.PI + corePhase,
        ),
      );
    }
  } else {
    // 旋回: 目標半径の渦を描く（Shift で絞るほど細くなる）
    const height = Math.min(
      column.maxHeight,
      Math.max(14, frame.axialDist + 8),
    );
    const totalPoints = Math.round(
      cycloneRender.spiralTurns * cycloneRender.pointsPerTurn,
    );
    for (let i = 0; i < totalPoints; i++) {
      const t = i / totalPoints;
      const h = 0.6 + t * height;
      // 風柱の減衰帯に入った部分ほどパーティクルがまばらになる
      const hFactor = calculateCycloneHeightFactor(
        h,
        column.fullHeight,
        column.maxHeight,
      );
      if (Math.random() > 0.2 + 0.8 * hFactor) continue;
      const r =
        state.targetRadius * (1 + (cycloneRender.vortexTopFlare - 1) * t);
      spawn(
        cycloneRender.vortexParticleId,
        axisPoint(
          state,
          u,
          v,
          h,
          r,
          t * cycloneRender.spiralTurns * 2 * Math.PI + phaseShift,
        ),
      );
    }
  }

  // 風柱の減衰開始高度にリングを描き、「ここから風が弱まる」ことを見せる
  const ringR =
    state.phase === "cannon"
      ? cycloneRender.cannonCoreRadius * 2
      : state.targetRadius * cycloneRender.vortexTopFlare;
  for (let i = 0; i < cycloneRender.columnTopRingPoints; i++) {
    const phi =
      (i / cycloneRender.columnTopRingPoints) * 2 * Math.PI + phaseShift * 0.5;
    spawn(
      cycloneRender.columnTopParticleId,
      axisPoint(state, u, v, column.fullHeight, ringR, phi),
    );
  }
}

export function formatCycloneHudText(
  player: Player,
  state: CycloneHookshotState,
  _distance: number,
): string {
  const { physics } = cycloneHookshotConfig;
  const velocity = player.getVelocity();

  if (state.phase === "cannon") {
    const axialBps = (
      Vector3Utils.dot(velocity, state.axisNormal) * 20
    ).toFixed(1);
    return `§d大砲:${axialBps}m/s`;
  }

  const frame = evaluateStateFrame(player, state);
  const { swirlSpeed } = calculateSwirlKinematics(
    state.angularMomentum,
    frame.perpDist,
    physics,
  );
  const limitPct = Math.round(
    calculateCycloneLimitRatio(
      state.angularMomentum,
      frame.perpDist,
      state.targetRadius,
      state.targetRadius < physics.baseRadius,
      state.grip,
      physics,
    ) * 100,
  );
  const limitColor = limitPct >= 85 ? "§c" : limitPct >= 60 ? "§6" : "§a";
  return `§b旋回:${(swirlSpeed * 20).toFixed(1)}m/s §f| 限界:${limitColor}${limitPct}% §f| §3半径:${state.targetRadius.toFixed(1)}`;
}
