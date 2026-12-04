import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import {
  AntiGravityLagOverride,
  antiGravityHoverSettings,
} from "../hookshot/hooks/anti-gravity/hover-precise";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * 反重力のラグ対策（ゆっくり上下するモード）を切り替えるデバッグコマンド。
 *
 *   /various_hookshot_addon:hoverlag [mode]
 *
 * - auto: 古い読み取りの割合に応じて自動切り替え（下向きはエフェクト、他は A 方式。既定）
 * - slow: 強制で A 方式（エフェクトなしのゆっくり上下）
 * - effect: 強制で B 方式（下向きは浮遊/低速落下、他は A 方式）
 * - off: ラグ対策を無効化（常に通常モード）
 * 省略時は auto → slow → effect → off の順で切り替えます。
 */

const COMMAND_NAME = "various_hookshot_addon:hoverlag";
const TAG = "HoverLag";
const MODE_ENUM = "various_hookshot_addon:hoverlag_mode";
const MODE_VALUES: AntiGravityLagOverride[] = ["auto", "slow", "effect", "off"];
let initialized = false;

export function initHoverLagCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(MODE_ENUM, MODE_VALUES);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description: "反重力のラグ時ゆっくり上下モード（auto/slow/effect/off）を切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [{ name: MODE_ENUM, type: CustomCommandParamType.Enum }],
      },
      (origin, mode?: string) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          const current = antiGravityHoverSettings.lagMode;
          const next =
            mode !== undefined && (MODE_VALUES as string[]).includes(mode)
              ? (mode as AntiGravityLagOverride)
              : MODE_VALUES[(MODE_VALUES.indexOf(current) + 1) % MODE_VALUES.length];
          antiGravityHoverSettings.lagMode = next;
          if (!player.isValid) return;
          player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} mode ${antiGravityHoverSettings.lagMode}`);
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
