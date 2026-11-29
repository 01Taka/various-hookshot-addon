import { Vector3Utils } from "@minecraft/math";
import { Dimension, Direction, Player, system, Vector3 } from "@minecraft/server";
import { isInputButtonPressed, isSneakButtonPressed } from "addon-utils";
import {
  BlockOutlineRenderer,
  CYCLONE_BLOCK_OUTLINE_STYLE,
} from "../../../render";
import { AnchorPosition, HookshotContext } from "../../types";
import { cycloneHookshotConfig } from "./config";
import {
  calculateCycloneBalanceHeight,
  calculateCycloneEnergyRatio,
  calculateCycloneLimitRatio,
  calculateCycloneStateImpulse,
  calculateStateColumnHeight,
  calculateSwirlSpeed,
  computeCycloneAxis,
  createCycloneDynamics,
  CycloneFrame,
  CycloneTickEvent,
  evaluateCycloneFrame,
  getFallbackPerpDir,
  resolveCycloneSpinSign,
  stepCycloneState,
} from "./math";
import { CYCLONE_HOOKSHOT_ID, CycloneHookshotState } from "./type";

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

function readInput(player: Player): { jump: boolean; sneak: boolean } {
  try {
    return {
      jump: isInputButtonPressed(player, "Jump") || player.isJumping,
      sneak: isSneakButtonPressed(player),
    };
  } catch {
    return { jump: false, sneak: false };
  }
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
  const anchor: AnchorPosition = {
    dimensionId: player.dimension.id,
    x: bx + 0.5,
    y: by + 0.5,
    z: bz + 0.5,
  };

  // ルール1: 底面半径の外なら接続しない
  const rel = Vector3Utils.subtract(player.location, anchor);
  if (Vector3Utils.magnitude(rel) > physics.captureMaxRadius) {
    ctx.playSound(player, sounds.missSoundId, 0.85);
    return false;
  }

  // ルール2・3: 仰角 θ で傾け、ブロックの底面に刺した場合は上下逆転
  const viewDir = player.getViewDirection();
  const axisNormal = computeCycloneAxis(
    rel,
    viewDir,
    hit.face === Direction.Down,
  );

  const velocity = player.getVelocity();
  const probe = evaluateCycloneFrame(
    player.location,
    anchor,
    axisNormal,
    1,
    getFallbackPerpDir(axisNormal),
  );
  const spinSign = resolveCycloneSpinSign(
    axisNormal,
    probe.radialDir,
    velocity,
    viewDir,
    physics.tangentSpinDeadzone,
  );
  const frame = evaluateCycloneFrame(
    player.location,
    anchor,
    axisNormal,
    spinSign,
    probe.radialDir,
  );

  const dynamics = createCycloneDynamics(
    frame.perpDist,
    Vector3Utils.dot(velocity, frame.tangentDir),
    physics,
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
    ...dynamics,
  };

  ctx.setActiveState(player, state);
  ctx.playSound(player, shotSoundId, 1.05);
  ctx.playSound(player, sounds.hitSoundId, 1.1);
  return true;
}

/**
 * 1tick分の状態更新で発生したイベントを処理し、解除した場合は true を返します。
 */
function handleCycloneEvent(
  player: Player,
  event: CycloneTickEvent,
  ctx: HookshotContext,
): boolean {
  const { sounds } = cycloneHookshotConfig;
  switch (event) {
    case "fling":
      ctx.unhook(player, { overrideSoundId: sounds.flingSoundId });
      return true;
    case "wallDrain":
      ctx.unhook(player, { overrideSoundId: sounds.wallDrainSoundId });
      return true;
    case "cannonExit":
      ctx.unhook(player, { overrideSoundId: sounds.cannonExitSoundId });
      return true;
    case "cannonStall":
      ctx.unhook(player, { overrideSoundId: sounds.cannonStallSoundId });
      return true;
    case "cannonFire":
      ctx.playSound(player, sounds.cannonFireSoundId, 1.2);
      return false;
    default:
      return false;
  }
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

  const frame = evaluateStateFrame(player, state);
  state.lastPerpDir = frame.radialDir;
  // 大砲確定後は Jump／Shift を受け付けない
  const input =
    state.phase === "swirl"
      ? readInput(player)
      : { jump: false, sneak: false };

  const event = stepCycloneState(
    state,
    frame,
    player.getVelocity(),
    state.axisNormal,
    input,
    physics,
  );
  if (handleCycloneEvent(player, event, ctx)) return false;

  // 風切り音: 限界（遠心力 / 保持力。絞っている間は目の半径を先読み）に近いほど高く・速く、
  //           エネルギーが大きいほど大きく
  if (state.phase === "swirl") {
    const limitRatio = Math.min(
      1,
      calculateCycloneLimitRatio(state, frame.perpDist, input.sneak, physics),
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
      const swirl = calculateSwirlSpeed(
        state.angularMomentum,
        frame.perpDist,
        physics,
      );
      const energy = calculateCycloneEnergyRatio(
        swirl,
        state.homeRadius,
        physics,
      );
      const pitch =
        sounds.whirlMinPitch +
        (sounds.whirlMaxPitch - sounds.whirlMinPitch) * limitRatio;
      const volume =
        sounds.whirlMinVolume +
        (sounds.whirlMaxVolume - sounds.whirlMinVolume) * energy;
      try {
        player.playSound(sounds.whirlSoundId, { pitch, volume });
      } catch {}
    }
  }

  ctx.setActiveState(player, state);
}

