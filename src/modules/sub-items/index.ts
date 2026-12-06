import { AeroVestSystem } from "./aero-vest";
import { initBurstChargeSystem } from "./burst-charge";
import { HookBraceSystem } from "./hook-brace";

export * from "./aero-vest";
export * from "./burst-charge";
export * from "./hook-brace";

/**
 * 補助アイテムシステム一式（エアロベスト・バーストチャージ・フックブレース）を初期化します。
 */
export function initSubItems(): void {
  AeroVestSystem.init();
  initBurstChargeSystem();
  HookBraceSystem.init();
}
