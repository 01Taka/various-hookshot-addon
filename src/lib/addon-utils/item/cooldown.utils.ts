import { Player } from "@minecraft/server";

/**
 * 指定カテゴリのアイテムクールダウン中かどうかを判定します。
 * 取得に失敗した場合はクールダウン中でないとみなします。
 *
 * @param player 対象のプレイヤー
 * @param category アイテムの minecraft:cooldown のカテゴリ
 * @returns 残りクールダウンが 0 より大きければ true
 */
export function getItemCooldownSafe(player: Player, category: string): number {
  try {
    return player.getItemCooldown(category);
  } catch {
    return 0;
  }
}

export function isItemOnCooldown(player: Player, category: string): boolean {
  return getItemCooldownSafe(player, category) > 0;
}

export const MAX_ITEM_COOLDOWN_TICKS = 32767;

/**
 * 指定カテゴリのアイテムクールダウンを開始します。失敗は無視します。
 * (@minecraft/server の仕様上 ticks は [0, 32767] にクランプします)
 *
 * @param player 対象のプレイヤー
 * @param category アイテムの minecraft:cooldown のカテゴリ
 * @param ticks クールダウンの長さ (ticks)
 */
export function startItemCooldownSafe(
  player: Player,
  category: string,
  ticks: number,
): void {
  try {
    const clamped = Math.max(
      0,
      Math.min(MAX_ITEM_COOLDOWN_TICKS, Math.floor(ticks)),
    );
    player.startItemCooldown(category, clamped);
  } catch {}
}
