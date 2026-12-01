import { Vector3Utils } from "@minecraft/math";
import { Player, system } from "@minecraft/server";
import {
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../lib/addon-utils";
import {
  ContinuousReelState,
  HookshotContext,
  HookshotDefinition,
  HookshotState,
  ReelConfig,
  ReelMode,
  StepReelState,
} from "../types";
import {
  isStateAnchored,
  isStateAutoExtending,
  playSoundSafe,
  saveActiveState,
} from "./active-state";

/**
 * キー入力に応じたロープの伸縮処理を実行します。
 */
export function handleReelInput(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
  ctx: HookshotContext,
): ReelMode | null {
  if (!player.isValid || !def.reel) return null;

  let jumpPressed = false;
  let sneakPressed = false;
  try {
    jumpPressed =
      isInputButtonPressed(player, "Jump") || player.isJumping;
    sneakPressed = isSneakButtonPressed(player);
  } catch {
    return null;
  }

  let stateDirty = false;

  if (!jumpPressed && state.jumpConsumed) {
    state.jumpConsumed = false;
    stateDirty = true;
  }
  if (!sneakPressed && state.sneakConsumed) {
    state.sneakConsumed = false;
    stateDirty = true;
  }

  if (
    isStateAutoExtending(state) ||
    (def.canHandleReelInput && !def.canHandleReelInput(player, state))
  ) {
    if (stateDirty) {
      saveActiveState(player, state);
    }
    return null;
  }

  // 入力の解釈はフック側で調整できる（例: elastic のチャージ＆リリース）
  const adjusted = def.adjustReelInput?.(player, state, {
    jumpPressed,
    sneakPressed,
  });
  const effectiveJumpPressed = adjusted?.jumpPressed ?? jumpPressed;
  const effectiveSneakPressed = adjusted?.sneakPressed ?? sneakPressed;
  const keepReelingIn = !!adjusted?.keepReelingIn;

  if (effectiveJumpPressed && effectiveSneakPressed) {
    if (!keepReelingIn && state.isReelingIn) {
      state.isReelingIn = false;
      stateDirty = true;
    }
    if (resetStepReelState(state)) {
      stateDirty = true;
    }
    if (stateDirty) {
      saveActiveState(player, state);
    }
    return null;
  }

  const baseMode = def.reelMode ?? "shorten";
  const reverseMode = baseMode === "extend" ? "shorten" : "extend";

  if (effectiveSneakPressed) {
    if (!keepReelingIn && state.isReelingIn) {
      state.isReelingIn = false;
      stateDirty = true;
    }
    const isInitial = !state.sneakConsumed;
    if (isInitial) {
      state.sneakConsumed = true;
      stateDirty = true;
    }
    handleDirectionalReel(
      player,
      state,
      def,
      ctx,
      reverseMode,
      isInitial,
      stateDirty,
    );
    return reverseMode;
  }

  if (effectiveJumpPressed) {
    const blockedByHook =
      def.isReelBlocked?.(player, state, baseMode, ctx) ?? false;
    if (
      blockedByHook ||
      isReelBlockedByLengthDiff(player, state, def, baseMode)
    ) {
      if (state.isReelingIn) {
        state.isReelingIn = false;
        stateDirty = true;
      }
      if (resetStepReelState(state)) {
        stateDirty = true;
      }
      if (stateDirty) {
        saveActiveState(player, state);
      }
      return null;
    }
    if (baseMode === "shorten" && !state.isReelingIn) {
      state.isReelingIn = true;
      stateDirty = true;
    }
    const isInitial = !state.jumpConsumed;
    if (isInitial) {
      state.jumpConsumed = true;
      stateDirty = true;
    }
    handleDirectionalReel(
      player,
      state,
      def,
      ctx,
      baseMode,
      isInitial,
      stateDirty,
    );
    return baseMode;
  }

  if (state.isReelingIn) {
    state.isReelingIn = false;
    stateDirty = true;
  }
  if (resetStepReelState(state)) {
    stateDirty = true;
  }

  if (stateDirty) {
    saveActiveState(player, state);
  }
  return null;
}

function isReelBlockedByLengthDiff(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
  mode: ReelMode,
): boolean {
  const limit = def.reelLengthDiffLimit;
  if (!limit || !isStateAnchored(state)) {
    return false;
  }
  const distance = Vector3Utils.distance(player.location, state.anchor);
  if (mode === "shorten" && limit.outward !== undefined) {
    return distance - state.currentLength >= limit.outward;
  }
  if (mode === "extend" && limit.inward !== undefined) {
    return state.currentLength - distance >= limit.inward;
  }
  return false;
}

function resetStepReelState(state: HookshotState): boolean {
  const stepState = state as HookshotState & StepReelState;
  if (
    stepState.currentStepIntervalTicks === undefined &&
    stepState.lastStepMode === undefined
  ) {
    return false;
  }
  stepState.currentStepIntervalTicks = undefined;
  stepState.lastStepMode = undefined;
  return true;
}

function handleDirectionalReel(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
  ctx: HookshotContext,
  mode: ReelMode,
  isInitial: boolean,
  forceSave: boolean,
): void {
  if (isStateAutoExtending(state)) {
    if (forceSave) {
      saveActiveState(player, state);
    }
    return;
  }

  reel(player, state, def, ctx, mode, isInitial, forceSave);
}

/**
 * ロープの長さ変更処理（短縮または伸長）
 */
function reel(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
  ctx: HookshotContext,
  mode: ReelMode,
  isInitial = false,
  forceSave = false,
): void {
  const reelConfig = def.reel;
  if (!reelConfig) return;

  if (reelConfig.mode === "step") {
    reelByStep(player, state, def, ctx, reelConfig, mode, isInitial, forceSave);
    return;
  }

  const configuredInitial =
    typeof reelConfig.initialDelta === "object"
      ? mode === "extend"
        ? reelConfig.initialDelta.extend
        : reelConfig.initialDelta.shorten
      : reelConfig.initialDelta;

  const initialStep = isInitial ? (configuredInitial ?? 0) : 0;
  const configuredSpeed =
    typeof reelConfig.speed === "object"
      ? mode === "extend"
        ? reelConfig.speed.extend
        : reelConfig.speed.shorten
      : reelConfig.speed;

  let baseSpeed = configuredSpeed;
  if (def.modifyReelSpeed) {
    baseSpeed = def.modifyReelSpeed(player, state, mode, baseSpeed, isInitial);
  }

  const delta = baseSpeed + initialStep;

  let continuousSoundId: string | undefined;
  if (reelConfig.soundId) {
    const interval = reelConfig.soundIntervalTicks;
    const lastSoundTick = (state as ContinuousReelState)
      .lastContinuousReelSoundTick;
    if (
      isInitial ||
      lastSoundTick === undefined ||
      system.currentTick - lastSoundTick >= interval
    ) {
      continuousSoundId = reelConfig.soundId;
    }
  }

  applyLengthDelta(
    player,
    state,
    def,
    ctx,
    mode,
    delta,
    forceSave,
    continuousSoundId,
  );
}

/**
 * ステップ式（一定ブロック数＋長押し加速）の伸縮処理
 */
function reelByStep(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
  ctx: HookshotContext,
  stepConfig: Extract<ReelConfig, { mode: "step" }>,
  mode: ReelMode,
  isInitial: boolean,
  forceSave: boolean,
): void {
  const stepState = state as HookshotState & StepReelState;
  const now = system.currentTick;
  const isNewDirectionOrTap = isInitial || stepState.lastStepMode !== mode;

  if (isNewDirectionOrTap) {
    stepState.lastStepReelTick = now;
    stepState.currentStepIntervalTicks = stepConfig.initialIntervalTicks;
    stepState.lastStepMode = mode;
    applyLengthDelta(
      player,
      state,
      def,
      ctx,
      mode,
      stepConfig.stepLength,
      true,
      stepConfig.soundId,
    );
    return;
  }

  const lastTick = stepState.lastStepReelTick ?? now;
  const currentInterval =
    stepState.currentStepIntervalTicks ?? stepConfig.initialIntervalTicks;

  if (now - lastTick < currentInterval) {
    if (forceSave) {
      saveActiveState(player, state);
    }
    return;
  }

  stepState.lastStepReelTick = now;
  stepState.currentStepIntervalTicks = Math.max(
    stepConfig.minIntervalTicks,
    currentInterval - stepConfig.intervalDecayTicks,
  );
  applyLengthDelta(
    player,
    state,
    def,
    ctx,
    mode,
    stepConfig.stepLength,
    true,
    stepConfig.soundId,
  );
}

function applyLengthDelta(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
  ctx: HookshotContext,
  mode: ReelMode,
  delta: number,
  forceSave: boolean,
  soundId?: string,
): void {
  if (def.customApplyLengthDelta) {
    const changed = def.customApplyLengthDelta(
      player,
      state,
      mode,
      delta,
      forceSave,
      soundId,
      ctx,
    );
    if (changed && soundId) {
      (state as ContinuousReelState).lastContinuousReelSoundTick =
        system.currentTick;
      playSoundSafe(player, soundId);
    }
    if (changed || forceSave) {
      saveActiveState(player, state);
    }
    return;
  }

  const prevLength = state.currentLength;
  const minLength = def.minRopeLength ?? 0;
  const maxLength = def.maxDistance;
  let nextLength =
    mode === "extend"
      ? Math.min(prevLength + delta, maxLength)
      : Math.max(prevLength - delta, minLength);

  const diffLimit = def.reelLengthDiffLimit;
  if (diffLimit && isStateAnchored(state)) {
    const distance = Vector3Utils.distance(player.location, state.anchor);
    if (mode === "extend" && diffLimit.inward !== undefined) {
      const maxAllowedByDiff = distance + diffLimit.inward;
      nextLength =
        prevLength >= maxAllowedByDiff
          ? prevLength
          : Math.min(nextLength, maxAllowedByDiff);
    } else if (mode === "shorten" && diffLimit.outward !== undefined) {
      const minAllowedByDiff = distance - diffLimit.outward;
      nextLength =
        prevLength <= minAllowedByDiff
          ? prevLength
          : Math.max(nextLength, minAllowedByDiff);
    }
  }

  const changed = prevLength !== nextLength;
  if (changed) {
    state.currentLength = nextLength;
    def.onLengthChanged?.(player, state, mode, prevLength, nextLength);
    if (soundId) {
      (state as ContinuousReelState).lastContinuousReelSoundTick =
        system.currentTick;
      playSoundSafe(player, soundId);
    }
  }
  if (changed || forceSave) {
    saveActiveState(player, state);
  }
}
