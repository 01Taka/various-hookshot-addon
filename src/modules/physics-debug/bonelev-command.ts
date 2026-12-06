import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import {
  BONE_LEVITATION_MODES,
  boneHookshotSettings,
  BoneLevitationMode,
} from "../hookshot/hooks/bone/mode";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * 骨フックショットの一時浮遊付与モードを切り替える一時検証用コマンド。
 *
 *   /various_hookshot_addon:bonelev [mode]
 *
 * - mode 省略：off → 1tick → 6tick → auto → off の順に切り替え
 * - off: 浮遊を付与しない
 * - 1tick: durationTicks = 1 で付与（アイコン非表示）
 * - 6tick: durationTicks = 6 で付与（安定・アイコン表示）
 * - auto: 安定 (lagLevel=0) なら付与しない、それより大きければ 6tick で付与
 */

const COMMAND_NAME = "various_hookshot_addon:bonelev";
const TAG = "BoneLev";
const MODE_ENUM = "various_hookshot_addon:bone_levitation_mode";
let initialized = false;

function describeMode(mode: BoneLevitationMode): string {
  switch (mode) {
    case "off":
      return "off (浮遊を付与しない)";
    case "1tick":
      return "1tick (durationTicks: 1 / アイコン非表示)";
    case "6tick":
      return "6tick (durationTicks: 6 / 安定・アイコン表示)";
    case "auto":
      return "auto (lagLevel=0 なら付与しない / 1以上なら 6tick)";
  }
}

export function initBoneLevCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(MODE_ENUM, [
      ...BONE_LEVITATION_MODES,
    ]);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "骨フックショットの一時浮遊付与モード (off / 1tick / 6tick / auto) を切り替えます",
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
          let next: BoneLevitationMode;
          if (
            mode !== undefined &&
            (BONE_LEVITATION_MODES as readonly string[]).includes(mode)
          ) {
            next = mode as BoneLevitationMode;
          } else {
            const idx = BONE_LEVITATION_MODES.indexOf(
              boneHookshotSettings.levitationMode,
            );
            next =
              BONE_LEVITATION_MODES[(idx + 1) % BONE_LEVITATION_MODES.length];
          }
          boneHookshotSettings.levitationMode = next;
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${describeMode(next)}`,
          );
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
