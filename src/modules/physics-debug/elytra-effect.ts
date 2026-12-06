import { CustomCommandRegistry, Player } from "@minecraft/server";

/**
 * エリトラ計測コマンド共通のステータス効果（浮遊・低速落下）管理ヘルパー。
 *
 * - `auto`（省略時）: コマンド実行時にプレイヤーへ既に付与されている浮遊・低速落下を自動検出して維持する
 * - `none`: 両方の効果を解除して計測する
 * - `lev1` / `lev2` / `lev5`: 指定レベルの浮遊を付与し、終了時に解除する
 * - `slow`: 低速落下を付与し、終了時に解除する
 * - `lev1_slow`: 浮遊 Lv1 + 低速落下を同時に付与し、終了時に解除する
 */

export const ELYTRA_EFFECT_ENUM = "various_hookshot_addon:elytra_effect";
export const ELYTRA_EFFECT_VALUES = [
  "auto",
  "none",
  "lev1",
  "lev2",
  "lev5",
  "slow",
  "lev1_slow",
] as const;
export type ElytraEffectPreset = (typeof ELYTRA_EFFECT_VALUES)[number];

let effectEnumRegistered = false;

/**
 * 複数コマンドから呼ばれても安全に 1 度だけ効果 Enum を登録します。
 */
export function registerElytraEffectEnum(registry: CustomCommandRegistry): void {
  if (effectEnumRegistered) return;
  effectEnumRegistered = true;
  registry.registerEnum(ELYTRA_EFFECT_ENUM, [...ELYTRA_EFFECT_VALUES]);
}

const EFFECT_DURATION_TICKS = 200;
const EFFECT_REFRESH_THRESHOLD = 60;

export interface ElytraEffectState {
  levitationLevel: number;
  slowFalling: boolean;
  hadLevitationBefore: boolean;
  hadSlowBefore: boolean;
  explicit: boolean;
}

function removeEffectSafe(player: Player, id: string): void {
  try {
    player.removeEffect(id);
  } catch {
    // 無視
  }
}

function ensureEffect(player: Player, id: string, amplifier: number): void {
  try {
    const cur = player.getEffect(id);
    // Bedrock の addEffect は高レベル効果を下位レベルで上書きできないため、レベル変更時は一度解除する
    if (cur && cur.amplifier !== amplifier) {
      removeEffectSafe(player, id);
    }
    if (!cur || cur.amplifier !== amplifier || cur.duration < EFFECT_REFRESH_THRESHOLD) {
      player.addEffect(id, EFFECT_DURATION_TICKS, {
        amplifier,
        showParticles: false,
      });
    }
  } catch {
    // 無視
  }
}

function parsePreset(preset?: string): ElytraEffectPreset {
  if (preset && (ELYTRA_EFFECT_VALUES as readonly string[]).includes(preset)) {
    return preset as ElytraEffectPreset;
  }
  return "auto";
}

/**
 * 計測開始時の効果設定を解決し、必要な付与・解除を反映します。
 */
export function resolveElytraEffectState(player: Player, presetParam?: string): ElytraEffectState {
  const preset = parsePreset(presetParam);
  const existingLev = player.getEffect("levitation");
  const existingSlow = player.getEffect("slow_falling");
  const hadLevitationBefore = existingLev !== undefined;
  const hadSlowBefore = existingSlow !== undefined;

  if (preset === "auto") {
    const state: ElytraEffectState = {
      levitationLevel: existingLev ? existingLev.amplifier + 1 : 0,
      slowFalling: hadSlowBefore,
      hadLevitationBefore,
      hadSlowBefore,
      explicit: false,
    };
    syncElytraEffects(player, state);
    return state;
  }

  let levitationLevel = 0;
  let slowFalling = false;
  switch (preset) {
    case "none":
      break;
    case "lev1":
      levitationLevel = 1;
      break;
    case "lev2":
      levitationLevel = 2;
      break;
    case "lev5":
      levitationLevel = 5;
      break;
    case "slow":
      slowFalling = true;
      break;
    case "lev1_slow":
      levitationLevel = 1;
      slowFalling = true;
      break;
  }

  if (levitationLevel === 0 && hadLevitationBefore) {
    removeEffectSafe(player, "levitation");
  }
  if (!slowFalling && hadSlowBefore) {
    removeEffectSafe(player, "slow_falling");
  }

  const state: ElytraEffectState = {
    levitationLevel,
    slowFalling,
    hadLevitationBefore,
    hadSlowBefore,
    explicit: true,
  };
  syncElytraEffects(player, state);
  return state;
}

/**
 * 計測中に効果時間切れやレベルずれが起きないよう維持します。
 */
export function syncElytraEffects(player: Player, state: ElytraEffectState): void {
  if (state.levitationLevel > 0) {
    ensureEffect(player, "levitation", state.levitationLevel - 1);
  }
  if (state.slowFalling) {
    ensureEffect(player, "slow_falling", 0);
  }
}

/**
 * 計測中に効果レベル・種類を切り替えるための状態を生成し、一度既存効果を全解除してから反映します。
 * 終了時は元の付与状態（hadBefore）に応じてクリーンアップできるよう元のフラグを引き継ぎます。
 */
export function switchElytraEffects(
  player: Player,
  baseState: ElytraEffectState,
  levitationLevel: number,
  slowFalling: boolean,
): ElytraEffectState {
  // 前タスクの効果が残らないよう必ず両方を一度解除してから再付与する
  removeEffectSafe(player, "levitation");
  removeEffectSafe(player, "slow_falling");
  const next: ElytraEffectState = {
    levitationLevel,
    slowFalling,
    hadLevitationBefore: baseState.hadLevitationBefore,
    hadSlowBefore: baseState.hadSlowBefore,
    explicit: true,
  };
  syncElytraEffects(player, next);
  return next;
}

/**
 * 現在のプレイヤーに付いている浮遊・低速落下が目標状態と厳密に一致しているか検証します。
 */
export function verifyElytraEffects(player: Player, state: ElytraEffectState): boolean {
  const lev = player.getEffect("levitation");
  const slow = player.getEffect("slow_falling");
  const levOk =
    state.levitationLevel <= 0
      ? lev === undefined
      : lev !== undefined && lev.amplifier === state.levitationLevel - 1;
  const slowOk = state.slowFalling ? slow !== undefined : slow === undefined;
  return levOk && slowOk;
}

/**
 * 計測終了時に、コマンドで一時付与した効果を解除します。
 * (`auto` で既存のものを引き継いだ場合はそのまま残します)
 */
export function cleanupElytraEffects(player: Player, state: ElytraEffectState): void {
  if (state.levitationLevel > 0 && (state.explicit || !state.hadLevitationBefore)) {
    removeEffectSafe(player, "levitation");
  }
  if (state.slowFalling && (state.explicit || !state.hadSlowBefore)) {
    removeEffectSafe(player, "slow_falling");
  }
}

/**
 * チャットログ用のエフェクト表記を返します（効果なしなら空文字）。
 */
export function formatElytraEffectTag(state: ElytraEffectState): string {
  const parts: string[] = [];
  if (state.levitationLevel > 0) parts.push(`lev${state.levitationLevel}`);
  if (state.slowFalling) parts.push("slow");
  return parts.length > 0 ? ` ${parts.join("+")}` : "";
}
