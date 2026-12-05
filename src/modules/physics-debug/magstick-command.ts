import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import { getMagnetStickStrategyName, setMagnetStickStrategy } from "../hookshot/hooks/magnet";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";
import { magnetLegacyStick } from "./magnet-legacy-stick";
import { isMagStickReportOn, setMagStickReport } from "./magstick-report";

/**
 * マグネットの吸着の方式と、吸着中の誤差の計測を切り替えるコマンド。
 *
 *   /various_hookshot_addon:magstick [mode] [report]
 *
 * - mode: center（点保持。目標はブロックの中心で、面へ押し付けになる。マグネットの既定）、
 *   legacy（今までの吸着：減速 → 面寄せ → 壁へ押し付け。比べるためだけに magnet-legacy-stick.ts に残している）
 * - report: true で、吸着が終わるたびに目標からの誤差を 1 行チャットに出す
 *
 * 誤差の集計は magstick-report.ts（マグネットが流す値を受け取るだけ）。
 * 省略した引数は今の設定のまま。設定はワールド全体で共通、再読み込みで既定（mode center・report false）に戻る。
 */

const COMMAND_NAME = "various_hookshot_addon:magstick";
const TAG = "MagStick";
const MODE_ENUM = "various_hookshot_addon:magstick_mode";
const MODE_VALUES = ["center", "legacy"];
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
          "マグネットの吸着の方式（center・legacy）と、吸着中の誤差をチャットに出すかを切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: MODE_ENUM, type: CustomCommandParamType.Enum },
          { name: "report", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, mode?: string, report?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }
        system.run(() => {
          if (mode !== undefined && (MODE_VALUES as string[]).includes(mode)) {
            // center はマグネットの既定。legacy は計測の側の方式（magnet-legacy-stick.ts）に差し替える
            setMagnetStickStrategy(mode === "legacy" ? magnetLegacyStick : null);
          }
          if (report !== undefined) setMagStickReport(report);
          if (!player.isValid) return;
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} mode ${getMagnetStickStrategyName()}, report ${isMagStickReportOn()}` +
              "（次にくっついたときから反映）",
          );
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
