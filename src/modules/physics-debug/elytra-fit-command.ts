import { Player, Vector3 } from "@minecraft/server";
import { motionSystem } from "../../core";
import { fmt, milli } from "./chat-format";
import { argNum, argStr, DebugCallbackContext, registerDebugCallback } from "./debug-runner";
import {
  captureOrigin,
  hasElytraEquipped,
  OriginState,
  restoreOrigin,
  teleportToHighAltitude,
} from "./debug-world";
import { GlideSample } from "./elytra-analysis";
import {
  cleanupElytraEffects,
  ElytraEffectState,
  formatElytraEffectTag,
  resolveElytraEffectState,
  syncElytraEffects,
} from "./elytra-effect";
import { ElytraFitReport, evaluateElytraModel } from "./elytra-model";

/**
 * Java 版エリトラ更新式の残差検証コールバック（`elytrafit`）。
 *
 *   /various_hookshot_addon:pcall elytrafit "[mode] [ticks] [effect]" [detail]
 *   例: pcall elytrafit "scan 40 lev1" true / pcall elytrafit "mode=free ticks=80"
 */

const TAG = "ElytraFit";
const MODE_VALUES = ["scan", "free"] as const;
type Mode = (typeof MODE_VALUES)[number];

const DEFAULT_SCAN_TICKS = 40;
const DEFAULT_FREE_TICKS = 80;
const MIN_TICKS = 10;
const MAX_TICKS = 200;
const WAIT_GLIDE_TIMEOUT = 600;
const INPUT_CLEAR_WAIT_TICKS = 40;
const SETTLE_TICKS = 3;
const POST_V0_SETTLE_TICKS = 2;
const DETAIL_TICKS_PER_LINE = 5;

interface FitPattern {
  label: string;
  pitch: number;
  yaw: number;
  initVelocity: Vector3;
}

const FIT_PATTERNS: FitPattern[] = [
  { label: "up(-30°)", pitch: -30, yaw: 0, initVelocity: { x: 0, y: 0.5, z: 0.866025 } },
  { label: "level(0°)", pitch: 0, yaw: 0, initVelocity: { x: 0, y: 0, z: 1.0 } },
  { label: "level_vy-(0°,vy=-0.5)", pitch: 0, yaw: 0, initVelocity: { x: 0, y: -0.5, z: 1.0 } },
  { label: "down(+30°)", pitch: 30, yaw: 0, initVelocity: { x: 0, y: -0.5, z: 0.866025 } },
  { label: "dive(+60°)", pitch: 60, yaw: 0, initVelocity: { x: 0, y: -0.866025, z: 0.5 } },
  { label: "yaw45(0°,y=45°)", pitch: 0, yaw: 45, initVelocity: { x: -0.707107, y: 0, z: 0.707107 } },
];

interface Session {
  mode: Mode;
  totalTicks: number;
  detail: boolean;
  effect: ElytraEffectState;
  origin: OriginState | null;
  patternIndex: number;
  phase: "wait_glide" | "wait_input_clear" | "settle" | "apply_v0" | "post_v0_settle" | "measure";
  waitTicks: number;
  waitNotified: boolean;
  settleTicks: number;
  postV0Ticks: number;
  elapsed: number;
  samples: GlideSample[];
  completedCount: number;
  finished: boolean;
}

function sendResidualDetail(ctx: DebugCallbackContext, label: string, r: ElytraFitReport): void {
  if (r.rows.length === 0) return;
  ctx.log("head", `detail (x1000) ${label} ex,ey,ez,|e| (<=1 で0.001以下)`);
  for (let i = 0; i < r.rows.length; i += DETAIL_TICKS_PER_LINE) {
    const chunk = r.rows
      .slice(i, i + DETAIL_TICKS_PER_LINE)
      .map((x) => `${milli(x.ex)},${milli(x.ey)},${milli(x.ez)},${milli(x.eNorm)}`)
      .join(" / ");
    ctx.log("detail", `t${r.rows[i].tick} ${chunk}`, true);
  }
}

function reportPattern(ctx: DebugCallbackContext, label: string, samples: GlideSample[], detail: boolean): void {
  const r = evaluateElytraModel(samples);
  if (r.count === 0) {
    ctx.log("result", `${label} 有効ペアなし (stale=${r.stalePairs})`, true);
    return;
  }
  const verdict = r.maxErr <= 0.001 ? "PASS(<=0.001)" : "NG(>0.001)";
  ctx.log(
    "result",
    `${label} n=${r.count} ${verdict} | max=${fmt(r.maxErr, 4)} rms=${fmt(r.rmsErr, 4)} <=1m:${r.within001}/${r.count} | ` +
      `maxXYZ=(${fmt(r.maxAbsX, 4)},${fmt(r.maxAbsY, 4)},${fmt(r.maxAbsZ, 4)}) ` +
      `bias=(${fmt(r.meanErrX, 4)},${fmt(r.meanErrY, 4)},${fmt(r.meanErrZ, 4)}) ` +
      `lag=${r.lag.min}..${r.lag.max}(>${r.lag.nonZero},st=${r.stalePairs})`,
    true,
  );
  if (detail) sendResidualDetail(ctx, label, r);
}

