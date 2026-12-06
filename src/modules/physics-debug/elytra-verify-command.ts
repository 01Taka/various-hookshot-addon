import { Vector3 } from "@minecraft/server";
import { motionSystem } from "../../core";
import { fmt, sendSeriesDetail } from "./chat-format";
import { DebugCallbackContext, registerDebugCallback } from "./debug-runner";
import {
  captureOrigin,
  hasElytraEquipped,
  OriginState,
  restoreOrigin,
  teleportToHighAltitude,
} from "./debug-world";
import {
  analyzeDirectionalKick,
  GlideImpulse,
  GlideSample,
  isSameLocation,
} from "./elytra-analysis";
import {
  cleanupElytraEffects,
  ElytraEffectState,
  resolveElytraEffectState,
  switchElytraEffects,
  syncElytraEffects,
  verifyElytraEffects,
} from "./elytra-effect";
import {
  buildCombinedCandidates,
  EffectModelScore,
  EffectSampleRun,
  LEV_MODEL_CANDIDATES,
  rankEffectModels,
  SLOW_MODEL_CANDIDATES,
} from "./elytra-effect-models";

/**
 * 浮遊・低速落下・横抵抗・同時付与を 1 回で段階検証するコールバック（`elytraverify`）。
 */

const TAG = "ElytraVerify";
const WAIT_GLIDE_TIMEOUT = 600;
const INPUT_CLEAR_WAIT_TICKS = 40;
const SETTLE_TICKS = 4;
const MAX_EFFECT_VERIFY_TICKS = 20;
const POST_V0_SETTLE_TICKS = 2;
const MAX_TASK_RETRIES = 2;

type StageName = "slow" | "slow_extra" | "lev1" | "lev_kick" | "lev5" | "both";

interface VerifyTask {
  stage: StageName;
  label: string;
  levitationLevel: number;
  slowFalling: boolean;
  pitch: number;
  yaw: number;
  initVelocity: Vector3;
  ticks: number;
  kick?: { frame: "x" | "z"; amount: number };
}

interface Session {
  detail: boolean;
  origin: OriginState;
  effect: ElytraEffectState;
  queue: VerifyTask[];
  taskIndex: number;
  retryCount: number;
  phase: "wait_glide" | "wait_input_clear" | "settle" | "apply_v0" | "post_v0_settle" | "measure";
  waitTicks: number;
  waitNotified: boolean;
  settleTicks: number;
  postV0Ticks: number;
  elapsed: number;
  samples: GlideSample[];
  runsByStage: Record<StageName, EffectSampleRun[]>;
  bestSlow: EffectModelScore | null;
  bestLev: EffectModelScore | null;
  bestBoth: EffectModelScore | null;
  kickSummary: string;
  stageEvaluated: Set<StageName>;
  finished: boolean;
}

function buildStage1SlowTasks(): VerifyTask[] {
  return [
    { stage: "slow", label: "slow_up(-30°,vy=+0.5)", levitationLevel: 0, slowFalling: true, pitch: -30, yaw: 0, initVelocity: { x: 0, y: 0.5, z: 0.866025 }, ticks: 30 },
    { stage: "slow", label: "slow_level_vy-(0°,vy=-0.5)", levitationLevel: 0, slowFalling: true, pitch: 0, yaw: 0, initVelocity: { x: 0, y: -0.5, z: 1.0 }, ticks: 30 },
    { stage: "slow", label: "slow_dive(+60°,vy=-0.866)", levitationLevel: 0, slowFalling: true, pitch: 60, yaw: 0, initVelocity: { x: 0, y: -0.866025, z: 0.5 }, ticks: 30 },
  ];
}

function buildStage2Lev1Tasks(): VerifyTask[] {
  return [
    { stage: "lev1", label: "lev1_up(-30°,vy=+0.5)", levitationLevel: 1, slowFalling: false, pitch: -30, yaw: 0, initVelocity: { x: 0, y: 0.5, z: 0.866025 }, ticks: 30 },
    { stage: "lev1", label: "lev1_level(0°,vy=0)", levitationLevel: 1, slowFalling: false, pitch: 0, yaw: 0, initVelocity: { x: 0, y: 0, z: 1.0 }, ticks: 30 },
    { stage: "lev1", label: "lev1_dive(+60°,vy=-0.866)", levitationLevel: 1, slowFalling: false, pitch: 60, yaw: 0, initVelocity: { x: 0, y: -0.866025, z: 0.5 }, ticks: 30 },
    { stage: "lev1", label: "lev1_kick_x(0°,v=2.5)", levitationLevel: 1, slowFalling: false, pitch: 0, yaw: 0, initVelocity: { x: 0, y: 0, z: 2.5 }, ticks: 42, kick: { frame: "x", amount: 0.4 } },
  ];
}

