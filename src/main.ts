import { world } from "@minecraft/server";
import { PlayerStateManager } from "./lib/addon-utils";
import { initHookshotSystem } from "./modules/hookshot";
import { initHookshotHudSystem } from "./modules/hud";
import { initPhysicsDebug } from "./modules/physics-debug";
import { initSubItems } from "./modules/sub-items";

// プレイヤー切断時の状態自動クリーンアップを登録
PlayerStateManager.registerAutoCleanup();

world.afterEvents.worldLoad.subscribe(() => {
  world.sendMessage("[Various Hookshot Addon] loaded");
});

// 補助アイテムシステム初期化（エアロベスト・バーストチャージ）
initSubItems();

// 通常フックショットシステム初期化
initHookshotSystem();

// アクションバーHUDシステム初期化
initHookshotHudSystem();

// 物理制御の計測コマンド（/various_hookshot_addon:jitter・gravity・gravityscan・hold・rhold・rholdscan・magstick・magsettle・physscan・hoverstat・aghover・zerog）
initPhysicsDebug();
