/** 滑空中の W 加速の有効／無効を切り替える連続 tick 数（ヒステリシス） */
export const GLIDE_BOOST_HYSTERESIS_TICKS = 10;

/** W キーでの視線方向加速量（空中ダッシュ入力 0.02 × 0.98 × 1.3 と同じ） */
export const GLIDE_BOOST_IMPULSE = 0.02 * 0.98 * 1.3;

export interface GlideBoostState {
  active: boolean;
  tautStreak: number;
  slackStreak: number;
}

export function createGlideBoostState(): GlideBoostState {
  return { active: false, tautStreak: 0, slackStreak: 0 };
}

/**
 * 10 tick 連続影響で有効・10 tick 連続非影響で無効のヒステリシス状態を 1 tick 進めます。
 * 非滑空中は即座にリセットします。
 */
export function stepGlideBoostState(
  state: GlideBoostState,
  influencing: boolean,
  isGliding: boolean,
): boolean {
  if (!isGliding) {
    state.active = false;
    state.tautStreak = 0;
    state.slackStreak = 0;
    return false;
  }
  if (influencing) {
    state.slackStreak = 0;
    if (!state.active) {
      state.tautStreak++;
      if (state.tautStreak >= GLIDE_BOOST_HYSTERESIS_TICKS) {
        state.active = true;
        state.tautStreak = 0;
      }
    }
  } else {
    state.tautStreak = 0;
    if (state.active) {
      state.slackStreak++;
      if (state.slackStreak >= GLIDE_BOOST_HYSTERESIS_TICKS) {
        state.active = false;
        state.slackStreak = 0;
      }
    }
  }
  return state.active;
}
