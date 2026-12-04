import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import {
  listMotionModes,
  MOTION_FEATURES,
  MotionFeature,
  MotionMode,
  setMotionMode,
  toggleMotionMode,
} from "../../lib/addon-utils";
import { antiGravityHoverSettings } from "../hookshot/hooks/anti-gravity/hover-precise";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * MotionSystem 移行中の各機能の計算方式（legacy / system）を切り替えるコマンド。
 *
 *   /various_hookshot_addon:motionmode [feature] [mode]
 *
 * - feature 省略：全機能の現在のモードを一覧表示
 * - mode 省略：指定した機能のモードを legacy ↔ system で切り替え
 */

const COMMAND_NAME = "various_hookshot_addon:motionmode";
const TAG = "MotionMode";
const FEATURE_ENUM = "various_hookshot_addon:motion_feature";
const MODE_ENUM = "various_hookshot_addon:motion_mode";
const MODE_VALUES: MotionMode[] = ["legacy", "system"];
let initialized = false;

function syncAntiGravity(mode: MotionMode): void {
  antiGravityHoverSettings.method = mode === "system" ? "system" : "precise";
}

export function initMotionModeCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(FEATURE_ENUM, [...MOTION_FEATURES]);
    event.customCommandRegistry.registerEnum(MODE_ENUM, MODE_VALUES);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description: "機能の物理計算方式（legacy・system）を切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: FEATURE_ENUM, type: CustomCommandParamType.Enum },
          { name: MODE_ENUM, type: CustomCommandParamType.Enum },
        ],
      },
      (origin, feature?: string, mode?: string) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          if (!player.isValid) return;
          if (!feature) {
            const summary = listMotionModes()
              .map((entry) => `${entry.feature}=${entry.mode}`)
              .join(", ");
            player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${summary}`);
            return;
          }
          if (!(MOTION_FEATURES as readonly string[]).includes(feature)) {
            player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} unknown feature: ${feature}`);
            return;
          }
          const target = feature as MotionFeature;
          let next: MotionMode;
          if (mode !== undefined && (MODE_VALUES as string[]).includes(mode)) {
            next = mode as MotionMode;
            setMotionMode(target, next);
          } else {
            next = toggleMotionMode(target);
          }
          if (target === "anti-gravity") syncAntiGravity(next);
          player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${target} -> ${next}`);
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
