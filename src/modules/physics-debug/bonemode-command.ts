import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import {
  BONE_LOCK_ROTATE_MODES,
  boneHookshotSettings,
  BoneLockRotateMode,
} from "../hookshot/hooks/bone/mode";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * 骨フックショットの完全固定 (k=3) 中の関節回転モードを切り替えるコマンド。
 *
 *   /various_hookshot_addon:bonemode [mode]
 *
 * - mode 省略：direct ↔ roundtrip を切り替え
 * - direct：Jump で J2→J1→A を循環回転、Shift で即 k=2 へ解除
 * - roundtrip：Jump で J2→J1→A、Shift で逆順 A→J1→J2 に追加回転してから k=2 へ解除
 */

const COMMAND_NAME = "various_hookshot_addon:bonemode";
const TAG = "BoneMode";
const MODE_ENUM = "various_hookshot_addon:bone_rotate_mode";
let initialized = false;

function describeMode(mode: BoneLockRotateMode): string {
  return mode === "direct"
    ? "direct (回転を挟まず即解除)"
    : "roundtrip (A→J1→J2 追加回転後に解除)";
}

export function initBoneModeCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(MODE_ENUM, [
      ...BONE_LOCK_ROTATE_MODES,
    ]);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "骨フックショット完全固定中の関節回転・解除モードを切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: MODE_ENUM, type: CustomCommandParamType.Enum },
        ],
      },
      (origin, mode?: string) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }
        system.run(() => {
          if (!player.isValid) return;
          let next: BoneLockRotateMode;
          if (
            mode !== undefined &&
            (BONE_LOCK_ROTATE_MODES as readonly string[]).includes(mode)
          ) {
            next = mode as BoneLockRotateMode;
          } else {
            next =
              boneHookshotSettings.lockRotateMode === "direct"
                ? "roundtrip"
                : "direct";
          }
          boneHookshotSettings.lockRotateMode = next;
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${describeMode(next)}`,
          );
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
