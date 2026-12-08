import { Player, system } from "@minecraft/server";
import {
  getItemCooldownSafe,
  startItemCooldownSafe,
} from "../../../lib/addon-utils";
import { HookshotDefinition } from "../types";
import { canUseHookshot, getHookshotLockDurationTicks } from "./usage-gate";

/** 使用不可状態の視覚表示に用いる長いクールタイム (ticks = startItemCooldown 上限 32767) */
export const USAGE_LOCK_COOLDOWN_TICKS = 32767;
const USAGE_LOCK_REFRESH_THRESHOLD_TICKS = 1200;

interface LockedCooldownEntry {
  savedEndTick?: number;
  isFixedDuration: boolean;
  lastAppliedEndTick?: number;
}

const lockedCooldownsByPlayer = new Map<
  string,
  Map<string, LockedCooldownEntry>
>();

interface CategoryLockSummary {
  usable: boolean;
  lockDuration: number | undefined;
}

/**
 * 同じ cooldownCategory を共有する定義（例: rod と rod-tutorial）を1つに集約して
 * 使用可否とロック時間を判定します。1つでも使用不可ならカテゴリ全体をロック扱いとします。
 */
function summarizeByCooldownCategory(
  player: Player,
  definitions: Iterable<HookshotDefinition>,
): Map<string, CategoryLockSummary> {
  const byCategory = new Map<string, CategoryLockSummary>();
  for (const def of definitions) {
    const category = def.cooldownCategory;
    const defUsable = canUseHookshot(player, def);
    const prev = byCategory.get(category);

    if (defUsable) {
      if (!prev) {
        byCategory.set(category, { usable: true, lockDuration: undefined });
      }
      continue;
    }

    const defDuration = getHookshotLockDurationTicks(player, def);
    if (!prev || prev.usable) {
      byCategory.set(category, { usable: false, lockDuration: defDuration });
    } else if (prev.lockDuration !== undefined && defDuration !== undefined) {
      prev.lockDuration = Math.max(prev.lockDuration, defDuration);
    } else {
      prev.lockDuration = undefined;
    }
  }
  return byCategory;
}

/**
 * usage-gate の判定結果とアイテムクールタイム表示を同期します。
 * 使用不可になったフックショットには長いクールタイムを付与し、
 * 使用可能へ戻った瞬間に 0（本来の残り時間があれば復元）で上書きします。
 */
export function syncUsageCooldowns(
  player: Player,
  definitions: Iterable<HookshotDefinition>,
): void {
  if (!player.isValid) return;

  const now = system.currentTick;
  let playerLocks = lockedCooldownsByPlayer.get(player.id);
  const categories = summarizeByCooldownCategory(player, definitions);

  for (const [category, { usable, lockDuration }] of categories) {
    const existing = playerLocks?.get(category);

    if (!usable) {
      const isFixedDuration = lockDuration !== undefined;
      const targetTicks = lockDuration ?? USAGE_LOCK_COOLDOWN_TICKS;

      if (!existing) {
        const remaining = getItemCooldownSafe(player, category);
        const savedEndTick = remaining > 0 ? now + remaining : undefined;
        if (!playerLocks) {
          playerLocks = new Map();
          lockedCooldownsByPlayer.set(player.id, playerLocks);
        }
        const appliedTicks = Math.max(remaining, targetTicks);
        playerLocks.set(category, {
          savedEndTick,
          isFixedDuration,
          lastAppliedEndTick: now + appliedTicks,
        });
        startItemCooldownSafe(player, category, appliedTicks);
      } else if (isFixedDuration) {
        const desiredEndTick = now + targetTicks;
        const lastEndTick = existing.lastAppliedEndTick;
        // 本来の残りクールタイムの方が長い場合を除き、ロック終了予定が大きく変化した時だけ 1 回セットする
        const hasLongerOriginal =
          existing.savedEndTick !== undefined &&
          existing.savedEndTick > desiredEndTick &&
          existing.isFixedDuration;
        if (
          !hasLongerOriginal &&
          (!existing.isFixedDuration ||
            lastEndTick === undefined ||
            Math.abs(desiredEndTick - lastEndTick) > 2)
        ) {
          existing.isFixedDuration = true;
          existing.lastAppliedEndTick = desiredEndTick;
          startItemCooldownSafe(player, category, targetTicks);
        }
      } else {
        if (existing.isFixedDuration) {
          existing.isFixedDuration = false;
          existing.lastAppliedEndTick = now + USAGE_LOCK_COOLDOWN_TICKS;
          startItemCooldownSafe(player, category, USAGE_LOCK_COOLDOWN_TICKS);
        } else {
          const currentRemaining = getItemCooldownSafe(player, category);
          if (currentRemaining < USAGE_LOCK_REFRESH_THRESHOLD_TICKS) {
            existing.lastAppliedEndTick = now + USAGE_LOCK_COOLDOWN_TICKS;
            startItemCooldownSafe(player, category, USAGE_LOCK_COOLDOWN_TICKS);
          }
        }
      }
    } else if (existing) {
      playerLocks!.delete(category);
      const restoreTicks =
        existing.savedEndTick !== undefined
          ? Math.max(0, existing.savedEndTick - now)
          : 0;
      startItemCooldownSafe(player, category, restoreTicks);
    }
  }

  if (playerLocks && playerLocks.size === 0) {
    lockedCooldownsByPlayer.delete(player.id);
  }
}

/**
 * フックショット固有のクールタイムを開始します。
 * 現在使用不可ロック中の場合はロック表示を壊さず、復帰後の終了 tick として記録します。
 */
export function applyManagedCooldown(
  player: Player,
  def: HookshotDefinition,
  ticks: number,
): void {
  const existing = lockedCooldownsByPlayer
    .get(player.id)
    ?.get(def.cooldownCategory);
  if (existing) {
    const nextEndTick = system.currentTick + ticks;
    existing.savedEndTick = Math.max(existing.savedEndTick ?? 0, nextEndTick);
    return;
  }
  startItemCooldownSafe(player, def.cooldownCategory, ticks);
}

/**
 * プレイヤーのロック用クールタイムをすべて 0 に戻して解除します（死亡時など）。
 */
export function clearUsageCooldownLocks(
  player: Player,
  definitions: Iterable<HookshotDefinition>,
): void {
  const playerLocks = lockedCooldownsByPlayer.get(player.id);
  if (!playerLocks) return;
  for (const def of definitions) {
    if (playerLocks.delete(def.cooldownCategory)) {
      startItemCooldownSafe(player, def.cooldownCategory, 0);
    }
  }
  lockedCooldownsByPlayer.delete(player.id);
}

/**
 * プレイヤー退出時にロック管理テーブルを破棄します。
 */
export function cleanupPlayerUsageCooldowns(playerId: string): void {
  lockedCooldownsByPlayer.delete(playerId);
}
