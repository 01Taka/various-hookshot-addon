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
  calculateCycloneWindImpulseWithAxis,
  evaluateCycloneFrame,
  getFallbackPerpDir,
  resolveCycloneSpinSign,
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

  const rel = Vector3Utils.subtract(player.location, anchor);
  const axialDist = Vector3Utils.dot(rel, axisNormal);
  const perpVec = Vector3Utils.subtract(
    rel,
    Vector3Utils.scale(axisNormal, axialDist),
  );
  const perpDist = Vector3Utils.magnitude(perpVec);
  const radialDir =
    perpDist > EPSILON
      ? Vector3Utils.scale(perpVec, 1 / perpDist)
      : getFallbackPerpDir(axisNormal);

  const angleRad = Math.atan2(perpDist, axialDist);
  if (angleRad >= physics.cutoffAngleRad) {
    ctx.playSound(player, sounds.missSoundId, 0.85);
    return false;
  }

  const spinSign = resolveCycloneSpinSign(
    axisNormal,
    radialDir,
    player.getVelocity(),
    player.getViewDirection(),
    physics.tangentSpinDeadzone,
  );

  const state: CycloneHookshotState = {
    hookshotId: CYCLONE_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor,
    blockPos,
    normal: axisNormal,
    axisNormal,
    spinSign,
    lastPerpDir: radialDir,
    currentLength: Vector3Utils.distance(player.location, anchor),
    centripetalForce: physics.defaultCentripetal,
    ticksActive: 0,
  };

  ctx.setActiveState(player, state);
  ctx.playSound(player, shotSoundId, 1.05);
  ctx.playSound(player, sounds.hitSoundId, 1.1);
  return true;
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

  const frame = evaluateCycloneFrame(
    player.location,
    state.anchor,
    state.axisNormal,
    state.spinSign,
    state.lastPerpDir,
    physics,
  );
  state.lastPerpDir = frame.radialDir;

  // 3.2 & 5: カットオフ角を超えたら風の渦から抜けて自動解除
  if (frame.isCutoff) {
    ctx.unhook(player, { overrideSoundId: sounds.cutoffDetachSoundId });
    return false;
  }

  // 4.2: Jump で向心力加算、Shift で向心力減算、無入力で段階的にデフォルト値へ復帰
  let jumpPressed = false;
  let sneakPressed = false;
  try {
    jumpPressed = isInputButtonPressed(player, "Jump") || player.isJumping;
    sneakPressed = isSneakButtonPressed(player);
  } catch {}

  if (jumpPressed && !sneakPressed) {
    state.centripetalForce = Math.min(
      physics.maxCentripetal,
      state.centripetalForce + physics.jumpCentripetalRate,
    );
  } else if (sneakPressed && !jumpPressed) {
    state.centripetalForce = Math.max(
      physics.minCentripetal,
      state.centripetalForce - physics.shiftCentripetalRate,
    );
  } else {
    const diff = physics.defaultCentripetal - state.centripetalForce;
    if (Math.abs(diff) <= physics.centripetalReturnRate) {
      state.centripetalForce = physics.defaultCentripetal;
    } else {
      state.centripetalForce +=
        Math.sign(diff) * physics.centripetalReturnRate;
    }
  }

  if (
    state.lastWhirlSoundTick === undefined ||
    system.currentTick - state.lastWhirlSoundTick >=
      sounds.whirlSoundIntervalTicks
  ) {
    state.lastWhirlSoundTick = system.currentTick;
    ctx.playSound(player, sounds.whirlSoundId, 0.9 + frame.windFactor * 0.4);
  }

  ctx.setActiveState(player, state);
}

export function calculateCycloneImpulse(
  player: Player,
  state: CycloneHookshotState,
): Vector3 {
  const { physics } = cycloneHookshotConfig;
  const frame = evaluateCycloneFrame(
    player.location,
    state.anchor,
    state.axisNormal,
    state.spinSign,
    state.lastPerpDir,
    physics,
  );
  return calculateCycloneWindImpulseWithAxis(
    player.getVelocity(),
    state.axisNormal,
    frame,
    state.centripetalForce,
    physics,
  );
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

  const frame = evaluateCycloneFrame(
    player.location,
    state.anchor,
    state.axisNormal,
    state.spinSign,
    state.lastPerpDir,
    physics,
  );

  const u = frame.radialDir;
  const v = frame.tangentDir;
  const n = state.axisNormal;
  const height = Math.max(cycloneRender.vortexHeight, frame.axialDist + 4);
  const coneAngle = Math.max(
    cycloneRender.minConeAngleRad,
    Math.min(physics.cutoffAngleRad * 0.85, frame.angleRad),
  );
  const tanCone = Math.tan(coneAngle);
  const totalPoints = Math.round(
    cycloneRender.spiralTurns * cycloneRender.pointsPerTurn,
  );
  const phaseShift = (system.currentTick * 0.35) % (2 * Math.PI);

  for (let i = 0; i < totalPoints; i++) {
    const t = i / totalPoints;
    const h = 0.6 + t * height;
    const r = Math.max(0.4, h * tanCone);
    const phi = t * cycloneRender.spiralTurns * 2 * Math.PI + phaseShift;
    const cosP = Math.cos(phi);
    const sinP = Math.sin(phi);

    const pos: Vector3 = {
      x: state.anchor.x + n.x * h + (u.x * cosP + v.x * sinP) * r,
      y: state.anchor.y + n.y * h + (u.y * cosP + v.y * sinP) * r,
      z: state.anchor.z + n.z * h + (u.z * cosP + v.z * sinP) * r,
    };
    try {
      dim.spawnParticle(cycloneRender.vortexParticleId, pos);
    } catch {}
  }
}

export function formatCycloneHudText(
  player: Player,
  state: CycloneHookshotState,
  _distance: number,
): string {
  const { physics } = cycloneHookshotConfig;
  const frame = evaluateCycloneFrame(
    player.location,
    state.anchor,
    state.axisNormal,
    state.spinSign,
    state.lastPerpDir,
    physics,
  );

  const deg = Math.round((frame.angleRad * 180) / Math.PI);
  const cutoffDeg = Math.round((physics.cutoffAngleRad * 180) / Math.PI);
  const swirlBps = (
    Math.abs(Vector3Utils.dot(player.getVelocity(), frame.tangentDir)) * 20
  ).toFixed(1);
  const centPct = Math.round(
    (state.centripetalForce / physics.defaultCentripetal) * 100,
  );

  const angleColor =
    frame.windFactor < 0.35 ? "§c" : frame.windFactor < 0.85 ? "§6" : "§b";
  return `§b旋回:${swirlBps}m/s §f| 角度:${angleColor}${deg}°/${cutoffDeg}° §f| §3向心力:${centPct}%`;
}
