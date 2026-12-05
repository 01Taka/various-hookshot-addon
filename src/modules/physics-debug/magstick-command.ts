import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";
import { isMagStickReportOn, setMagStickReport } from "./magstick-report";

/**
 * マグネットの吸着中の誤差の計測を切り替えるコマンド。
 *
 *   /various_hookshot_addon:magstick [report]
 *
 * - report: true で、吸着が終わるたびに目標からの誤差を 1 行チャットに出す
 *
 * 誤差の集計は magstick-report.ts（マグネットが流す値を受け取るだけ）。
 * 省略した引数は今の設定のまま。設定はワールド全体で共通、再読み込みで既定（report false）に戻る。
 */

const COMMAND_NAME = "various_hookshot_addon:magstick";
const TAG = "MagStick";
let initialized = false;

export function initMagStickCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description: "マグネットの吸着中の誤差をチャットに出すかを切り替えます",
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
          if (report !== undefined) setMagStickReport(report);
          if (!player.isValid) return;
          player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} report ${isMagStickReportOn()}`);
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