function buildStage4BothTasks(): VerifyTask[] {
  return [
    { stage: "both", label: "both_level_vy-(0°,vy=-0.5)", levitationLevel: 1, slowFalling: true, pitch: 0, yaw: 0, initVelocity: { x: 0, y: -0.5, z: 1.0 }, ticks: 30 },
    { stage: "both", label: "both_dive(+60°,vy=-0.866)", levitationLevel: 1, slowFalling: true, pitch: 60, yaw: 0, initVelocity: { x: 0, y: -0.866025, z: 0.5 }, ticks: 30 },
  ];
}

function printTopScores(ctx: DebugCallbackContext, title: string, scores: EffectModelScore[], limit = 2): void {
  ctx.log("head", title);
  for (let i = 0; i < Math.min(limit, scores.length); i++) {
    const s = scores[i];
    const pct = s.count > 0 ? ((s.within001 / s.count) * 100).toFixed(0) : "0";
    ctx.log(
      "result",
      `#${i + 1} ${s.id}: rms=${fmt(s.rmsErr, 4)} max=${fmt(s.maxErr, 4)} <=1m:${s.within001}/${s.count}(${pct}%) [${s.description}]`,
      true,
    );
  }
}

function evaluateCompletedStage(ctx: DebugCallbackContext, session: Session, stage: StageName): void {
  if (session.stageEvaluated.has(stage)) return;
  session.stageEvaluated.add(stage);

  if (stage === "slow") {
    const scores = rankEffectModels(session.runsByStage.slow, SLOW_MODEL_CANDIDATES);
    session.bestSlow = scores[0] ?? null;
    printTopScores(ctx, "Stage1(slow) 判定", scores);

    const top = scores[0];
    const second = scores[1];
    const ambiguous = !top || !second || top.maxErr > 0.002 || second.rmsErr - top.rmsErr < 0.0015;
    const insertAt = session.taskIndex + 1;
    const added: VerifyTask[] = [];
    if (ambiguous) {
      ctx.log("info", "動的追加: 境界判定を明確化するため slow_boundary(0°,vy=+0.12) を追加します");
      added.push({ stage: "slow_extra", label: "slow_boundary(0°,vy=+0.12)", levitationLevel: 0, slowFalling: true, pitch: 0, yaw: 0, initVelocity: { x: 0, y: 0.12, z: 1.0 }, ticks: 30 });
    } else {
      ctx.log("info", `動的スキップ: slow モデルが明確（${top.id}）、境界追加は省略します`);
    }
    added.push(...buildStage2Lev1Tasks());
    session.queue.splice(insertAt, 0, ...added);
    return;
  }

  if (stage === "slow_extra") {
    const combined = [...session.runsByStage.slow, ...session.runsByStage.slow_extra];
    const scores = rankEffectModels(combined, SLOW_MODEL_CANDIDATES);
    session.bestSlow = scores[0] ?? null;
    printTopScores(ctx, "Stage1+(slow統合) 再判定", scores);
    return;
  }

  if (stage === "lev1") {
    const modelRuns = session.runsByStage.lev1.filter((r) => !r.label.includes("kick"));
    const scores = rankEffectModels(modelRuns, LEV_MODEL_CANDIDATES);
    session.bestLev = scores[0] ?? null;
    printTopScores(ctx, "Stage2(lev1) 順序候補判定", scores);

    const kickRun = session.runsByStage.lev1.find((r) => r.label.includes("kick_x"));
    let abnormalKickX = false;
    if (kickRun) {
      const rep = analyzeDirectionalKick(kickRun.samples, { x: 1, y: 0, z: 0 });
      const dragMean = rep.axisDrag?.mean ?? NaN;
      const effMean = rep.nextLinearEff?.mean ?? NaN;
      session.kickSummary = `lev1 x'/x=${Number.isFinite(dragMean) ? fmt(dragMean, 4) : "-"} 線形I=${Number.isFinite(effMean) ? fmt(effMean, 3) : "-"}`;
      ctx.log("head", `Stage2(kick_x): ${session.kickSummary}`);
      if (Number.isFinite(dragMean) && dragMean < 0.85) abnormalKickX = true;
    }

    const insertAt = session.taskIndex + 1;
    const dynamicTasks: VerifyTask[] = [];

    if (abnormalKickX) {
      ctx.log("info", "動的追加: x'/x<0.85 のため lev2_kick_x と lev1_kick_z を追加検証します");
      dynamicTasks.push(
        { stage: "lev_kick", label: "lev2_kick_x(0°,v=2.5)", levitationLevel: 2, slowFalling: false, pitch: 0, yaw: 0, initVelocity: { x: 0, y: 0, z: 2.5 }, ticks: 42, kick: { frame: "x", amount: 0.4 } },
        { stage: "lev_kick", label: "lev1_kick_z(0°,v=2.5)", levitationLevel: 1, slowFalling: false, pitch: 0, yaw: 0, initVelocity: { x: 0, y: 0, z: 2.5 }, ticks: 42, kick: { frame: "z", amount: 0.4 } },
      );
    } else {
      ctx.log("info", "動的スキップ: kick_x が通常範囲（~0.891）のため追加横抵抗計測は省略します");
    }

    const top = scores[0];
    const second = scores[1];
    const needLev5 = !top || !second || top.maxErr > 0.0015 || second.rmsErr - top.rmsErr < 0.002;
    if (needLev5) {
      ctx.log("info", "動的追加: 演算順序を確定するため高レベル lev5（-30°/+60°）を追加します");
      dynamicTasks.push(
        { stage: "lev5", label: "lev5_up(-30°,vy=+0.5)", levitationLevel: 5, slowFalling: false, pitch: -30, yaw: 0, initVelocity: { x: 0, y: 0.5, z: 0.866025 }, ticks: 30 },
        { stage: "lev5", label: "lev5_dive(+60°,vy=-1.0)", levitationLevel: 5, slowFalling: false, pitch: 60, yaw: 0, initVelocity: { x: 0, y: -1.0, z: 0.5 }, ticks: 30 },
      );
    } else {
      ctx.log("info", "動的スキップ: lev1 だけで一意に確定したため lev5 は省略します");
    }

    dynamicTasks.push(...buildStage4BothTasks());
    session.queue.splice(insertAt, 0, ...dynamicTasks);
    return;
  }

  if (stage === "lev_kick") {
    const parts: string[] = [];
    for (const r of session.runsByStage.lev_kick) {
      const isZ = r.label.includes("kick_z");
      const axis = isZ ? "z" : "x";
      const rep = analyzeDirectionalKick(r.samples, isZ ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 });
      parts.push(`${r.label} ${axis}'/${axis}=${rep.axisDrag ? fmt(rep.axisDrag.mean, 4) : "-"}`);
    }
    session.kickSummary = `${session.kickSummary} | ${parts.join(", ")}`;
    ctx.log("head", `Stage3(追加kick): ${parts.join(", ")}`);
    return;
  }

  if (stage === "lev5") {
    const lev1Clean = session.runsByStage.lev1.filter((r) => !r.label.includes("kick"));
    const combined = [...lev1Clean, ...session.runsByStage.lev5];
    const scores = rankEffectModels(combined, LEV_MODEL_CANDIDATES);
    session.bestLev = scores[0] ?? null;
    printTopScores(ctx, "Stage3(lev1+lev5統合) 確定判定", scores, 3);
    return;
  }

  if (stage === "both") {
    const bestSlowId = session.bestSlow?.id ?? "slow_always_001";
    const bestLevId = session.bestLev?.id ?? "lev_with_gravity";
    const scores = rankEffectModels(session.runsByStage.both, buildCombinedCandidates(bestLevId, bestSlowId));
    session.bestBoth = scores[0] ?? null;
    printTopScores(ctx, "Stage4(lev1+slow 優先順位) 判定", scores);
  }
}

