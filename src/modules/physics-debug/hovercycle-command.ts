import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import { setMotionMode } from "../../lib/addon-utils";
import {
  AntiGravitySlowVariant,
  antiGravityHoverSettings,
} from "../hookshot/hooks/anti-gravity/hover-precise";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";
import { isHoverStatRunning, startHoverCycle, stopHoverStat } from "./hover-stat-command";

/**
 * slow モードの各方式（base/skip/skip05/posvel/both/both05）を自動で順番に切り替えながら
 * hoverstat を計測するコマンド。
 *
 *   /various_hookshot_addon:hovercycle [window] [per_variant]
 *
 * - window: 1 本あたりの tick 数（省略時 100、20〜1200）
 * - per_variant: 1 方式あたり何本計測してから次へ切り替えるか（省略時 1、1〜10）
 * もう一度実行すると停止します。
 */

const COMMAND_NAME = "various_hookshot_addon:hovercycle";
const TAG = "HoverCycle";
const DEFAULT_WINDOW = 100;
const MIN_WINDOW = 20;
const MAX_WINDOW = 1200;
const DEFAULT_PER_VARIANT = 1;
const CYCLE_VARIANTS: AntiGravitySlowVariant[] = [
  "base",
  "skip",
  "skip05",
  "posvel",
  "both",
  "both05",
];
let initialized = false;

export function initHoverCycleCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description: "slow モードの各方式を自動でサイクルしながら hoverstat を計測します（再実行で停止）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "window", type: CustomCommandParamType.Integer },
          { name: "per_variant", type: CustomCommandParamType.Integer },
        ],
      },
      (origin, window?: number, perVariant?: number) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          if (!player.isValid) return;
          if (isHoverStatRunning(player.id)) {
            stopHoverStat(player);
            player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} 停止`);
            return;
          }
          const size = Math.min(MAX_WINDOW, Math.max(MIN_WINDOW, Math.floor(window ?? DEFAULT_WINDOW)));
          const count = Math.min(10, Math.max(1, Math.floor(perVariant ?? DEFAULT_PER_VARIANT)));
          antiGravityHoverSettings.method = "system";
          setMotionMode("anti-gravity", "system");
          antiGravityHoverSettings.lagMode = "slow";
          startHoverCycle(player, size, count, CYCLE_VARIANTS);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} 開始（${size}t × ${count}本ごとに切替: ${CYCLE_VARIANTS.join(" → ")}）`,
          );
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
