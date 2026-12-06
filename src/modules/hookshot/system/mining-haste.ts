import { Player } from "@minecraft/server";

export const DEFAULT_MINING_HASTE_AMPLIFIER = 3;
export const DEFAULT_MINING_HASTE_DURATION_TICKS = 3;

/**
 * 空中で採掘速度が 1/5 に低下するバニラ仕様を補うため、非接地時のみ採掘速度上昇を付与します。
 * 接地したら付け直しをやめ、効果は自然に切れます（他の採掘速度上昇を消さないため removeEffect は使わない）。
 */
export function refreshMiningHaste(
  player: Player,
  amplifier = DEFAULT_MINING_HASTE_AMPLIFIER,
  durationTicks = DEFAULT_MINING_HASTE_DURATION_TICKS,
): void {
  if (!player.isValid || player.isOnGround) return;
  try {
    player.addEffect("haste", durationTicks, {
      amplifier,
      showParticles: false,
    });
  } catch {}
}