function cleanupSession(ctx: DebugCallbackContext, session: Session, reason?: string): void {
  if (session.finished) return;
  session.finished = true;
  cleanupElytraEffects(ctx.player, session.effect);
  restoreOrigin(ctx.player, session.origin);

  const totalRuns =
    session.runsByStage.slow.length +
    session.runsByStage.slow_extra.length +
    session.runsByStage.lev1.length +
    session.runsByStage.lev_kick.length +
    session.runsByStage.lev5.length +
    session.runsByStage.both.length;

  ctx.log(reason ? "warn" : "head", `${reason ?? "全動的検証完了"}: ${totalRuns} タスク記録`);
  if (session.bestSlow) {
    ctx.log("result", `・低速落下結論: ${session.bestSlow.id} (rms=${fmt(session.bestSlow.rmsErr, 4)}, max=${fmt(session.bestSlow.maxErr, 4)})`, true);
  }
  if (session.bestLev) {
    ctx.log("result", `・浮遊結論: ${session.bestLev.id} (rms=${fmt(session.bestLev.rmsErr, 4)}, max=${fmt(session.bestLev.maxErr, 4)})`, true);
  }
  if (session.kickSummary) {
    ctx.log("result", `・横抵抗確認: ${session.kickSummary}`, true);
  }
  if (session.bestBoth) {
    ctx.log("result", `・同時付与結論: ${session.bestBoth.id} (rms=${fmt(session.bestBoth.rmsErr, 4)}, max=${fmt(session.bestBoth.maxErr, 4)})`, true);
  }
  ctx.done();
}

