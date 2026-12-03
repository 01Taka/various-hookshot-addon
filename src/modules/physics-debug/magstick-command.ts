import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import { magnetStickSettings } from "../hookshot/hooks/magnet/hold-stick";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * マグネットの吸着の方式と、吸着中の誤差の計測を切り替えるコマンド。
 *
 *   /various_hookshot_addon:magstick [hold] [report] [press]
 *
 * - hold: true で点保持（HoldController）、false で今までの吸着（減速 → 面寄せ → 壁へ押し付け）
 * - report: true で、吸着が終わるたびに目標からの誤差を 1 行チャットに出す
 * - press: true で、点保持のとき天井では縦の軸を天井へ押し付ける
 *
 * 省略した引数は今の設定のまま。設定はワールド全体で共通、再読み込みで既定（hold true・report false・
 * press true）に戻る。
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
        description:
          "マグネットの吸着を点保持にするか、吸着中の誤差をチャットに出すかを切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "hold", type: CustomCommandParamType.Boolean },
          { name: "report", type: CustomCommandParamType.Boolean },
          { name: "press", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, hold?: boolean, report?: boolean, press?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }
        system.run(() => {
          if (hold !== undefined) magnetStickSettings.mode = hold ? "hold" : "legacy";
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