function cleanupSession(ctx: DebugCallbackContext, session: Session, reason?: string): void {
  if (session.finished) return;
  session.finished = true;
  cleanupElytraEffects(ctx.player, session.effect);
  if (session.origin) restoreOrigin(ctx.player, session.origin);

  const effTag = formatElytraEffectTag(session.effect);
  if (session.mode === "scan") {
    if (reason && session.samples.length >= 2) {
      const cur = FIT_PATTERNS[session.patternIndex];
      if (cur) {
        reportPattern(ctx, cur.label, session.samples, session.detail);
        session.completedCount++;
      }
    }
    ctx.log(
      reason ? "warn" : "head",
      `${reason ?? `検証完了${effTag}`}: ${session.completedCount}/${FIT_PATTERNS.length} パターン完了`,
    );
  } else {
    ctx.log(reason ? "warn" : "head", `${reason ?? `検証完了${effTag}`}: サンプル=${session.samples.length}t`);
    reportPattern(ctx, "free", session.samples, session.detail);
  }
  ctx.done();
}

function advancePattern(ctx: DebugCallbackContext, session: Session): void {
  const cur = FIT_PATTERNS[session.patternIndex];
  if (cur && session.samples.length >= 2) {
    reportPattern(ctx, cur.label, session.samples, session.detail);
    session.completedCount++;
  }
  session.patternIndex++;
  if (session.patternIndex >= FIT_PATTERNS.length) {
    cleanupSession(ctx, session);
    return;
  }

  const next = FIT_PATTERNS[session.patternIndex];
  session.samples = [];
  session.elapsed = 0;
  session.settleTicks = 0;
  session.postV0Ticks = 0;
  session.waitTicks = 0;
  session.waitNotified = false;
  if (session.origin) {
    const y = teleportToHighAltitude(ctx.player, session.origin, next.pitch, next.yaw);
    if (y === null) {
      cleanupSession(ctx, session, "TP失敗のため中止しました");
      return;
    }
  }
  session.phase = "settle";
}

function stepFit(ctx: DebugCallbackContext, session: Session): void {
  const player = ctx.player;
  syncElytraEffects(player, session.effect);
  const gliding = player.isGliding;

  if (session.phase === "wait_glide") {
    if (gliding) {
      if (session.mode === "scan" && session.origin) {
        const cur = FIT_PATTERNS[session.patternIndex];
        const y = teleportToHighAltitude(
          player,
          session.origin,
          cur ? cur.pitch : player.getRotation().x,
          cur ? cur.yaw : player.getRotation().y,
        );
        if (y === null) {
          cleanupSession(ctx, session, "TP失敗のため中止しました");
          return;
        }
        session.phase = "wait_input_clear";
        session.waitTicks = 0;
        ctx.log("status", `滑空を検知、y=${Math.round(y)} へ TP しました。2 秒後に再 TP して検証を開始します（操作を離してください）`);
        return;
      }
      session.phase = "measure";
      if (!session.waitNotified) ctx.log("status", "滑空を検知、記録を開始します");
      return;
    }
    session.waitTicks++;
    if (session.waitTicks >= WAIT_GLIDE_TIMEOUT) {
      cleanupSession(ctx, session, "滑空開始待ちがタイムアウトしました");
    }
    return;
  }

  if (session.phase === "wait_input_clear") {
    if (!gliding) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      session.waitNotified = true;
      ctx.log("warn", "滑空が解除されました。ジャンプで再滑空してください");
      return;
    }
    session.waitTicks++;
    if (session.waitTicks >= INPUT_CLEAR_WAIT_TICKS) {
      if (session.origin) {
        const cur = FIT_PATTERNS[session.patternIndex];
        const y = teleportToHighAltitude(
          player,
          session.origin,
          cur ? cur.pitch : player.getRotation().x,
          cur ? cur.yaw : player.getRotation().y,
        );
        if (y === null) {
          cleanupSession(ctx, session, "TP失敗のため中止しました");
          return;
        }
      }
      session.phase = "settle";
      session.settleTicks = 0;
      ctx.log("status", "再 TP 完了、残差検証を開始します");
    }
    return;
  }

  if (session.phase === "settle") {
    if (!gliding) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      if (!session.waitNotified) {
        session.waitNotified = true;
        ctx.log("warn", "滑空が解除されました。ジャンプで再滑空してください");
      }
      return;
    }
    if (player.isOnGround) {
      cleanupSession(ctx, session, "接地により終了");
      return;
    }
    session.settleTicks++;
    if (session.settleTicks >= SETTLE_TICKS) session.phase = "apply_v0";
    return;
  }

  if (session.phase === "apply_v0") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      return;
    }
    const pat = FIT_PATTERNS[session.patternIndex];
    if (pat) {
      const cur = player.getVelocity();
      try {
        player.applyImpulse({
          x: pat.initVelocity.x - cur.x,
          y: pat.initVelocity.y - cur.y,
          z: pat.initVelocity.z - cur.z,
        });
      } catch {}
    }
    session.postV0Ticks = 0;
    session.phase = "post_v0_settle";
    return;
  }

  if (session.phase === "post_v0_settle") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      return;
    }
    session.postV0Ticks++;
    if (session.postV0Ticks >= POST_V0_SETTLE_TICKS) session.phase = "measure";
    return;
  }

  if (!gliding || player.isOnGround) {
    if (session.mode === "scan" && session.samples.length >= 2) {
      advancePattern(ctx, session);
      return;
    }
    cleanupSession(ctx, session, player.isOnGround ? "接地により終了" : "滑空終了により終了");
    return;
  }

  const rot = player.getRotation();
  session.samples.push({
    tick: session.elapsed,
    location: { ...player.location },
    velocity: player.getVelocity(),
    pitch: rot.x,
    yaw: rot.y,
    isGliding: gliding,
    isOnGround: player.isOnGround,
    isInWater: player.isInWater,
    isFlying: player.isFlying,
    impulse: null,
    lagLevel: motionSystem.getLagLevel(player),
  });
  session.elapsed++;

  if (session.elapsed >= session.totalTicks) {
    if (session.mode === "scan") advancePattern(ctx, session);
    else cleanupSession(ctx, session);
  }
}

