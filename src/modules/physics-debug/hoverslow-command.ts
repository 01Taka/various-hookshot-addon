import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import {
  AntiGravitySlowVariant,
  antiGravityHoverSettings,
} from "../hookshot/hooks/anti-gravity/hover-precise";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * 反重力の slow モードの A/B 比較用テスト切替コマンド。
 *
 *   /various_hookshot_addon:hoverslow [variant]
 *
 * - base: 現在のまま（対照群）
 * - skip: 案A 単体（縦向き重力で staleSkipWeight = 1）
 * - posvel: 案B 単体（位置差分から速度を算出）
 * - both: 案A + 案B 併用
 * 省略時は base → skip → posvel → both の順で切り替えます。
 */

const COMMAND_NAME = "various_hookshot_addon:hoverslow";
const TAG = "HoverSlow";
const VARIANT_ENUM = "various_hookshot_addon:hoverslow_variant";
const VARIANT_VALUES: AntiGravitySlowVariant[] = [
  "base",
  "skip",
  "skip05",
  "posvel",
  "both",
  "both05",
];
let initialized = false;

export function initHoverSlowCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(VARIANT_ENUM, VARIANT_VALUES);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description: "反重力 slow モードの A/B 比較（base/skip/skip05/posvel/both/both05）を切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [{ name: VARIANT_ENUM, type: CustomCommandParamType.Enum }],
      },
      (origin, variant?: string) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          const current = antiGravityHoverSettings.slowVariant;
          const next =
            variant !== undefined && (VARIANT_VALUES as string[]).includes(variant)
              ? (variant as AntiGravitySlowVariant)
              : VARIANT_VALUES[(VARIANT_VALUES.indexOf(current) + 1) % VARIANT_VALUES.length];
          antiGravityHoverSettings.slowVariant = next;
          if (!player.isValid) return;
          player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} variant ${antiGravityHoverSettings.slowVariant}`);
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
