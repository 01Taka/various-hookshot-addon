import { Vector3Utils } from "@minecraft/math";
import { BlockRaycastHit, Player, Vector3 } from "@minecraft/server";
import {
  getDirectionVector,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../lib/addon-utils";
import { PROJECTION_FALLBACK_DISTANCE } from "../constants";
import {
  AirProbingState,
  AnchorPosition,
  HookshotContext,
  HookshotDefinition,
  HookshotState,
} from "../types";
import { playSoundSafe, saveActiveState } from "./active-state";
import { enterProbingState } from "./air-probing";
import { recordAirAttach } from "./air-use";
import { launchBallisticShot } from "./ballistic-shot";
import { calculateAnchorPosition } from "./anchor";
import {
  blockRightClickUntilRelease,
  clearPendingRaycast,
  startPendingRaycast,
} from "./raycast-grace";
import { findShotTarget } from "./targeting";
import { logUseDebug } from "./use-debug";

/**
 * フックを発射・接続します。
 */
export function shot(
  player: Player,
  def: HookshotDefinition,
  ctx: HookshotContext,
): boolean {
  if (def.shotType === "ballistic") {
    clearPendingRaycast(player);
    // 撃つ前の確認が要るフックは customShot の中で launchBallisticShot を呼ぶ
    if (def.customShot) {
      const fired = def.customShot(player, ctx);
      logUseDebug(player, "shot.ballistic", `id=${def.id} custom fired=${fired}`);
      return fired;
    }
    launchBallisticShot(player, def);
    logUseDebug(player, "shot.ballistic", `id=${def.id}`);
    return true;
  }

  if (def.shotType === "custom" && def.customShot) {
    // 型で custom には customShot が必ずある（def は全フックショットをまとめた型なので、ここでも確かめる）
    clearPendingRaycast(player);
    const hit = def.customShot(player, ctx);
    logUseDebug(player, "shot.custom", `id=${def.id} hit=${hit}`);
    if (hit) {
      blockRightClickUntilRelease(player, def);
      return true;
    }
    if (startPendingRaycast(player, def)) {
      logUseDebug(player, "shot.startHold", `id=${def.id}`);
      return true;
    }
    return false;
  }

  if (def.shotType === "stance" && def.airProbing) {
    clearPendingRaycast(player);
    enterProbingState(player, def, (anchor, currentLength) =>
      createBaseState(player, def, anchor, currentLength),
    );
    playSoundSafe(player, def.shotSoundId);
    return true;
  }

  const target = findShotTarget(player, def);
  if (!target) {
    if (startPendingRaycast(player, def)) {
      logUseDebug(player, "shot.startHold", `id=${def.id}`);
      return true;
    }
    logUseDebug(player, "shot.miss", `id=${def.id}`);
    return false;
  }

  logUseDebug(player, "shot.hit", `id=${def.id}`);
  playSoundSafe(player, def.shotSoundId);
  attachFromHit(player, def, target.hit, ctx);
  blockRightClickUntilRelease(player, def);
  return true;
}

/**
 * 長押し探索中に視点が合ったときの接続を試行します。
 */
export function tryAttachDuringHold(
  player: Player,
  def: HookshotDefinition,
  ctx: HookshotContext,
): boolean {
  if (def.shotType === "custom" && def.customShot) {
    const hit = def.customShot(player, ctx);
    if (hit) {
      logUseDebug(player, "holdAttach.custom", `id=${def.id}`);
      blockRightClickUntilRelease(player, def);
    }
    return hit;
  }

  const target = findShotTarget(player, def);
  if (!target) {
    return false;
  }

  logUseDebug(player, "holdAttach", `id=${def.id}`);
  playSoundSafe(player, def.shotSoundId);
  attachFromHit(player, def, target.hit, ctx);
  blockRightClickUntilRelease(player, def);
  return true;
}

function createBaseState(
  player: Player,
  def: HookshotDefinition,
  anchor: AnchorPosition,
  currentLength: number,
): HookshotState {
  return {
    hookshotId: def.id,
    slotIndex: player.selectedSlotIndex,
    anchor,
    currentLength,
    jumpConsumed: isInputButtonPressed(player, "Jump") || player.isJumping,
    sneakConsumed: isSneakButtonPressed(player),
  };
}

/**
 * レイキャストの衝突結果から新しい状態を作り、アンカーを確定します。
 */
export function attachFromHit(
  player: Player,
  def: HookshotDefinition,
  hit: BlockRaycastHit,
  ctx: HookshotContext,
): void {
  clearPendingRaycast(player);

  const state = createBaseState(
    player,
    def,
    { dimensionId: player.dimension.id, x: 0, y: 0, z: 0 },
    0,
  );
  if ("isAnchored" in state) {
    (state as AirProbingState).isAnchored = true;
  }

  applyHitAnchor(
    player,
    state,
    def,
    hit,
    player.getHeadLocation(),
    player.getViewDirection(),
    ctx,
  );
}

/**
 * レイキャスト衝突結果をフックショット状態に反映してアンカー確定処理を行います。
 */
export function applyHitAnchor(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
  hit: BlockRaycastHit,
  origin: Vector3,
  direction: Vector3,
  ctx: HookshotContext,
): void {
  const normal = getDirectionVector(hit.face);
  const anchor = calculateAnchorPosition(
    player.dimension.id,
    origin,
    direction,
    hit,
    normal,
  );
  const distance = Vector3Utils.distance(player.location, anchor);

  const initialVector = Vector3Utils.subtract(player.location, anchor);
  const initialDistance = Vector3Utils.magnitude(initialVector);
  const initialDirection =
    initialDistance >= PROJECTION_FALLBACK_DISTANCE
      ? Vector3Utils.scale(initialVector, 1 / initialDistance)
      : normal;

  state.anchor = anchor;
  state.normal = normal;
  state.currentLength = distance;

  if (def.airProbing) {
    const probingState = state as HookshotState & AirProbingState;
    probingState.isAnchored = true;
    probingState.probingDirection = undefined;
    probingState.isAutoExtending = false;
  }

  saveActiveState(player, state);

  if (def.onAttach) {
    def.onAttach(player, state, { initialDirection, distance }, ctx);
  }
  // onAttach の後に記録する（onAttach の中で読むと、今回を含まない記録が得られる）
  recordAirAttach(player, def.id);
  state.airUseRecorded = true;
  saveActiveState(player, state);

  const hitSound = def.hitSoundId ?? def.airProbing?.hitSoundId;
  playSoundSafe(player, hitSound);
}