function startCurrentTask(ctx: DebugCallbackContext, session: Session): boolean {
  const task = session.queue[session.taskIndex];
  if (!task) return false;

  session.samples = [];
  session.elapsed = 0;
  session.settleTicks = 0;
  session.postV0Ticks = 0;
  session.waitTicks = 0;
  session.waitNotified = false;
  session.effect = switchElytraEffects(ctx.player, session.effect, task.levitationLevel, task.slowFalling);

  const y = teleportToHighAltitude(ctx.player, session.origin, task.pitch, task.yaw);
  if (y === null) {
    cleanupSession(ctx, session, "TP失敗のため中止しました");
    return false;
  }
  ctx.log("status", `(${session.taskIndex + 1}/${session.queue.length}) ${task.label} 開始`);
  return true;
}

function completeCurrentTask(ctx: DebugCallbackContext, session: Session): void {
  const task = session.queue[session.taskIndex];
  if (!task) {
    cleanupSession(ctx, session);
    return;
  }
  session.runsByStage[task.stage].push({
    label: task.label,
    levitationLevel: task.levitationLevel,
    slowFalling: task.slowFalling,
    samples: session.samples,
  });

  if (session.detail) {
    sendSeriesDetail(ctx.player, TAG, `${task.label} vx,vy,vz (x1000)`, [
      { label: "vx", values: session.samples.map((s) => s.velocity.x) },
      { label: "vy", values: session.samples.map((s) => s.velocity.y) },
      { label: "vz", values: session.samples.map((s) => s.velocity.z) },
    ]);
  }

  const nextTask = session.queue[session.taskIndex + 1];
  if (!nextTask || nextTask.stage !== task.stage) {
    evaluateCompletedStage(ctx, session, task.stage);
  }

  session.taskIndex++;
  session.retryCount = 0;
  if (session.taskIndex >= session.queue.length) {
    cleanupSession(ctx, session);
    return;
  }
  if (startCurrentTask(ctx, session)) {
    session.phase = "settle";
  }
}

