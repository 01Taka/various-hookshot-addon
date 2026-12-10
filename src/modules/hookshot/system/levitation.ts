import { Vector3Utils } from "@minecraft/math";
import { Player } from "@minecraft/server";
import { motionSystem, TemporaryLevitationManager } from "../../../core";
import { BaseHookshotDefinition, BaseHookshotState } from "../types";
import { isStateAnchored } from "./active-state";

const DEFAULT_LOW_SPEED_THRESHOLD = 0.25;
/** 速度・安定条件を満たしてから浮遊を解除するまでの猶予時間 (ticks: 60 = 3秒) */
export const LEVITATION_RELEASE_DELAY_TICKS = 60;

const hookshotLevitationManager = new TemporaryLevitationManager();
const activeLevitationPlayers = new Set<string>();
const stableTicksByPlayer = new Map<string, number>();

/**
 * フックショット定義の levitation 設定に基づいて、毎 tick の浮遊付与または解除を行います。
 * 付与時は即座に付与し、解除時は速度・安定条件を releaseDelayTicks（既定 3秒）連続で満たしてから解除します。
 */
export function updateHookshotLevitation(
  player: Player,
  state: BaseHookshotState,
  def: BaseHookshotDefinition,
): void {
  const config = def.levitation;
  if (
    !config ||
    config.mode === "none" ||
    !isStateAnchored(state) ||
    player.isOnGround ||
    player.isInWater
  ) {
    clearHookshotLevitation(player);
    return;
  }

  if (config.shouldApply && !config.shouldApply(player, state)) {
    clearHookshotLevitation(player);
    return;
  }

  let shouldApply = false;
  switch (config.mode) {
    case "always":
      shouldApply = true;
      break;
    case "whenLaggy":
      shouldApply = motionSystem.getLagLevel(player) > 0;
      break;
    case "lowSpeedWhenLaggy": {
      if (motionSystem.getLagLevel(player) > 0) {
        const maxSpeed = config.maxSpeed ?? DEFAULT_LOW_SPEED_THRESHOLD;
        const speed = Vector3Utils.magnitude(player.getVelocity());
        shouldApply = speed <= maxSpeed;
      }
      break;
    }
  }

  const playerId = player.id;
  if (!shouldApply) {
    if (!activeLevitationPlayers.has(playerId)) {
      return;
    }
    const releaseDelayTicks =
      config.releaseDelayTicks ?? LEVITATION_RELEASE_DELAY_TICKS;
    const stableTicks = (stableTicksByPlayer.get(playerId) ?? 0) + 1;
    if (stableTicks >= releaseDelayTicks) {
      clearHookshotLevitation(player);
      return;
    }
    stableTicksByPlayer.set(playerId, stableTicks);
  } else {
    activeLevitationPlayers.add(playerId);
    stableTicksByPlayer.set(playerId, 0);
  }

  const durationTicks = config.duration === "noIcon" ? 1 : 6;
  hookshotLevitationManager.apply(player, { durationTicks });
}

/**
 * フックショット解除時・死亡時に汎用浮遊エフェクトを解除します。
 */
export function clearHookshotLevitation(player: Player): void {
  activeLevitationPlayers.delete(player.id);
  stableTicksByPlayer.delete(player.id);
  hookshotLevitationManager.clear(player);
}
