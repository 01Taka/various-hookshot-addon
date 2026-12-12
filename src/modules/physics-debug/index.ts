import { registerInputCallbacks } from "./airinput-command";
import { initDebugRunner } from "./debug-runner";
import { registerEffectVerifyCallback } from "./effect-verify-command";
import { registerElytraCallback } from "./elytra-command";
import { registerElytraFitCallback } from "./elytra-fit-command";
import { registerElytraVerifyCallback } from "./elytra-verify-command";
import { registerElytraInputCallback } from "./elytrainput-command";
import { initGravityCommand } from "./gravity-command";
import { registerGravityScanCallback } from "./gravity-scan-command";
import { initHoldCommand } from "./hold-command";
import { registerHoldScanCallback } from "./hold-scan-command";
import { initHookCdCommand } from "./hookcd-command";
import { initHoverStatCommand } from "./hover-stat-command";
import { initJitterCommand } from "./jitter-command";
import { registerJumpCallback } from "./jump-command";
import { initLagCommand } from "./lag-command";
import { initMagSettleCommand } from "./magsettle-command";
import { initMagStickCommand } from "./magstick-command";
import { initMotionFitCommand } from "./motionfit-command";
import { initMotionTestCommand } from "./motiontest/motiontest-command";
import { registerPhysicsScanCallback } from "./physics-scan-command";
import { initSpeedMeasure } from "./speed-measure";
import { registerSwimCallback } from "./swim-command";
import { initUseDebugCommand } from "./usedebug-command";
import { initZeroGCommand } from "./zerog-command";

export { computeJitterReport } from "./jitter-stats";
export type { JitterReport, JitterSample, AxisStats } from "./jitter-stats";

/**
 * 物理制御のデバッグ・計測用コマンドを初期化します。
 */
export function initPhysicsDebug(): void {
  // 常時監視・トグル系コマンド
  initJitterCommand();
  initLagCommand();
  initMotionFitCommand();
  initGravityCommand();
  initHoldCommand();
  initMagStickCommand();
  initMagSettleCommand();
  initHoverStatCommand();
  initZeroGCommand();
  initMotionTestCommand();
  initSpeedMeasure();
  initHookCdCommand();
  initUseDebugCommand();

  // 計測・スキャン系コールバックを登録し、prun / pcall の 2 コマンドへ統合
  registerElytraCallback();
  registerElytraFitCallback();
  registerElytraInputCallback();
  registerElytraVerifyCallback();
  registerEffectVerifyCallback();
  registerInputCallbacks();
  registerSwimCallback();
  registerJumpCallback();
  registerPhysicsScanCallback();
  registerGravityScanCallback();
  registerHoldScanCallback();
  initDebugRunner();
}
