import { CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus, Player, system } from "@minecraft/server";
import { isRunning, MotionTest, startTest, stopTest } from "./harness";
import { isSuiteRunning, startSuite, stopSuite } from "./suite";
import { CONSTRAINT_TESTS } from "./tests-constraint";
import { MODEL_TESTS } from "./tests-model";

/**
 * MotionSystem の実機検証（note/docs/hold-control/motion-test-plan.md）。
 *
 *   /various_hookshot_addon:motiontest <test> [detail]
 *
 * test は t1_1〜t1_5・t2_1〜t2_8・p1〜p3、または all（入力の要らないテストを順に全部。最後に判定をまとめて出す）。
 * 実行中にもう一度実行すると止める。
 * 実行した位置の真上の高い空（y 260 付近）で走らせ、終わったら元の位置へ戻す。オーバーワールドで実行すること。
 */

const COMMAND_NAME = "various_hookshot_addon:motiontest";
const TEST_ENUM = "various_hookshot_addon:motiontest_id";

const TESTS: MotionTest[] = [...MODEL_TESTS, ...CONSTRAINT_TESTS].sort((a, b) => a.id.localeCompare(b.id));
const ALL = "all";

let initialized = false;

export function initMotionTestCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(
      TEST_ENUM,
      [ALL, ...TESTS.map((t) => t.id)],
    );
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description: "MotionSystem の実機検証を走らせます（再実行で止める）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        mandatoryParameters: [{ name: TEST_ENUM, type: CustomCommandParamType.Enum }],
        optionalParameters: [{ name: "detail", type: CustomCommandParamType.Boolean }],
      },
      (origin, id?: string, detail?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          if (!player.isValid) return;
          if (isSuiteRunning(player)) {
            stopSuite(player);
            return;
          }
          if (isRunning(player)) {
            stopTest(player);
            return;
          }
          // 飛行中は重力がかからず、インパルスもほとんど効かない（v1.0.466 で、位置が止まり初速も入らなかった）
          if (player.isFlying) {
            player.sendMessage("§e[MT]§f 飛行を解除してから実行してください");
            return;
          }
          if (id === ALL) {
            startSuite(player, TESTS, detail ?? false);
            return;
          }
          const test = TESTS.find((t) => t.id === id);
          if (!test) {
            player.sendMessage(`§e[MT]§f テストが見つかりません: ${id}`);
            return;
          }
          startTest(player, test, detail ?? false);
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
