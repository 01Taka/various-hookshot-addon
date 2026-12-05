import { Player, system } from "@minecraft/server";
import {
  EPSILON,
  getInwardRadialSpeed,
  HookshotDefinition,
  HookshotState,
  HookshotSystem,
  PoleSnapConfig,
} from "../hookshot";

const PEAK_HOLD_TICKS = 20;

interface PeakEntry {
  ratio: number;
  remaining: number;
  lastTick: number;
  wasAnchored: boolean;
}

const peakMap = new Map<string, PeakEntry>();

function getSnapConfig(def: HookshotDefinition): PoleSnapConfig | null {
  if (!("snap" in def)) return null;
  const candidate = (def as { snap?: PoleSnapConfig }).snap;
  return candidate && typeof candidate.radialSpeedThreshold === "number"
    ? candidate
    : null;
}

function getHeldRatio(
  player: Player,
  state: HookshotState,
  config: PoleSnapConfig,
  isAnchored: boolean,
): number {
  const speed = getInwardRadialSpeed(
    player,
    state.anchor,
    config.horizontalWeight,
    config.verticalWeight,
  );
  const currentRatio = speed / Math.max(EPSILON, config.radialSpeedThreshold);
  const tick = system.currentTick;
  const entry = peakMap.get(player.id);

  // 構え→着弾へ切り替わった瞬間（刺さった瞬間）はタイマーをリセットする
  if (!entry || (!entry.wasAnchored && isAnchored)) {
    peakMap.set(player.id, {
      ratio: currentRatio,
      remaining: PEAK_HOLD_TICKS,
      lastTick: tick,
      wasAnchored: isAnchored,
    });
    return currentRatio;
  }

  entry.wasAnchored = isAnchored;
  if (entry.lastTick === tick) {
    return Math.max(entry.ratio, currentRatio);
  }
  entry.lastTick = tick;

  if (currentRatio >= entry.ratio || entry.remaining <= 0) {
    entry.ratio = currentRatio;
    entry.remaining = PEAK_HOLD_TICKS;
    return currentRatio;
  }

  entry.remaining -= 1;
  return entry.ratio;
}

/**
 * フックが非アクティブになったときに HUD 負荷率の保持状態を破棄します。
 */
export function clearPoleStressHud(player: Player): void {
  peakMap.delete(player.id);
}

/**
 * `snap` 設定を持つフック（rod / bamboo）であれば、負荷率テキストを末尾に付与します。
 */
export function appendPoleStressHud(
  player: Player,
  def: HookshotDefinition,
  state: HookshotState,
  baseText: string,
): string {
  const config = getSnapConfig(def);
  if (!config) {
    peakMap.delete(player.id);
    return baseText;
  }

  const isAnchored = HookshotSystem.isStateAnchored(state);
  const ratio = getHeldRatio(player, state, config, isAnchored);
  const pct = Math.round(ratio * 100);
  const warnRatio = config.stressWarning?.minRatio ?? 0.5;
  const color = ratio >= 1.0 ? "§c" : ratio >= warnRatio ? "§e" : "§7";
  return `${baseText} | ${color}負荷 ${pct}%§r`;
}
