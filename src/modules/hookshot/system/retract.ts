import { Vector3Utils } from "@minecraft/math";
import { Player, system, Vector3 } from "@minecraft/server";
import { HookRenderManager, LineRenderer, WireStyle } from "../../render";
import {
  RETRACT_END_MIN_DISTANCE,
  RETRACT_START_MIN_DISTANCE,
} from "../constants";
import {
  AirProbingState,
  HookshotDefinition,
  HookshotState,
  RetractConfig,
  RetractState,
} from "../types";
import {
  deleteActiveState,
  playSoundSafe,
  saveActiveState,
} from "./active-state";

/**
 * continuous / step 設定に基づいて長さを1Tick分進め（または縮め）、必要な効果音を再生します。
 */
export function advanceTimedLength(
  player: Player,
  currentLength: number,
  targetLimit: number,
  direction: 1 | -1,
  lastTick: number | undefined,
  config: RetractConfig,
): { nextLength: number; nextLastTick: number } {
  const now = system.currentTick;
  let nextLength = currentLength;
  let nextLastTick = lastTick ?? now;

  const clampLength = (val: number) =>
    direction > 0 ? Math.min(val, targetLimit) : Math.max(val, targetLimit);

  if (config.mode === "continuous") {
    if (config.speed > 0) {
      nextLength = clampLength(currentLength + direction * config.speed);
      if (
        nextLength !== currentLength &&
        config.soundId &&
        (direction > 0 || nextLength > 0)
      ) {
        const interval = config.soundIntervalTicks;
        if (now - nextLastTick >= interval) {
          nextLastTick = now;
          playSoundSafe(player, config.soundId);
        }
      }
    } else if (direction < 0) {
      nextLength = targetLimit;
    }
  } else if (now - nextLastTick >= config.intervalTicks) {
    nextLastTick = now;
    nextLength = clampLength(currentLength + direction * config.stepLength);
    if (
      nextLength !== currentLength &&
      config.soundId &&
      (direction > 0 || nextLength > 0)
    ) {
      playSoundSafe(player, config.soundId);
    }
  }

  return { nextLength, nextLastTick };
}

/**
 * 格納開始時に使う格納設定を求めます。
 * ステップ式で定義が getRetractStepCount を持つ場合は、状態に応じたステップ数で上書きします。
 */
export function resolveRetractConfig(
  state: HookshotState,
  def: HookshotDefinition,
): RetractConfig {
  const retract = def.retract as RetractConfig;
  if (retract.mode !== "step" || !def.getRetractStepCount) return retract;
  const stepCount = def.getRetractStepCount(state);
  return stepCount !== undefined && stepCount > 0
    ? { ...retract, stepCount }
    : retract;
}

/**
 * 解除時の格納（縮める）アニメーション状態へ移行します。
 * 格納するほどの長さがなければ false を返します。
 */
export function startRetract(
  player: Player,
  state: HookshotState,
  retract: RetractConfig,
  wireStyle?: WireStyle,
): boolean {
  const probingState = state as HookshotState & AirProbingState;
  let retractDirection: Vector3;
  let retractLength: number;
  let initialRenderDist: number;

  if (probingState.isAnchored !== false) {
    const toAnchor = Vector3Utils.subtract(state.anchor, player.location);
    const dist = Vector3Utils.magnitude(toAnchor);
    if (dist <= RETRACT_START_MIN_DISTANCE) return false;
    retractDirection = Vector3Utils.scale(toAnchor, 1 / dist);
    retractLength = dist;
    initialRenderDist = Vector3Utils.magnitude(
      Vector3Utils.subtract(state.anchor, LineRenderer.getHandPosition(player)),
    );
  } else {
    retractLength = state.currentLength;
    if (retractLength <= RETRACT_START_MIN_DISTANCE) return false;
    retractDirection =
      probingState.probingDirection ?? player.getViewDirection();
    initialRenderDist = retractLength;
  }

  const retractThicknessScore =
    wireStyle && (wireStyle.ratioSpacing || wireStyle.ringRadiusScaling)
      ? LineRenderer.calculateThicknessScore(
          wireStyle,
          initialRenderDist,
          state.currentLength,
        )
      : undefined;

  const retractState: HookshotState & AirProbingState & RetractState = {
    ...state,
    isAnchored: false,
    isAutoExtending: false,
    isReelingIn: false,
    isRetracting: true,
    retractDirection,
    retractLength,
    retractStepLength:
      retract.mode === "step" && retract.stepCount
        ? retractLength / retract.stepCount
        : undefined,
    retractThicknessScore,
    lastRetractTick:
      retract.mode === "step"
        ? system.currentTick - retract.intervalTicks
        : system.currentTick,
  };

  saveActiveState(player, retractState);
  return true;
}

/**
 * 格納中（縮めるアニメーション）の毎Tick更新と描画を行います。
 */
export function updateRetractingState(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
): void {
  const retract = def.retract;
  if (!retract) {
    deleteActiveState(player);
    return;
  }

  const retractState = state as HookshotState & RetractState;
  const dir = retractState.retractDirection;
  if (!dir) {
    deleteActiveState(player);
    return;
  }

  const effectiveRetract: RetractConfig =
    retract.mode === "step" && retractState.retractStepLength !== undefined
      ? { ...retract, stepLength: retractState.retractStepLength }
      : retract;
  const { nextLength: currentLength, nextLastTick } = advanceTimedLength(
    player,
    retractState.retractLength ?? 0,
    0,
    -1,
    retractState.lastRetractTick,
    effectiveRetract,
  );
  retractState.lastRetractTick = nextLastTick;

  if (currentLength <= RETRACT_END_MIN_DISTANCE) {
    deleteActiveState(player);
    return;
  }

  retractState.retractLength = currentLength;
  saveActiveState(player, retractState);

  const head = player.getHeadLocation();
  const tip = Vector3Utils.add(head, Vector3Utils.scale(dir, currentLength));
  HookRenderManager.renderHookshot(
    player,
    tip,
    state.hookshotId,
    def.wireStyle,
    undefined,
    undefined,
    undefined,
    retractState.retractThicknessScore,
  );
}
