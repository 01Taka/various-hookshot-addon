import {
  CommandPermissionLevel,
  CustomCommandStatus,
  InputPermissionCategory,
  Player,
  system,
  world,
} from "@minecraft/server";

/**
 * 一時的なデバッグ: 反重力の自前の移動（案A）が使えるかを確かめる。
 *
 * /various_hookshot_addon:agmovedebug を実行するたびに、WASD による移動
 * （InputPermissionCategory.LateralMovement）を止める・戻すを切り替える。
 * 止めている間は、inputInfo.getMovementVector() の値が変わるたびにチャットへ表示する。
 *
 * 確かめること:
 * 1. 移動を止めた状態でも、getMovementVector() が入力の向きを返すか
 * 2. 止めたまま死亡・ログアウトしたとき、止めた状態が残るか
 *    （リスポーン・ログインのたびに、今の状態をチャットへ表示する）
 */

const COMMAND_NAME = "various_hookshot_addon:agmovedebug";
const PREFIX = "§d[AGMoveDebug]§r ";

/** 移動を止めているプレイヤーと、最後に表示した入力の値 */
const watching = new Map<string, string>();
let isInitialized = false;

function send(player: Player, text: string): void {
  try {
    player.sendMessage(`${PREFIX}${text}`);
  } catch {}
}

function isLateralEnabled(player: Player): boolean {
  try {
    return player.inputPermissions.isPermissionCategoryEnabled(
      InputPermissionCategory.LateralMovement,
    );
  } catch {
    return true;
  }
}

function setLateral(player: Player, enabled: boolean): void {
  try {
    player.inputPermissions.setPermissionCategory(
      InputPermissionCategory.LateralMovement,
      enabled,
    );
  } catch (e) {
    send(player, `§csetPermissionCategory に失敗: ${String(e)}`);
  }
}

/** 実際の状態を見て、止める・戻すを切り替える（ログインし直した後でも戻せるように） */
function toggle(player: Player): void {
  if (isLateralEnabled(player)) {
    setLateral(player, false);
    watching.set(player.id, "");
    send(
      player,
      "§eWASD の移動を止めました。§rWASD を押して、下に入力の値が出るか確かめてください（もう一度実行で戻す）",
    );
  } else {
    setLateral(player, true);
    watching.delete(player.id);
    send(player, "§aWASD の移動を戻しました");
  }
  send(player, `LateralMovement の状態: ${isLateralEnabled(player)}`);
}

function formatVector(player: Player): string {
  try {
    const v = player.inputInfo.getMovementVector();
    return `x=${v.x.toFixed(2)} y=${v.y.toFixed(2)}`;
  } catch (e) {
    return `取得できない (${String(e)})`;
  }
}

/** 反重力の自前の移動（案A）を確かめるデバッグコマンドを登録します */
export function initAntiGravityMovementDebug(): void {
  if (isInitialized) return;
  isInitialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "反重力の自前の移動テスト: WASD の移動を止める・戻すを切り替え、入力の値を表示します",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
      },
      (origin) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }
        system.run(() => {
          if (player.isValid) toggle(player);
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });

  // 止めている間、入力の値が変わったら表示する
  system.runInterval(() => {
    for (const [playerId, last] of watching) {
      const player = world.getEntity(playerId);
      if (!(player instanceof Player) || !player.isValid) continue;
      const text = formatVector(player);
      if (text === last) continue;
      watching.set(playerId, text);
      send(player, `getMovementVector: ${text}`);
    }
  });

  // リスポーン・ログインのたびに、止めた状態が残っているかを表示する
  world.afterEvents.playerSpawn.subscribe((event) => {
    const player = event.player;
    const enabled = isLateralEnabled(player);
    send(
      player,
      `${event.initialSpawn ? "ログイン" : "リスポーン"}時の LateralMovement の状態: ${enabled ? "§a有効" : "§c無効（止めたまま残っている）"}§r`,
    );
    if (!enabled) {
      // 入力の表示を続ける（コマンドをもう一度実行すれば戻せる）
      watching.set(player.id, "");
    }
  });
}
