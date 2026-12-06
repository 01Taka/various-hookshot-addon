export const HOOK_BRACE_ITEM_ID = "various_hookshot_addon:hook_brace";

/** 固定モード維持中の耐久消費間隔 (20 ticks = 1秒) */
export const HOOK_BRACE_DURABILITY_INTERVAL_TICKS = 20;

/** 固定モードの最大継続時間 (400 ticks = 20秒) */
export const HOOK_BRACE_MAX_HOLD_TICKS = 400;

/** 自動解除前の予告音を鳴らす残り時間 (ticks: 3秒前, 2秒前, 1秒前) */
export const HOOK_BRACE_WARN_REMAINING_TICKS = [60, 40, 20] as const;

/** 固定モード中の Shift 長押し解除に必要な時間 (20 ticks = 1秒) */
export const HOOK_BRACE_SHIFT_RELEASE_TICKS = 20;

/** 非接地から採掘速度上昇を付与するまでのラグ (20 ticks = 1秒) */
export const HOOK_BRACE_HASTE_AIRBORNE_DELAY_TICKS = 20;

/** 非接地時に付与する採掘速度上昇レベル (amplifier 4 = レベル 5) */
export const HOOK_BRACE_HASTE_AMPLIFIER = 4;
export const HOOK_BRACE_HASTE_DURATION_TICKS = 5;

/** ボーンの段階移行・Shift 長押し解除・固定モード切替時の合図音 */
export const HOOK_BRACE_SIGNAL_SOUND_ID = "random.click";
export const HOOK_BRACE_RELEASE_SOUND_ID = "mob.shulker.close";
