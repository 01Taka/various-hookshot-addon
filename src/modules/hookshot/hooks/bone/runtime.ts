import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import {
  getDirectionVector,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "addon-utils";
import { LineRenderer } from "../../../render/line-renderer";
import { BONE_WIRE_STYLE } from "../../../render/wire-styles";
import { HookshotContext } from "../../types";
import {
  BONE_PHASE_TICKS,
  BONE_SEG1_LEN,
  BONE_SEG2_LEN,
  BONE_SEG3_LEN,
  BONE_TICKS_PER_SEGMENT,
  BONE_TOTAL_LEN,
} from "./config";
import {
  BoneInputState,
  computeBoneJoints,
  computeUPlaneNormal,
  computeZPlaneNormal,
  determineBoneMode,
  getPlayerChestPosition,
  updateRodStackStage,
  updateUBendSign,
} from "./math";
import { BONE_HOOKSHOT_ID, BoneHookshotState } from "./type";

export function readBoneInput(player: Player): BoneInputState {
  let jumpPressed = false;
  let sneakPressed = false;
  try {
    jumpPressed = isInputButtonPressed(player, "Jump") || player.isJumping;
    sneakPressed = isSneakButtonPressed(player);
  } catch {
    return { jumpPressed: false, sneakPressed: false };
  }
  return { jumpPressed, sneakPressed };
}

/**
 * 発射（0 tick目）のカスタム処理：仮ターゲット確定・初期モード決定・展開フェーズ開始
 */
export function handleBoneCustomShot(
  player: Player,
  ctx: HookshotContext,
  itemTypeId: string,
): boolean {
  const head = player.getHeadLocation();
  const viewDir = Vector3Utils.normalize(player.getViewDirection());
  const hit = player.getBlockFromViewDirection({
    maxDistance: BONE_TOTAL_LEN,
    includeLiquidBlocks: false,
    includePassableBlocks: false,
  });

  const hasTarget = !!hit;
  const targetPoint = hit
    ? Vector3Utils.add(hit.block.location, hit.faceLocation)
    : Vector3Utils.add(head, Vector3Utils.scale(viewDir, BONE_TOTAL_LEN));

  const normal = hit ? getDirectionVector(hit.face) : undefined;
  const velocity = player.getVelocity();
  const mode = determineBoneMode(velocity, viewDir);
  const bendPlaneNormal =
    mode === "z"
      ? computeZPlaneNormal(player, viewDir)
      : computeUPlaneNormal(viewDir, velocity);

  const state: BoneHookshotState = {
    hookshotId: BONE_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor: {
      dimensionId: player.dimension.id,
      x: targetPoint.x,
      y: targetPoint.y,
      z: targetPoint.z,
    },
    normal,
    currentLength: BONE_TOTAL_LEN,
    phase: "deploying",
    phaseTick: 0,
    hasTarget,
    probingDirection: viewDir,
    mode,
    rodStage: 0,
    bendPlaneNormal,
    uBendSign: 1,
    storedEnergy: 0,
    wasTaut: false,
    lastStageSoundStep: 0,
  };

  if (mode === "u") {
    updateUBendSign(velocity, viewDir, state);
  }

  ctx.setActiveState(player, state);
  ctx.playSound(player, "block.bone_block.place", 1.1);
  // 展開中も既存システムがアイテム持ち替えを検知できるよう slotIndex を保持
  void itemTypeId;
  return true;
}

/**
 * 再使用トグル時の処理：展開・回収中は操作ロック、接続中なら回収フェーズへ移行
 */
export function handleBoneToggleWhileActive(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): boolean {
  if (state.phase === "deploying" || state.phase === "retracting") {
    return true;
  }

  enterRetractPhase(player, state, ctx);
  return true;
}

/**
 * 解除前フック：スロット変更等で強制解除が呼ばれた場合も、接続中なら回収フェーズへ移行
 */
export function handleBoneBeforeDetach(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): boolean | void {
  if (state.phase === "retracting") {
    return false;
  }
  if (state.phase === "active" || state.phase === "deploying") {
    enterRetractPhase(player, state, ctx);
    return false;
  }
}

function enterRetractPhase(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): void {
  state.phase = "retracting";
  state.phaseTick = 0;
  state.lastStageSoundStep = 0;
  ctx.setActiveState(player, state);
  ctx.playSound(player, "block.bone_block.break", 1.1);
}

/**
 * 毎Tick更新：展開フェーズ(0〜8)・9tick目接続判定・回収フェーズ(9ticks)・接続中状態遷移
 */
export function handleBoneTick(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
  itemTypeId: string,
): boolean | void {
  if (state.phase === "deploying") {
    if (state.phaseTick >= BONE_PHASE_TICKS) {
      const chest = getPlayerChestPosition(player);
      const distance = Vector3Utils.distance(chest, state.anchor);
      if (state.hasTarget && distance <= BONE_TOTAL_LEN) {
        state.phase = "active";
        ctx.playSound(player, "block.bone_block.hit", 1.3);
        ctx.setActiveState(player, state);
        return true;
      }

      enterRetractPhase(player, state, ctx);
      renderBoneHookshot(player, state);
      return false;
    }

    const step = Math.floor(state.phaseTick / BONE_TICKS_PER_SEGMENT);
    if (step > (state.lastStageSoundStep ?? 0)) {
      state.lastStageSoundStep = step;
      ctx.playSound(player, "block.bone_block.place", 1.1 + step * 0.15);
    }

    renderBoneHookshot(player, state);
    state.phaseTick += 1;
    ctx.setActiveState(player, state);
    return false;
  }

  if (state.phase === "retracting") {
    if (state.phaseTick >= BONE_PHASE_TICKS) {
      if (state.hasTarget) {
        ctx.consumeDurability(player, itemTypeId, state.slotIndex);
      }
      ctx.clearActiveState(player);
      return false;
    }

    const step = Math.floor(state.phaseTick / BONE_TICKS_PER_SEGMENT);
    if (step > (state.lastStageSoundStep ?? 0)) {
      state.lastStageSoundStep = step;
      ctx.playSound(player, "block.bone_block.break", 1.2 - step * 0.1);
    }

    renderBoneHookshot(player, state);
    state.phaseTick += 1;
    ctx.setActiveState(player, state);
    return false;
  }

  // active 中の状態更新
  const chest = getPlayerChestPosition(player);
  const diff = Vector3Utils.subtract(state.anchor, chest);
  const distance = Vector3Utils.magnitude(diff);
  const toAnchor =
    distance > 0.0001
      ? Vector3Utils.scale(diff, 1 / distance)
      : state.probingDirection;
  const velocity = player.getVelocity();

  const isTaut = distance >= BONE_TOTAL_LEN - 0.05;
  if (state.wasTaut && !isTaut) {
    // 伸びきりから縮み始める瞬間にモード再判定＆ロールリセット
    const nextMode = determineBoneMode(velocity, toAnchor);
    state.mode = nextMode;
    state.rodStage = 0;
    state.j1Direction = undefined;
    state.j2Direction = undefined;
    state.storedEnergy = 0;
    state.bendPlaneNormal =
      nextMode === "z"
        ? computeZPlaneNormal(player, toAnchor)
        : computeUPlaneNormal(toAnchor, velocity, state.bendPlaneNormal);
  }
  state.wasTaut = isTaut;

  if (state.mode === "z") {
    state.bendPlaneNormal = computeZPlaneNormal(player, toAnchor);
  } else {
    if (state.rodStage === 0) {
      updateUBendSign(velocity, toAnchor, state);
    }
    updateRodStackStage(chest, state.anchor, state);
  }

  ctx.setActiveState(player, state);
  return true;
}

/**
 * 3節（または段階展開・格納中の部分節）を描画します。
 */
export function renderBoneHookshot(
  player: Player,
  state: BoneHookshotState,
): void {
  if (!player.isValid) return;

  const hand = LineRenderer.getHandPosition(player);
  let visibleSegments = 3;
  if (state.phase === "deploying") {
    visibleSegments = Math.min(
      3,
      Math.floor(state.phaseTick / BONE_TICKS_PER_SEGMENT) + 1,
    );
  } else if (state.phase === "retracting") {
    visibleSegments = Math.max(
      1,
      3 - Math.floor(state.phaseTick / BONE_TICKS_PER_SEGMENT),
    );
  }

  if (!state.hasTarget) {
    // 空振り時は直線で段階展開・格納描画
    const lengthBySeg = [
      BONE_SEG1_LEN,
      BONE_SEG1_LEN + BONE_SEG2_LEN,
      BONE_TOTAL_LEN,
    ];
    const targetLen = lengthBySeg[visibleSegments - 1];
    const tip = Vector3Utils.add(
      hand,
      Vector3Utils.scale(state.probingDirection, targetLen),
    );
    LineRenderer.drawWire(player.dimension, {
      dimensionId: player.dimension.id,
      start: hand,
      end: tip,
      style: BONE_WIRE_STYLE,
    });
    return;
  }

  const joints = computeBoneJoints(hand, state.anchor, state);
  if (visibleSegments >= 1) {
    LineRenderer.drawWire(player.dimension, {
      dimensionId: player.dimension.id,
      start: joints.p,
      end: joints.j2,
      style: BONE_WIRE_STYLE,
    });
  }
  if (visibleSegments >= 2) {
    LineRenderer.drawWire(player.dimension, {
      dimensionId: player.dimension.id,
      start: joints.j2,
      end: joints.j1,
      style: BONE_WIRE_STYLE,
    });
  }
  if (visibleSegments >= 3) {
    LineRenderer.drawWire(player.dimension, {
      dimensionId: player.dimension.id,
      start: joints.j1,
      end: joints.a,
      style: BONE_WIRE_STYLE,
    });
  }

  void BONE_SEG3_LEN;
}

/**
 * HUD表示用テキストを整形します。
 */
export function formatBoneHudText(
  _player: Player,
  state: BoneHookshotState,
  distance: number,
): string {
  const modeLabel =
    state.mode === "z"
      ? "Z字"
      : state.rodStage === 0
        ? "コの字"
        : `コの字(段階${state.rodStage})`;
  return `[${modeLabel}] ${distance.toFixed(1)}m / ${BONE_TOTAL_LEN.toFixed(0)}m`;
}
