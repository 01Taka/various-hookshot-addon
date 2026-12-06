import {
  initAirInputCommand,
  initGroundInputCommand,
  initWaterGroundInputCommand,
  initWaterInputCommand,
} from "./airinput-command";
import { initEffectVerifyCommand } from "./effect-verify-command";
import { initElytraCommand } from "./elytra-command";
import { initElytraFitCommand } from "./elytra-fit-command";
import { initElytraInputCommand } from "./elytrainput-command";
import { initElytraVerifyCommand } from "./elytra-verify-command";
import { initGravityCommand } from "./gravity-command";
import { initHookCdCommand } from "./hookcd-command";
import { initGravityScanCommand } from "./gravity-scan-command";
import { initHoldCommand } from "./hold-command";
import { initHoldScanCommand } from "./hold-scan-command";
import { initHoverLagCommand } from "./hoverlag-command";
import { initHoverStatCommand } from "./hover-stat-command";
import { initJitterCommand } from "./jitter-command";
import { initJumpCommand } from "./jump-command";
import { initLagCommand } from "./lag-command";
import { initMagSettleCommand } from "./magsettle-command";
import { initMagStickCommand } from "./magstick-command";
import { initMotionTestCommand } from "./motiontest/motiontest-command";
import { initPhysicsScanCommand } from "./physics-scan-command";
import { initSpeedMeasure } from "./speed-measure";
import { initSwimCommand } from "./swim-command";
import { initZeroGCommand } from "./zerog-command";

export { computeJitterReport } from "./jitter-stats";
export type { JitterReport, JitterSample, AxisStats } from "./jitter-stats";

/**
 * 物理制御のデバッグ・計測用コマンドを初期化します。
 */
export function initPhysicsDebug(): void {
  initJitterCommand();
  initLagCommand();
  initGravityCommand();
  initGravityScanCommand();
  initHoldCommand();
  initHoldScanCommand();
  initMagStickCommand();
  initMagSettleCommand();
  initPhysicsScanCommand();
  initHoverStatCommand();
  initHoverLagCommand();
  initZeroGCommand();
  initMotionTestCommand();
  initSpeedMeasure();
  initHookCdCommand();
  initElytraCommand();
  initElytraFitCommand();
  initElytraInputCommand();
  initElytraVerifyCommand();
  initEffectVerifyCommand();
  initAirInputCommand();
  initGroundInputCommand();
  initWaterInputCommand();
  initWaterGroundInputCommand();
  initSwimCommand();
  initJumpCommand();
}
