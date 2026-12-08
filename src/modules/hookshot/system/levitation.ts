import { Vector3Utils } from "@minecraft/math";
import { Player } from "@minecraft/server";
import { motionSystem, TemporaryLevitationManager } from "../../../core";
import { BaseHookshotDefinition, BaseHookshotState } from "../types";
import { isStateAnchored } from "./active-state";

const DEFAULT_LOW_SPEED_THRESHOLD = 0.25;

const hookshotLevitationManager = new TemporaryLevitationManager();

/**
 * フックショット定義の levitation 設定に基づいて、毎 tick の浮遊付与または解除を行います。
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
    hookshotLevitationManager.clear(player);
    return;
  }

  if (config.shouldApply && !config.shouldApply(player, state)) {
    hookshotLevitationManager.clear(player);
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

  if (!shouldApply) {
    hookshotLevitationManager.clear(player);
    return;
  }

  const durationTicks = config.duration === "noIcon" ? 1 : 6;
  hookshotLevitationManager.apply(player, { durationTicks });
}

/**
 * フックショット解除時・死亡時に汎用浮遊エフェクトを解除します。
 */
export function clearHookshotLevitation(player: Player): void {
  hookshotLevitationManager.clear(player);
}
