import { Vector3Utils } from "@minecraft/math";
import { Player } from "@minecraft/server";
import {
  getDirectionVector,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "addon-utils";
import { LineRenderer } from "../../../render/line-renderer";
import { BONE_WIRE_STYLE } from "../../../render/wire-styles";
import { getDirectionAndDistance } from "../../math/physics-utils";
import { HookshotContext } from "../../types";
import { BONE_MAX_DISTANCE, BONE_MIN_TOTAL_LEN } from "./config";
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
 * 即着弾発射処理：ヒット地点までの実距離を全長 (1:2:1 分割) として即座に接続します。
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

  const anchorPoint = Vector3Utils.add(hit.block.location, hit.faceLocation);
  const chest = getPlayerChestPosition(player);
  const { dir: rawDir, distance } = getDirectionAndDistance(chest, anchorPoint);
  const toAnchor =
    distance > 0.0001 ? rawDir : Vector3Utils.normalize(player.getViewDirection());

  const totalLength = Math.max(BONE_MIN_TOTAL_LEN, distance);
  const normal = getDirectionVector(hit.face);
  const velocity = player.getVelocity();
  const mode = determineBoneMode(velocity, toAnchor);
  const bendPlaneNormal =
    mode === "z"
      ? computeZPlaneNormal(player, toAnchor)
      : computeUPlaneNormal(toAnchor, velocity);

  const state: BoneHookshotState = {
    hookshotId: BONE_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor: {
      dimensionId: player.dimension.id,
      x: anchorPoint.x,
      y: anchorPoint.y,
      z: anchorPoint.z,
    },
    normal,
    currentLength: totalLength,
    totalLength,
    mode,
    rodStage: 0,
    bendPlaneNormal,
    uBendSign: 1,
    storedEnergy: 0,
    wasTaut: true,
  };

  if (mode === "u") {
    updateUBendSign(velocity, toAnchor, state);
  }

  ctx.setActiveState(player, state);
  ctx.playSound(player, "block.bone_block.place", 1.15);
  return true;
}

/**
 * 毎Tick更新：伸びきり再判定、Z字平面更新、コの字スタック更新を行います。
 */
export function handleBoneTick(
  player: Player,
  state: BoneHookshotState,
  ctx: HookshotContext,
): boolean | void {
  const chest = getPlayerChestPosition(player);
  const { dir: rawDir, distance } = getDirectionAndDistance(chest, state.anchor);
  const toAnchor =
    distance > 0.0001 ? rawDir : Vector3Utils.normalize(player.getViewDirection());
  const velocity = player.getVelocity();

  const isTaut = distance >= state.totalLength - 0.05;
  if (state.wasTaut && !isTaut) {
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
 * 3節（P -> J2 -> J1 -> A）を描画します。
 */
export function renderBoneHookshot(
  player: Player,
  state: BoneHookshotState,
): void {
  if (!player.isValid) return;

  const hand = LineRenderer.getHandPosition(player);
  const joints = computeBoneJoints(hand, state.anchor, state);

  LineRenderer.drawWire(player.dimension, {
    dimensionId: player.dimension.id,
    start: joints.p,
    end: joints.j2,
    style: BONE_WIRE_STYLE,
  });
  LineRenderer.drawWire(player.dimension, {
    dimensionId: player.dimension.id,
    start: joints.j2,
    end: joints.j1,
    style: BONE_WIRE_STYLE,
  });
  LineRenderer.drawWire(player.dimension, {
    dimensionId: player.dimension.id,
    start: joints.j1,
    end: joints.a,
    style: BONE_WIRE_STYLE,
  });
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
  return `[${modeLabel}] ${distance.toFixed(1)}m / ${state.totalLength.toFixed(1)}m`;
}
