import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import {
  AntiGravityHoverMethod,
  antiGravityHoverSettings,
} from "../hookshot/hooks/anti-gravity/hover-precise";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * 反重力の浮く高さを保つ計算の方式を切り替えるコマンド（hoverstat で比べるため）。
 *
 *   /various_hookshot_addon:aghover [method]
 *
 * - method: precise（計測した物理に合わせた計算。既定）、legacy（今までの計算）。省略で切り替え
 * 設定はワールド全体で共通、再読み込みで precise に戻る。次の tick から効く。
 */

const COMMAND_NAME = "various_hookshot_addon:aghover";
const TAG = "AgHover";
const METHOD_ENUM = "various_hookshot_addon:aghover_method";
const METHOD_VALUES: AntiGravityHoverMethod[] = ["precise", "legacy"];
let initialized = false;

export function initAgHoverCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(METHOD_ENUM, METHOD_VALUES);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description: "反重力の浮く高さを保つ計算の方式（precise・legacy）を切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [{ name: METHOD_ENUM, type: CustomCommandParamType.Enum }],
      },
      (origin, method?: string) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          antiGravityHoverSettings.method =
            method !== undefined && (METHOD_VALUES as string[]).includes(method)
              ? (method as AntiGravityHoverMethod)
              : antiGravityHoverSettings.method === "precise"
                ? "legacy"
                : "precise";
          if (!player.isValid) return;
          player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} method ${antiGravityHoverSettings.method}`);
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