export function calculateCycloneImpulse(
  player: Player,
  state: CycloneHookshotState,
): Vector3 {
  return calculateCycloneStateImpulse(
    state,
    evaluateStateFrame(player, state),
    player.getVelocity(),
    state.axisNormal,
    cycloneHookshotConfig.physics,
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
  const { cycloneRender, physics } = cycloneHookshotConfig;
  const dim = player.dimension;

  BlockOutlineRenderer.drawBlockOutline(
    dim,
    state.blockPos,
    CYCLONE_BLOCK_OUTLINE_STYLE,
  );

  const frame = evaluateStateFrame(player, state);
  const u = frame.radialDir;
  const v = frame.tangentDir;
  const columnHeight = calculateStateColumnHeight(state, physics);
  const radius =
    state.phase === "cannon" ? state.cannonRadius : state.targetRadius;
  const phaseShift = (system.currentTick * 0.35) % (2 * Math.PI);

  const spawn = (particleId: string, pos: Vector3) => {
    try {
      dim.spawnParticle(particleId, pos);
    } catch {}
  };

  // 円周に比例した点数（上下限あり）
  const pointsPerTurn = Math.round(
    Math.max(
      cycloneRender.minPointsPerTurn,
      Math.min(
        cycloneRender.maxPointsPerTurn,
        2 * Math.PI * radius * cycloneRender.pointsPerBlock,
      ),
    ),
  );

  // リング: 旋回中は釣り合い高度（溜めるほど上がる）、大砲中は回転の減衰開始高度
  const ringHeight =
    state.phase === "cannon"
      ? columnHeight * physics.cannonSpinFadeRatio
      : calculateCycloneBalanceHeight(
          state,
          calculateSwirlSpeed(state.angularMomentum, frame.perpDist, physics),
          physics,
        );

  // 渦: プレイヤー周辺の高さに螺旋を描く（Shift で絞るほど細くなる）
  const spanStart = Math.max(0.6, frame.axialDist - 6);
  const spanEnd = Math.min(
    columnHeight,
    Math.max(spanStart + 8, Math.max(ringHeight, frame.axialDist) + 6),
  );
  const totalPoints = Math.round(cycloneRender.spiralTurns * pointsPerTurn);
  const flare = state.phase === "cannon" ? 1 : cycloneRender.vortexTopFlare;
  for (let i = 0; i < totalPoints; i++) {
    const t = i / totalPoints;
    const h = spanStart + t * (spanEnd - spanStart);
    // 旋回中は釣り合い高度より上の部分ほどまばらに
    if (state.phase === "swirl" && h > ringHeight) {
      const above = (h - ringHeight) / Math.max(1, spanEnd - ringHeight);
      if (Math.random() < above * 0.8) continue;
    }
    spawn(
      cycloneRender.vortexParticleId,
      axisPoint(
        state,
        u,
        v,
        h,
        radius * (1 + (flare - 1) * t),
        t * cycloneRender.spiralTurns * 2 * Math.PI + phaseShift,
      ),
    );
  }

  for (let i = 0; i < pointsPerTurn; i++) {
    const phi = (i / pointsPerTurn) * 2 * Math.PI + phaseShift * 0.5;
    spawn(
      cycloneRender.columnTopParticleId,
      axisPoint(state, u, v, ringHeight, radius * flare, phi),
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
    return `§d大砲:${axialBps}m/s §f| §3目:${state.cannonRadius.toFixed(1)}`;
  }

  const frame = evaluateStateFrame(player, state);
  const swirl = calculateSwirlSpeed(
    state.angularMomentum,
    frame.perpDist,
    physics,
  );
  const limitPct = Math.round(
    calculateCycloneLimitRatio(
      state,
      frame.perpDist,
      state.targetRadius < state.homeRadius,
      physics,
    ) * 100,
  );
  const limitColor = limitPct >= 85 ? "§c" : limitPct >= 60 ? "§6" : "§a";
  return `§b旋回:${(swirl * 20).toFixed(1)}m/s §f| 限界:${limitColor}${limitPct}% §f| §3半径:${state.targetRadius.toFixed(1)}`;
}
