import { Player, system } from "@minecraft/server";

const enabledPlayerIds = new Set<string>();

export function isUseDebugEnabled(player: Player): boolean {
  return enabledPlayerIds.has(player.id);
}

export function toggleUseDebug(player: Player): boolean {
  if (enabledPlayerIds.has(player.id)) {
    enabledPlayerIds.delete(player.id);
    return false;
  }
  enabledPlayerIds.add(player.id);
  return true;
}

export function clearUseDebug(playerId: string): void {
  enabledPlayerIds.delete(playerId);
}

export function logUseDebug(
  player: Player,
  event: string,
  detail?: string,
): void {
  if (!enabledPlayerIds.has(player.id) || !player.isValid) return;
  try {
    const suffix = detail ? ` §f${detail}` : "";
    player.sendMessage(
      `§7[UseDbg t=${system.currentTick}] §e${event}${suffix}`,
    );
  } catch {}
}