function stepVerify(ctx: DebugCallbackContext, session: Session): void {
  const player = ctx.player;
  syncElytraEffects(player, session.effect);
  const gliding = player.isGliding;
  const task = session.queue[session.taskIndex];
  if (!task) {
    cleanupSession(ctx, session);
    return;
  }

  if (session.phase === "wait_glide") {
    if (gliding) {
      const y = teleportToHighAltitude(player, session.origin, task.pitch, task.yaw);
      if (y === null) {
        cleanupSession(ctx, session, "TP失敗のため中止しました");
        return;
      }
      session.phase = "wait_input_clear";
      session.waitTicks = 0;
      ctx.log("status", `滑空を検知、y=${Math.round(y)} へ TP しました。2秒後に検証を開始します（操作を離してください）`);
      return;
    }
    session.waitTicks++;
    if (session.waitTicks >= WAIT_GLIDE_TIMEOUT) cleanupSession(ctx, session, "滑空開始待ちがタイムアウトしました");
    return;
  }

  if (session.phase === "wait_input_clear") {
    if (!gliding) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      return;
    }
    session.waitTicks++;
    if (session.waitTicks >= INPUT_CLEAR_WAIT_TICKS && startCurrentTask(ctx, session)) {
      session.phase = "settle";
    }
    return;
  }

  if (session.phase === "settle") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      if (!session.waitNotified) {
        session.waitNotified = true;
        ctx.log("warn", "滑空が解除されました。ジャンプで再滑空してください");
      }
      return;
    }
    session.settleTicks++;
    if (!verifyElytraEffects(player, session.effect)) {
      session.effect = switchElytraEffects(
        player,
        session.effect,
        task.levitationLevel,
        task.slowFalling,
      );
      if (session.settleTicks < MAX_EFFECT_VERIFY_TICKS) return;
      cleanupSession(ctx, session, `効果切り替えの検証に失敗したため中止しました: ${task.label}`);
      return;
    }
    if (session.settleTicks >= SETTLE_TICKS) session.phase = "apply_v0";
    return;
  }

  if (session.phase === "apply_v0") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      return;
    }
    const cur = player.getVelocity();
    try {
      player.applyImpulse({ x: task.initVelocity.x - cur.x, y: task.initVelocity.y - cur.y, z: task.initVelocity.z - cur.z });
    } catch {}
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
    session.phase = "wait_glide";
    session.waitTicks = 0;
    return;
  }

  const rot = player.getRotation();
  const loc = { ...player.location };
  const prev = session.samples[session.samples.length - 1];
  const isStale = prev !== undefined && isSameLocation(prev.location, loc);

  if (isStale && session.retryCount < MAX_TASK_RETRIES) {
    session.retryCount++;
    ctx.log("status", `stale 検知のため即再計測 (${session.retryCount}/${MAX_TASK_RETRIES}): ${task.label}`);
    if (startCurrentTask(ctx, session)) session.phase = "settle";
    return;
  }

  const sample: GlideSample = {
    tick: session.elapsed,
    location: loc,
    velocity: player.getVelocity(),
    pitch: rot.x,
    yaw: rot.y,
    isGliding: gliding,
    isOnGround: player.isOnGround,
    isInWater: player.isInWater,
    isFlying: player.isFlying,
    impulse: null,
    lagLevel: motionSystem.getLagLevel(player),
  };

  if (task.kick) {
    let sign = 0;
    if (session.elapsed === 2 || session.elapsed === 22) sign = 1;
    else if (session.elapsed === 12 || session.elapsed === 32) sign = -1;
    if (sign !== 0) {
      const dir: Vector3 = task.kick.frame === "x" ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
      const amt = task.kick.amount * sign;
      try {
        player.applyImpulse({ x: dir.x * amt, y: 0, z: dir.z * amt });
      } catch {}
      const imp: GlideImpulse = { dir, amount: amt, label: task.kick.frame };
      sample.impulse = imp;
    }
  }

  session.samples.push(sample);
  session.elapsed++;
  if (session.elapsed >= task.ticks) completeCurrentTask(ctx, session);
}

export function registerElytraVerifyCallback(): void {
  registerDebugCallback({
    name: "elytraverify",
    tag: TAG,
    description: "浮遊・低速落下・横抵抗・同時付与を段階検証します",
    start(ctx) {
      const player = ctx.player;
      if (!hasElytraEquipped(player)) {
        ctx.log("error", "チェストスロットにエリトラ（minecraft:elytra）を装備してから実行してください");
        return null;
      }

      const session: Session = {
        detail: ctx.args.detail,
        origin: captureOrigin(player),
        effect: resolveElytraEffectState(player, "none"),
        queue: buildStage1SlowTasks(),
        taskIndex: 0,
        retryCount: 0,
        phase: "wait_glide",
        waitTicks: 0,
        waitNotified: false,
        settleTicks: 0,
        postV0Ticks: 0,
        elapsed: 0,
        samples: [],
        runsByStage: { slow: [], slow_extra: [], lev1: [], lev_kick: [], lev5: [], both: [] },
        bestSlow: null,
        bestLev: null,
        bestBoth: null,
        kickSummary: "",
        stageEvaluated: new Set(),
        finished: false,
      };

      if (player.isGliding) {
        if (!startCurrentTask(ctx, session)) return null;
        session.phase = "settle";
      } else {
        ctx.log("status", `開始${session.detail ? " (detail)" : ""}: 滑空状態になるまで待機します（滑空開始後に y=5000 へ TP して Stage1 から動的検証を実行）`);
      }

      return {
        step: () => stepVerify(ctx, session),
        cleanup: () => cleanupSession(ctx, session, "検証を打ち切りました"),
      };
    },
  });
}
