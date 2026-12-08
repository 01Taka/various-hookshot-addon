import {
  CommandPermissionLevel,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import { toggleUseDebug } from "../hookshot/system/use-debug";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

const COMMAND_NAME = "various_hookshot_addon:usedebug";
const TAG = "UseDbg";
let initialized = false;

/**
 * 右クリック・長押しイベントの発火タイミングをチャットへ出力するデバッグコマンド。
 *
 *   /various_hookshot_addon:usedebug
 */
export function initUseDebugCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "右クリック・長押し関連イベントの発火タイミングログを ON/OFF します",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
      },
      (origin) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }
        system.run(() => {
          if (!player.isValid) return;
          const enabled = toggleUseDebug(player);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${enabled ? "ON (イベントログ出力開始)" : "OFF"}`,
          );
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
