import { Vector3Utils } from "@minecraft/math";
import { Player, system, Vector3 } from "@minecraft/server";
import {
  getDirectionVector,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../../lib/addon-utils";
import { LineRenderer } from "../../../render/line-renderer";
import { BONE_WIRE_STYLE } from "../../../render/wire-styles";
import { EPSILON } from "../../constants";
import { HookshotSystem } from "../../hookshot-system";
import { HookshotContext, UnhookReason } from "../../types";
import { BONE_CONFIG, BONE_COUNT, BONE_ITEM_ID, BONE_MAX_DISTANCE } from "./config";
import {
  getBonePivot,
  layOutStraightBones,
  rotateFreeBones,
  trySetLockCount,
} from "./math";
import { BONE_HOOKSHOT_ID, BoneHookshotState, BoneLockCount } from "./type";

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

/** アンカー → プレイヤー方向の単位ベクトル（重なっている場合は着弾面法線） */
function directionFromAnchor(
  state: BoneHookshotState,
  playerLocation: Vector3,
): { dir: Vector3; distance: number } {
  const diff = Vector3Utils.subtract(playerLocation, state.anchor);
  const distance = Vector3Utils.magnitude(diff);
  const dir =
    distance > EPSILON
      ? Vector3Utils.scale(diff, 1 / distance)
      : (state.normal ?? { x: 0, y: 1, z: 0 });
  return { dir, distance };
}

/**
 * 即着弾発射。骨1本 b = max(d, M)/3 を確定し、次の関節位置までの骨を即座に展開します。
 */
export function handleBoneCustomShot(
  player: Player,
  ctx: HookshotContext,
): boolean {
  const hit = player.getBlockFromViewDirection({
    maxDistance: BONE_MAX_DISTANCE,
    includeLiquidBlocks: false,
    includePassableBlocks: false,
  });
  if (!hit) return false;

  const normal = getDirectionVector(hit.face);
  const anchor = HookshotSystem.calculateAnchorPosition(
    player.dimension.id,
    player.getHeadLocation(),
    player.getViewDirection(),
    hit,
    normal,
  );
  const d = Vector3Utils.distance(player.location, anchor);
  const boneLength = Math.max(d, BONE_CONFIG.minRange) / BONE_COUNT;
  // ちょうど関節の距離にいる場合は押し出さない（浮動小数の誤差を許容）
  const deployedBones = Math.min(
    BONE_COUNT,
    Math.max(1, Math.ceil(d / boneLength - 1e-3)),
  );
  const input = readInput(player);

  const state: BoneHookshotState = {
    hookshotId: BONE_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor,
    normal,
    currentLength: boneLength * deployedBones,
    jumpConsumed: input.jump,
    sneakConsumed: input.sneak,
    boneLength,
    deployedBones,
    isDeploying: true,
    lastDeployTick: system.currentTick,
    lastDistance: d,
    stuckTicks: 0,
    lockCount: 0,
    j1: anchor,
    j2: anchor,
    tip: anchor,
    chord: 0,
  };
  layOutStraightBones(state, directionFromAnchor(state, player.location).dir);

  ctx.setActiveState(player, state);
  ctx.playSound(player, BONE_CONFIG.deploySoundId, 1.15);
  return true;
}

/**
 * 骨が折れて強制解除します（巻き取りなしで即消滅、耐久消費は通常どおり1）。
 */
function breakBones(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): void {
  const points: Vector3[] = [state.anchor, state.tip];
  if (state.deployedBones >= 2) points.push(state.j1);
  if (state.deployedBones >= 3) points.push(state.j2);
  for (const point of points) {
    try {
      player.dimension.spawnParticle(BONE_CONFIG.breakParticleId, point);
    } catch {}
  }
  ctx.playSound(player, BONE_CONFIG.breakSoundId);
  ctx.consumeDurability(player, BONE_ITEM_ID, state.slotIndex);
  ctx.clearActiveState(player);
}

/**
 * 設置中の更新：骨の段階展開と骨折れ判定。
 * 戻り値 false は骨が折れて状態が消えたことを示します。
 */
function updateDeploying(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): boolean {
  const now = system.currentTick;
  const { dir, distance } = directionFromAnchor(state, player.location);
  const rodLength = state.boneLength * state.deployedBones;
  const unreached = rodLength - distance >= BONE_CONFIG.stuckGap;
  const progressed =
    distance - state.lastDistance >= BONE_CONFIG.stuckProgress;
  const inGrace = now - state.lastDeployTick <= BONE_CONFIG.stuckGraceTicks;

  if (unreached && !progressed && !inGrace) {
    state.stuckTicks += 1;
    if (state.stuckTicks >= BONE_CONFIG.stuckTicksToBreak) {
      breakBones(player, state, ctx);
      return false;
    }
  } else {
    state.stuckTicks = 0;
  }
  state.lastDistance = distance;

  if (
    state.deployedBones < BONE_COUNT &&
    now - state.lastDeployTick >= BONE_CONFIG.deployIntervalTicks
  ) {
    state.deployedBones += 1;
    state.lastDeployTick = now;
    state.stuckTicks = 0;
    ctx.playSound(player, BONE_CONFIG.deploySoundId, 1.0 + state.deployedBones * 0.1);
  } else if (state.deployedBones >= BONE_COUNT && !unreached) {
    state.isDeploying = false;
  }

  layOutStraightBones(state, dir);
  return true;
}

/**
 * Jump / Shift の押下（立ち上がり）で関節の固定・解除を行います。
 * 設置中は入力を受け付けません（押しっぱなしは設置後に発火しない）。
 */
function handleLockInput(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): void {
  const input = readInput(player);
  const jumpEdge = input.jump && !state.jumpConsumed;
  const sneakEdge = input.sneak && !state.sneakConsumed;
  state.jumpConsumed = input.jump;
  state.sneakConsumed = input.sneak;

  if (state.isDeploying) return;

  if (jumpEdge && state.lockCount < 3) {
    if (trySetLockCount(state, (state.lockCount + 1) as BoneLockCount)) {
      ctx.playSound(player, BONE_CONFIG.lockSoundId, 1.0 + state.lockCount * 0.15);
    }
  } else if (sneakEdge && state.lockCount > 0) {
    if (trySetLockCount(state, (state.lockCount - 1) as BoneLockCount)) {
      ctx.playSound(player, BONE_CONFIG.unlockSoundId, 1.2);
    }
  }
}

/**
 * 毎Tick更新：設置の進行、固定・解除入力、支点より先の骨の剛体回転。
 */
export function handleBoneTick(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): boolean | void {
  if (state.isDeploying && !updateDeploying(player, state, ctx)) {
    return false;
  }

  handleLockInput(player, state, ctx);

  if (!state.isDeploying) {
    rotateFreeBones(state, player.location);
  }
  state.currentLength = state.chord;

  ctx.setActiveState(player, state);
  return true;
}

/**
 * 設置中（全展開して実距離が追いつくまで）は原則として解除できません。
 * ただし持ち替え（switchItem）とディメンション移動（dimension）では設置中でも解除します。
 * 持ち替えでは通常どおり格納アニメーションを再生し、格納中は他のフックショットを使えません。
 * ディメンション移動を拒否すると、設置の更新が止まったまま解除できなくなるため必ず解除します。
 */
export function handleBoneBeforeDetach(
  _player: Player,
  state: BoneHookshotState,
  reason: UnhookReason,
): boolean {
  if (!state.isDeploying) return true;
  return reason === "switchItem" || reason === "dimension";
}

/**
 * 設置中は他のフックショットの使用もブロックします（解除不可の抜け道を塞ぐ）。
 */
export function initBoneHookshotTracking(): void {
  HookshotSystem.registerUseBlocker((player) => {
    const state = HookshotSystem.getActiveState(player);
    return (
      state?.hookshotId === BONE_HOOKSHOT_ID &&
      !HookshotSystem.isStateRetracting(state) &&
      !!(state as BoneHookshotState).isDeploying
    );
  });
}

/**
 * 骨（A → J1 → J2 → 手元）を描画し、今動いている関節（支点 J_k）だけをハイライトします。
 */
export function renderBoneHookshot(
  player: Player,
  state: BoneHookshotState,
): void {
  if (!player.isValid) return;

  const points: Vector3[] = [state.anchor];
  if (state.deployedBones >= 2) points.push(state.j1);
  if (state.deployedBones >= 3) points.push(state.j2);
  // 先端の骨は手元へつなぐ（k=3 は空間に固定された先端位置）
  points.push(
    state.lockCount === 3 ? state.tip : LineRenderer.getHandPosition(player),
  );

  for (let i = 0; i < points.length - 1; i++) {
    LineRenderer.drawWire(player.dimension, {
      dimensionId: player.dimension.id,
      start: points[i + 1],
      end: points[i],
      style: BONE_WIRE_STYLE,
    });
  }

  const pivot = getBonePivot(state);
  if (pivot) {
    try {
      player.dimension.spawnParticle(BONE_CONFIG.highlightParticleId, pivot);
    } catch {}
  }
}

/**
 * HUD表示用テキストを整形します。
 */
export function formatBoneHudText(
  _player: Player,
  state: BoneHookshotState,
  _distance: number,
): string {
  if (state.isDeploying) {
    return `[展開 ${state.deployedBones}/${BONE_COUNT}] ${state.chord.toFixed(1)}m`;
  }
  const label = state.lockCount === 3 ? "完全固定" : `固定 ${state.lockCount}`;
  return `[${label}] ${state.chord.toFixed(1)}m`;
}
