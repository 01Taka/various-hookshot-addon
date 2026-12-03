import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import { magnetSettleSettings } from "../hookshot/hooks/magnet/settle-report";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * マグネットの吸着で、くっついてから固定されるまでのブレを計測するコマンド。
 *
 *   /various_hookshot_addon:magsettle [report]
 *
 * - report: true で、固定されたとき（または吸着が終わったとき）に 1 行チャットに出す。省略で切り替え
 *   center では、くっついてから 6 tick の読み取りとインパルス（MagTrace）も 1 行出す
 *
 * 方式は magstick の mode のまま（hold・center・legacy）。設定はワールド全体で共通、再読み込みで false に戻る。
 */

const COMMAND_NAME = "various_hookshot_addon:magsettle";
const TAG = "MagSettle";
let initialized = false;

export function initMagSettleCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "マグネットの吸着で、くっついてから固定されるまでのブレをチャットに出すかを切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [{ name: "report", type: CustomCommandParamType.Boolean }],
      },
      (origin, report?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }
        system.run(() => {
          magnetSettleSettings.report = report ?? !magnetSettleSettings.report;
          if (!player.isValid) return;
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} report ${magnetSettleSettings.report}（次にくっついたときから反映）`,
          );
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