export function registerElytraFitCallback(): void {
  registerDebugCallback({
    name: "elytrafit",
    tag: TAG,
    description: "Java版エリトラ更新式の残差を検証します（args: [mode] [ticks] [effect]）",
    start(ctx) {
      const player = ctx.player;
      if (!hasElytraEquipped(player)) {
        ctx.log("error", "チェストスロットにエリトラ（minecraft:elytra）を装備してから実行してください");
        return null;
      }

      const modeParam = argStr(ctx.args, "mode", 0);
      const mode: Mode = (MODE_VALUES as readonly string[]).includes(modeParam ?? "")
        ? (modeParam as Mode)
        : "scan";
      const defaultTicks = mode === "scan" ? DEFAULT_SCAN_TICKS : DEFAULT_FREE_TICKS;
      const ticksParam = argNum(ctx.args, "ticks", 1);
      const totalTicks = Math.min(MAX_TICKS, Math.max(MIN_TICKS, Math.floor(ticksParam ?? defaultTicks)));
      const effectParam = argStr(ctx.args, "effect", 2);
      const effect = resolveElytraEffectState(player, effectParam);
      const wasGliding = player.isGliding;

      let savedOrigin: OriginState | null = null;
      if (mode === "scan") {
        savedOrigin = captureOrigin(player);
        if (wasGliding) {
          const first = FIT_PATTERNS[0];
          const y = teleportToHighAltitude(player, savedOrigin, first.pitch, first.yaw);
          if (y === null) {
            cleanupElytraEffects(player, effect);
            return null;
          }
        }
      }

      const session: Session = {
        mode,
        totalTicks,
        detail: ctx.args.detail,
        effect,
        origin: savedOrigin,
        patternIndex: 0,
        phase: mode === "scan" ? (wasGliding ? "settle" : "wait_glide") : wasGliding ? "measure" : "wait_glide",
        waitTicks: 0,
        waitNotified: false,
        settleTicks: 0,
        postV0Ticks: 0,
        elapsed: 0,
        samples: [],
        completedCount: 0,
        finished: false,
      };

      const effTag = formatElytraEffectTag(effect);
      const note =
        mode === "scan"
          ? wasGliding
            ? `自動検証開始 (${FIT_PATTERNS.length} パターン × ${totalTicks}t)`
            : `滑空状態になるまで待機します（滑空開始後に y=5000 へ TP して ${FIT_PATTERNS.length} パターンを検証）`
          : wasGliding
            ? `手動滑空を記録開始 (${totalTicks}t)`
            : `滑空開始を待機しています (${totalTicks}t)`;
      ctx.log("status", `${mode}${effTag}${session.detail ? " detail" : ""}: ${note}`);

      return {
        step: () => stepFit(ctx, session),
        cleanup: () => cleanupSession(ctx, session, "計測を打ち切りました"),
      };
    },
  });
}
