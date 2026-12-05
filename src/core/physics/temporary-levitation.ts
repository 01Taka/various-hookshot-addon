import { system, type Player } from "@minecraft/server";

export const DEFAULT_TEMPORARY_LEVITATION_TICKS = 6;

export type SystemTrackedEffect = "levitation" | "slow_falling";

interface SystemEffectEntry {
  expiresTick: number;
  level: number;
}

const systemEffects = new Map<string, Partial<Record<SystemTrackedEffect, SystemEffectEntry>>>();

/**
 * システムが付与したエフェクト（浮遊・低速落下）を記録します。
 * MotionSystem が外部付与とシステム付与を区別するために使用します。
 */
export function markSystemEffect(
  playerId: string,
  effect: SystemTrackedEffect,
  durationTicks: number,
  amplifier = 0,
): void {
  const ticks = Math.max(1, Math.floor(durationTicks));
  const expiresTick = system.currentTick + ticks;
  const level = amplifier + 1;
  let record = systemEffects.get(playerId);
  if (!record) {
    record = {};
    systemEffects.set(playerId, record);
  }
  const prev = record[effect];
  record[effect] = {
    expiresTick: prev ? Math.max(prev.expiresTick, expiresTick) : expiresTick,
    level,
  };
}

/**
 * システムが付与したエフェクトの記録を削除します。
 */
export function clearSystemEffect(playerId: string, effect: SystemTrackedEffect): void {
  const record = systemEffects.get(playerId);
  if (!record) return;
  delete record[effect];
  if (!record.levitation && !record.slow_falling) {
    systemEffects.delete(playerId);
  }
}

/**
 * 現在有効なシステム付与エフェクトのレベル（amplifier + 1）を返します。無効なら 0。
 */
export function getSystemEffectLevel(playerId: string, effect: SystemTrackedEffect): number {
  const record = systemEffects.get(playerId);
  const entry = record?.[effect];
  if (!entry) return 0;
  if (system.currentTick >= entry.expiresTick) {
    clearSystemEffect(playerId, effect);
    return 0;
  }
  return entry.level;
}

export interface TemporaryLevitationOptions {
  /** 1 tick ごとに付与する持続時間（tick）。既定は 6（アイコン点滅・抜け防止。終了時は removeEffect で即解除） */
  durationTicks?: number;
}

/**
 * 制御中のプレイヤーに一時的な浮遊 I（amplifier: 0、粒子非表示）を安全に付与・解除する管理クラス。
 * - 元から付いていた外部の浮遊（シュルカー等）は上書き・削除しない。
 * - 自分が付与したプレイヤーだけを記録し、clear() で即座に removeEffect("levitation") する。
 */
export class TemporaryLevitationManager {
  private readonly activePlayers = new Set<string>();

  apply(player: Player, options?: TemporaryLevitationOptions): void {
    const id = player.id;
    if (!this.activePlayers.has(id)) {
      try {
        if (player.getEffect("levitation") !== undefined) return;
      } catch {
        return;
      }
    }
    const durationTicks = Math.max(
      1,
      Math.floor(options?.durationTicks ?? DEFAULT_TEMPORARY_LEVITATION_TICKS),
    );
    try {
      player.addEffect("levitation", durationTicks, {
        amplifier: 0,
        showParticles: false,
      });
      this.activePlayers.add(id);
      markSystemEffect(id, "levitation", durationTicks, 0);
    } catch {}
  }

  clear(player: Player): void {
    const id = player.id;
    if (!this.activePlayers.has(id)) return;
    this.activePlayers.delete(id);
    clearSystemEffect(id, "levitation");
    try {
      player.removeEffect("levitation");
    } catch {}
  }

  forget(playerId: string): void {
    this.activePlayers.delete(playerId);
    clearSystemEffect(playerId, "levitation");
  }
}

/**
 * 低速落下を1tick付与して、落下ダメージの蓄積をリセットします。
 */
export function resetFallDistance(
  player: Player,
  options: { amplifier?: number; showParticles?: boolean } = {},
): void {
  const amplifier = options.amplifier ?? 0;
  try {
    player.addEffect("slow_falling", 1, {
      amplifier,
      showParticles: options.showParticles ?? false,
    });
    markSystemEffect(player.id, "slow_falling", 1, amplifier);
  } catch {}
}
