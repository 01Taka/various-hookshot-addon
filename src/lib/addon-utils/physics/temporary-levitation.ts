import type { Player } from "@minecraft/server";

export const DEFAULT_TEMPORARY_LEVITATION_TICKS = 6;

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
    } catch {}
  }

  clear(player: Player): void {
    const id = player.id;
    if (!this.activePlayers.has(id)) return;
    this.activePlayers.delete(id);
    try {
      player.removeEffect("levitation");
    } catch {}
  }

  forget(playerId: string): void {
    this.activePlayers.delete(playerId);
  }
}
