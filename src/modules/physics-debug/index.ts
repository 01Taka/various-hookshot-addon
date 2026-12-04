import { initAgHoverCommand } from "./aghover-command";
import { initGravityCommand } from "./gravity-command";
import { initGravityScanCommand } from "./gravity-scan-command";
import { initHoldCommand } from "./hold-command";
import { initHoldScanCommand } from "./hold-scan-command";
import { initHoverCycleCommand } from "./hovercycle-command";
import { initHoverLagCommand } from "./hoverlag-command";
import { initHoverSlowCommand } from "./hoverslow-command";
import { initHoverStatCommand } from "./hover-stat-command";
import { initJitterCommand } from "./jitter-command";
import { initMagSettleCommand } from "./magsettle-command";
import { initMagStickCommand } from "./magstick-command";
import { initMotionModeCommand } from "./motionmode-command";
import { initMotionTestCommand } from "./motiontest/motiontest-command";
import { initPhysicsScanCommand } from "./physics-scan-command";
import { initZeroGCommand } from "./zerog-command";

export { computeJitterReport } from "./jitter-stats";
export type { JitterReport, JitterSample, AxisStats } from "./jitter-stats";

/**
 * 物理制御のデバッグ・計測用コマンドを初期化します。
 */
export function initPhysicsDebug(): void {
  initJitterCommand();
  initGravityCommand();
  initGravityScanCommand();
  initHoldCommand();
  initHoldScanCommand();
  initMagStickCommand();
  initMagSettleCommand();
  initPhysicsScanCommand();
  initHoverStatCommand();
  initHoverCycleCommand();
  initHoverLagCommand();
  initHoverSlowCommand();
  initAgHoverCommand();
  initMotionModeCommand();
  initZeroGCommand();
  initMotionTestCommand();
}
