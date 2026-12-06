import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import {
  getItemCooldownSafe,
  MAX_ITEM_COOLDOWN_TICKS,
  startItemCooldownSafe,
} from "../../lib/addon-utils";
import { HookshotSystem } from "../hookshot";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * すべてのフックショットへ任意のクールタイム (ticks) を付与するデバッグコマンド。
 *
 *   /various_hookshot_addon:hookcd <ticks>
 *
 * - 0 を指定すると全フックショットのクールタイムをクリアします。
 */

const COMMAND_NAME = "various_hookshot_addon:hookcd";
const TAG = "HookCD";
let initialized = false;

export function initHookCdCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "すべてのフックショットへ任意のクールタイム (ticks: 0〜32767) を付与します",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        mandatoryParameters: [
          { name: "ticks", type: CustomCommandParamType.Integer },
        ],
      },
      (origin, ticks: number) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }
        const clamped = Math.max(
          0,
          Math.min(MAX_ITEM_COOLDOWN_TICKS, Math.floor(ticks)),
        );
        system.run(() => {
          if (!player.isValid) return;
          let count = 0;
          let sampleRemaining = 0;
          for (const def of HookshotSystem.getRegisteredDefinitions()) {
            startItemCooldownSafe(player, def.cooldownCategory, clamped);
            if (count === 0) {
              sampleRemaining = getItemCooldownSafe(
                player,
                def.cooldownCategory,
              );
            }
            count += 1;
          }
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} applied ${clamped}t to ${count} hookshots (readback=${sampleRemaining}t)`,
          );
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
