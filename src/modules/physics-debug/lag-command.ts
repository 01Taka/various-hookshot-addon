import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import { LagLevel, motionSystem } from "../../core";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * プレイヤーのラグ段階（0〜4）を確認・監視するデバッグコマンド。
 *
 *   /various_hookshot_addon:lag [watch]
 *
 * - watch 省略 / false: 現在のラグ段階を 1 回チャットに表示
 * - watch = true: 段階が変化したときにチャットへ通知する監視を ON/OFF
 */

const COMMAND_NAME = "various_hookshot_addon:lag";
const TAG = "Lag";
let initialized = false;

const watchPlayers = new Map<string, LagLevel>();
let probeSubscribed = false;

function describeLagLevel(level: LagLevel): string {
  switch (level) {
    case 0:
      return "0 (安定)";
    case 1:
      return "1 (軽微)";
    case 2:
      return "2 (注意)";
    case 3:
      return "3 (重い)";
    case 4:
      return "4 (深刻)";
  }
}

function ensureProbe(): void {
  if (probeSubscribed) return;
  probeSubscribed = true;
  motionSystem.probe.subscribe(({ player, result }) => {
    const prev = watchPlayers.get(player.id);
    if (prev === undefined) return;
    const next = result.snapshot.lagLevel;
    if (next === prev) return;
    watchPlayers.set(player.id, next);
    try {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}]${CHAT_BODY} level ${describeLagLevel(next)}`,
      );
    } catch {}
  });
}

export function initLagCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "現在のラグ段階 (0〜4) を確認、または変化監視 (watch) を切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "watch", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, watch?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }
        system.run(() => {
          if (!player.isValid) return;
          const level = motionSystem.getLagLevel(player);
          if (watch) {
            ensureProbe();
            if (watchPlayers.has(player.id)) {
              watchPlayers.delete(player.id);
              player.sendMessage(
                `${CHAT_HEAD}[${TAG}]${CHAT_BODY} watch OFF (current ${describeLagLevel(level)})`,
              );
            } else {
              watchPlayers.set(player.id, level);
              player.sendMessage(
                `${CHAT_HEAD}[${TAG}]${CHAT_BODY} watch ON (current ${describeLagLevel(level)})`,
              );
            }
          } else {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}]${CHAT_BODY} level ${describeLagLevel(level)}`,
            );
          }
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
