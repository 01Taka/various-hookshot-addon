import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import {
  MagnetStickMode,
  magnetStickSettings,
} from "../hookshot/hooks/magnet/hold-stick";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * マグネットの吸着の方式と、吸着中の誤差の計測を切り替えるコマンド。
 *
 *   /various_hookshot_addon:magstick [mode] [report] [press]
 *
 * - mode: hold（点保持。目標は面の手前）、center（点保持。目標はブロックの中心で、面へ押し付けになる）、
 *   legacy（今までの吸着：減速 → 面寄せ → 壁へ押し付け）
 * - report: true で、吸着が終わるたびに目標からの誤差を 1 行チャットに出す
 * - press: true で、点保持のとき天井では縦の軸を天井へ押し付ける
 *
 * 省略した引数は今の設定のまま。設定はワールド全体で共通、再読み込みで既定（mode hold・report false・
 * press true）に戻る。
 */

const COMMAND_NAME = "various_hookshot_addon:magstick";
const TAG = "MagStick";
const MODE_ENUM = "various_hookshot_addon:magstick_mode";
const MODE_VALUES: MagnetStickMode[] = ["hold", "center", "legacy"];
let initialized = false;

export function initMagStickCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(MODE_ENUM, MODE_VALUES);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "マグネットの吸着の方式（hold・center・legacy）と、吸着中の誤差をチャットに出すかを切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: MODE_ENUM, type: CustomCommandParamType.Enum },
          { name: "report", type: CustomCommandParamType.Boolean },
          { name: "press", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, mode?: string, report?: boolean, press?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }
        system.run(() => {
          if (mode !== undefined && (MODE_VALUES as string[]).includes(mode)) {
            magnetStickSettings.mode = mode as MagnetStickMode;
          }
          if (report !== undefined) magnetStickSettings.report = report;
          if (press !== undefined) magnetStickSettings.ceilingPress = press;
          if (!player.isValid) return;
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} mode ${magnetStickSettings.mode}, report ${magnetStickSettings.report}, press ${magnetStickSettings.ceilingPress}` +
              "（次にくっついたときから反映）",
          );
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
