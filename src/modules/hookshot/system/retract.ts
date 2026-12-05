import { Vector3Utils } from "@minecraft/math";
import { Player, system, Vector3 } from "@minecraft/server";
import { HookRenderManager, LineRenderer, WireStyle } from "../../../core/render";
import {
  RETRACT_END_MIN_DISTANCE,
  RETRACT_START_MIN_DISTANCE,
} from "../constants";
import {
  AirProbingState,
  HookshotDefinition,
  HookshotId,
  HookshotState,
  RetractConfig,
  RetractEffectData,
} from "../types";
import { playSoundSafe } from "./active-state";
import { registerAfterEffect, startAfterEffect } from "./after-effect";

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

/** 格納アニメーションの余韻エフェクトID */
export const RETRACT_EFFECT_ID = "core.retract";

/**
 * 格納アニメーションを余韻エフェクトとして登録します。
 * 格納中はフックショットを撃てない。ディメンション移動・死亡で終わる。
 */
export function registerRetractEffect(
  getDefinition: (id: HookshotId) => HookshotDefinition | undefined,
): void {
  registerAfterEffect<RetractEffectData>({
    id: RETRACT_EFFECT_ID,
    hookshotId: "core",
    onTick: (player, data) => {
      const def = getDefinition(data.hookshotId);
      return !!def && updateRetract(player, data, def);
    },
    render: (player, data) => {
      const def = getDefinition(data.hookshotId);
      if (def) renderRetract(player, data, def);
    },
    endOn: { dimension: true },
    blocksUse: () => true,
    onDuplicate: "replace",
  });
}

/**
 * 解除時の格納（縮める）アニメーションを開始します。
 * 格納するほどの長さがなければ開始せず false を返します。
 */
export function startRetract(
  player: Player,
  state: HookshotState,
  retract: RetractConfig,
  wireStyle?: WireStyle,
): boolean {
  const probingState = state as HookshotState & AirProbingState;
  let direction: Vector3;
  let length: number;
  let initialRenderDist: number;

  if (probingState.isAnchored !== false) {
    const toAnchor = Vector3Utils.subtract(state.anchor, player.location);
    const dist = Vector3Utils.magnitude(toAnchor);
    if (dist <= RETRACT_START_MIN_DISTANCE) return false;
    direction = Vector3Utils.scale(toAnchor, 1 / dist);
    length = dist;
    initialRenderDist = Vector3Utils.magnitude(
      Vector3Utils.subtract(state.anchor, LineRenderer.getHandPosition(player)),
    );
  } else {
    length = state.currentLength;
    if (length <= RETRACT_START_MIN_DISTANCE) return false;
    direction = probingState.probingDirection ?? player.getViewDirection();
    initialRenderDist = length;
  }

  const thicknessScore =
    wireStyle && (wireStyle.ratioSpacing || wireStyle.ringRadiusScaling)
      ? LineRenderer.calculateThicknessScore(
          wireStyle,
          initialRenderDist,
          state.currentLength,
        )
      : undefined;

  return startAfterEffect<RetractEffectData>(player, RETRACT_EFFECT_ID, {
    hookshotId: state.hookshotId,
    direction,
    length,
    stepLength:
      retract.mode === "step" && retract.stepCount
        ? length / retract.stepCount
        : undefined,
    thicknessScore,
    lastTick:
      retract.mode === "step"
        ? system.currentTick - retract.intervalTicks
        : system.currentTick,
  });
}

/**
 * 格納中（縮めるアニメーション）の毎Tick更新。縮めきったら false を返します。
 */
function updateRetract(
  player: Player,
  data: RetractEffectData,
  def: HookshotDefinition,
): boolean {
  const retract = def.retract;
  if (!retract) return false;

  const effectiveRetract: RetractConfig =
    retract.mode === "step" && data.stepLength !== undefined
      ? { ...retract, stepLength: data.stepLength }
      : retract;
  const { nextLength, nextLastTick } = advanceTimedLength(
    player,
    data.length,
    0,
    -1,
    data.lastTick,
    effectiveRetract,
  );
  data.lastTick = nextLastTick;

  if (nextLength <= RETRACT_END_MIN_DISTANCE) return false;
  data.length = nextLength;
  return true;
}

function renderRetract(
  player: Player,
  data: RetractEffectData,
  def: HookshotDefinition,
): void {
  const head = player.getHeadLocation();
  const tip = Vector3Utils.add(
    head,
    Vector3Utils.scale(data.direction, data.length),
  );
  HookRenderManager.renderHookshot(
    player,
    tip,
    data.hookshotId,
    def.wireStyle,
    undefined,
    undefined,
    undefined,
    data.thicknessScore,
  );
}
