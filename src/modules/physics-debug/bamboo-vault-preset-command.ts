import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
} from "@minecraft/server";
import { bambooHookshotConfig } from "../hookshot/hooks/bamboo/config";
import { BambooAirUseConfig } from "../hookshot/hooks/bamboo/type";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * 竹フックショット初回（airUse.first）のプリセットを切り替える一時デバッグコマンド。
 * 疎結合なため、設定確定後はこのファイルと init 呼び出しを削除するだけで元に戻せます。
 *
 *   /various_hookshot_addon:bamboovault [preset]
 *
 * - preset: default | balance | high | speed | quick（省略時は順番に切り替え）
 */

type BambooVaultPreset = "default" | "balance" | "high" | "speed" | "quick";
type FirstAirUse = BambooAirUseConfig["first"];

const COMMAND_NAME = "various_hookshot_addon:bamboovault";
const TAG = "BambooVault";
const PRESET_ENUM = "various_hookshot_addon:bamboo_vault_preset";
const PRESET_VALUES: BambooVaultPreset[] = [
  "default",
  "balance",
  "high",
  "speed",
  "quick",
];

let initialized = false;
let currentPreset: BambooVaultPreset = "default";

function cloneFirstAirUse(src: FirstAirUse): FirstAirUse {
  return {
    speedFlexBonus: { ...src.speedFlexBonus },
    compression: { ...src.compression },
    stretch: {
      conversion: src.stretch.conversion
        ? { ...src.stretch.conversion }
        : undefined,
      brake: { ...src.stretch.brake },
      detachOverstretchDistance: src.stretch.detachOverstretchDistance,
    },
  };
}

const DEFAULT_FIRST_AIR_USE: FirstAirUse = cloneFirstAirUse(
  bambooHookshotConfig.airUse.first,
);

const PRESETS: Record<
  BambooVaultPreset,
  { label: string; config: FirstAirUse }
> = {
  default: {
    label: "初期値",
    config: DEFAULT_FIRST_AIR_USE,
  },
  balance: {
    label: "1. 王道・棒高跳びバランス型",
    config: {
      speedFlexBonus: { factorXZ: 16.0, factorY: 1.0, maxBonus: 12.0 },
      compression: { horizontalPushScale: 0.15, disableUpwardDecay: true },
      stretch: {
        conversion: {
          distance: 3.0,
          radialDecel: 0.1,
          radialDecelRatio: 0.2,
          toTangentRatio: 0.9,
        },
        brake: { outwardRetention: 0.7, horizontalRetention: 0.93 },
        detachOverstretchDistance: 5.5,
      },
    },
  },
  high: {
    label: "2. 高跳び・崖登り重視型",
    config: {
      speedFlexBonus: { factorXZ: 18.0, factorY: 1.0, maxBonus: 14.0 },
      compression: { horizontalPushScale: 0.25, disableUpwardDecay: true },
      stretch: {
        conversion: {
          distance: 2.0,
          radialDecel: 0.06,
          radialDecelRatio: 0.1,
          toTangentRatio: 0.75,
        },
        brake: { outwardRetention: 0.5, horizontalRetention: 0.9 },
        detachOverstretchDistance: 4.5,
      },
    },
  },
  speed: {
    label: "3. スピード・ロングジャンプ型",
    config: {
      speedFlexBonus: { factorXZ: 16.0, factorY: 1.0, maxBonus: 12.0 },
      compression: { horizontalPushScale: 0.1, disableUpwardDecay: true },
      stretch: {
        conversion: {
          distance: 3.5,
          radialDecel: 0.12,
          radialDecelRatio: 0.25,
          toTangentRatio: 1.05,
        },
        brake: { outwardRetention: 0.8, horizontalRetention: 0.95 },
        detachOverstretchDistance: 6.0,
      },
    },
  },
  quick: {
    label: "4. クイック・離脱重視型",
    config: {
      speedFlexBonus: { factorXZ: 16.0, factorY: 1.0, maxBonus: 12.0 },
      compression: { horizontalPushScale: 0.2, disableUpwardDecay: true },
      stretch: {
        conversion: {
          distance: 2.5,
          radialDecel: 0.1,
          radialDecelRatio: 0.2,
          toTangentRatio: 0.95,
        },
        brake: { outwardRetention: 0.85, horizontalRetention: 0.96 },
        detachOverstretchDistance: 3.5,
      },
    },
  },
};

export function initBambooVaultPresetCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(PRESET_ENUM, PRESET_VALUES);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "竹フックショット初回使用（airUse.first）の検証用プリセットを切り替えます",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: PRESET_ENUM, type: CustomCommandParamType.Enum },
        ],
      },
      (origin, preset?: string) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }

        system.run(() => {
          const next: BambooVaultPreset =
            preset !== undefined &&
            (PRESET_VALUES as string[]).includes(preset)
              ? (preset as BambooVaultPreset)
              : PRESET_VALUES[
                  (PRESET_VALUES.indexOf(currentPreset) + 1) %
                    PRESET_VALUES.length
                ];

          currentPreset = next;
          const entry = PRESETS[next];
          bambooHookshotConfig.airUse.first = cloneFirstAirUse(entry.config);

          if (!player.isValid) return;
          const conv = entry.config.stretch.conversion;
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${next} (${entry.label}) | push=${entry.config.compression.horizontalPushScale}, conv=${conv?.distance ?? 0}, detach=${entry.config.stretch.detachOverstretchDistance}`,
          );
        });

        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
