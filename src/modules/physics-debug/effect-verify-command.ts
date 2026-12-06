import { Vector3 } from "@minecraft/server";
import { fmt, sendSeriesDetail } from "./chat-format";
import { DebugCallbackContext, registerDebugCallback } from "./debug-runner";
import {
  buildTempWaterTank,
  captureOrigin,
  DEFAULT_MEASURE_ALTITUDE,
  OriginState,
  restoreOrigin,
  restoreSavedBlocks,
  SavedBlock,
  teleportAndReset,
} from "./debug-world";
import {
  cleanupElytraEffects,
  ElytraEffectState,
  resolveElytraEffectState,
  switchElytraEffects,
  syncElytraEffects,
  verifyElytraEffects,
} from "./elytra-effect";

/**
 * 非滑空状態（空中・水中）の浮遊レベル依存・同時付与・vy===0 境界を検証するコールバック（`effectverify`）。
 */

const TAG = "EffectVerify";
const WATER_BASE_Y = 220;
const TANK_HALF_W = 2;
const TANK_HEIGHT = 12;
const SETTLE_TICKS = 4;
const MAX_EFFECT_VERIFY_TICKS = 20;
const POST_V0_SETTLE_TICKS = 2;
const VY0_TRIALS = 5;

interface Sample {
  tick: number;
  y: number;
  vy: number;
  isInWater: boolean;
}

type StageId = "vy0" | "air_lev" | "air_lev_extra" | "air_both" | "water";

interface VerifyTask {
  stage: StageId;
  label: string;
  medium: "air" | "water";
  levitationLevel: number;
  slowFalling: boolean;
  initVy: number;
  ticks: number;
}

interface LinearFit {
  count: number;
  a: number;
  b: number;
  rms: number;
  maxErr: number;
}

interface Session {
  detail: boolean;
  origin: OriginState;
  effect: ElytraEffectState;
  savedBlocks: SavedBlock[];
  tankCenter: { x: number; y: number; z: number } | null;
  queue: VerifyTask[];
  taskIndex: number;
  phase: "vy0_reset" | "vy0_read0" | "vy0_read1" | "settle" | "apply_v0" | "post_v0" | "measure";
  phaseTicks: number;
  vy0TrialsDone: number;
  vy0PendingV0: number;
  vy0Results: Array<{ v0: number; v1: number }>;
  samples: Sample[];
  runsByLabel: Map<string, { task: VerifyTask; samples: Sample[] }>;
  evaluatedStages: Set<StageId>;
  conclusions: string[];
  finished: boolean;
}

function buildInitialQueue(): VerifyTask[] {
  return [
    { stage: "vy0", label: "air_slow_vy0", medium: "air", levitationLevel: 0, slowFalling: true, initVy: 0, ticks: 1 },
    { stage: "air_lev", label: "air_lev1_dn", medium: "air", levitationLevel: 1, slowFalling: false, initVy: -0.8, ticks: 20 },
    { stage: "air_lev", label: "air_lev1_up", medium: "air", levitationLevel: 1, slowFalling: false, initVy: 0.8, ticks: 20 },
    { stage: "air_lev", label: "air_lev2_dn", medium: "air", levitationLevel: 2, slowFalling: false, initVy: -0.8, ticks: 20 },
    { stage: "air_lev", label: "air_lev2_up", medium: "air", levitationLevel: 2, slowFalling: false, initVy: 0.8, ticks: 20 },
    { stage: "air_lev", label: "air_lev5_dn", medium: "air", levitationLevel: 5, slowFalling: false, initVy: -0.8, ticks: 20 },
    { stage: "air_lev", label: "air_lev5_up", medium: "air", levitationLevel: 5, slowFalling: false, initVy: 0.8, ticks: 20 },
    { stage: "air_both", label: "air_slow_lev1_dn", medium: "air", levitationLevel: 1, slowFalling: true, initVy: -0.6, ticks: 20 },
    { stage: "air_both", label: "air_slow_lev1_up", medium: "air", levitationLevel: 1, slowFalling: true, initVy: 0.6, ticks: 20 },
    { stage: "air_both", label: "air_slow_lev2_dn", medium: "air", levitationLevel: 2, slowFalling: true, initVy: -0.6, ticks: 20 },
    { stage: "water", label: "water_lev1", medium: "water", levitationLevel: 1, slowFalling: false, initVy: 0, ticks: 25 },
    { stage: "water", label: "water_lev2", medium: "water", levitationLevel: 2, slowFalling: false, initVy: 0, ticks: 25 },
    { stage: "water", label: "water_slow_lev1", medium: "water", levitationLevel: 1, slowFalling: true, initVy: 0, ticks: 25 },
  ];
}

function teleportToMedium(ctx: DebugCallbackContext, session: Session, medium: "air" | "water"): boolean {
  const dim = session.origin.dimension;
  const cx = Math.floor(session.origin.location.x);
  const cz = Math.floor(session.origin.location.z);
  let target: Vector3;
  if (medium === "air") {
    target = { x: session.origin.location.x, y: Math.max(DEFAULT_MEASURE_ALTITUDE, session.origin.location.y), z: session.origin.location.z };
  } else {
    if (!session.tankCenter) {
      session.tankCenter = { x: cx, y: WATER_BASE_Y, z: cz };
      session.savedBlocks = buildTempWaterTank(dim, cx, WATER_BASE_Y, cz, TANK_HALF_W, TANK_HEIGHT, true);
    }
    target = { x: cx + 0.5, y: WATER_BASE_Y + 3, z: cz + 0.5 };
  }
  return teleportAndReset(ctx.player, target, dim, { x: 0, y: 0 });
}

function fitLinear(samples: Sample[]): LinearFit | null {
  const pairs: Array<{ x: number; y: number }> = [];
  for (let i = 0; i + 1 < samples.length; i++) {
    if (samples[i + 1].tick !== samples[i].tick + 1) continue;
    pairs.push({ x: samples[i].vy, y: samples[i + 1].vy });
  }
  if (pairs.length < 3) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const p of pairs) {
    sx += p.x; sy += p.y; sxx += p.x * p.x; sxy += p.x * p.y;
  }
  const n = pairs.length;
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const a = (n * sxy - sx * sy) / denom;
  const b = (sy - a * sx) / n;
  let sq = 0, maxErr = 0;
  for (const p of pairs) {
    const e = Math.abs(p.y - (a * p.x + b));
    sq += e * e;
    if (e > maxErr) maxErr = e;
  }
  return { count: n, a, b, rms: Math.sqrt(sq / n), maxErr };
}

function evalAirLevHypothesis(samplesList: Sample[][], level: number): { rms: number; maxErr: number } {
  let count = 0, sq = 0, maxErr = 0;
  for (const samples of samplesList) {
    for (let i = 0; i + 1 < samples.length; i++) {
      if (samples[i + 1].tick !== samples[i].tick + 1) continue;
      const e = Math.abs(samples[i + 1].vy - (0.784 * samples[i].vy + 0.0098 * level));
      count++; sq += e * e;
      if (e > maxErr) maxErr = e;
    }
  }
  return { rms: count > 0 ? Math.sqrt(sq / count) : Infinity, maxErr };
}

function evaluateStage(ctx: DebugCallbackContext, session: Session, stage: StageId): void {
  if (session.evaluatedStages.has(stage)) return;
  session.evaluatedStages.add(stage);

  if (stage === "vy0") {
    if (session.vy0Results.length === 0) return;
    const meanV0 = session.vy0Results.reduce((a, b) => a + b.v0, 0) / session.vy0Results.length;
    const meanV1 = session.vy0Results.reduce((a, b) => a + b.v1, 0) / session.vy0Results.length;
    const target = Math.abs(meanV0) < 0.002 ? meanV1 : meanV0;
    const verdict = Math.abs(target - -0.0098) < Math.abs(target - -0.0784) ? "下降扱い(-0.0098)" : "通常落下(-0.0784)";
    const line = `vy===0境界: v0=${fmt(meanV0, 4)} v1=${fmt(meanV1, 4)} -> ${verdict} (n=${session.vy0Results.length})`;
    session.conclusions.push(line);
    ctx.log("head", `Stage1: ${line}`);
    return;
  }

  if (stage === "air_lev") {
    let anyDeviation = false;
    for (const lv of [1, 2, 5]) {
      const dn = session.runsByLabel.get(`air_lev${lv}_dn`)?.samples ?? [];
      const up = session.runsByLabel.get(`air_lev${lv}_up`)?.samples ?? [];
      const fit = fitLinear([...dn, ...up]);
      const hyp = evalAirLevHypothesis([dn, up], lv);
      if (hyp.maxErr > 0.002) anyDeviation = true;
      const fitStr = fit ? `fit=(${fmt(fit.a, 4)}*vy + ${fmt(fit.b, 4)}, rms=${fmt(fit.rms, 4)})` : "fit=-";
      ctx.log("result", `Stage2(air_lev${lv}): ${fitStr} | 仮説(0.784,0.0098*${lv}) rms=${fmt(hyp.rms, 4)} max=${fmt(hyp.maxErr, 4)}`, true);
    }
    if (anyDeviation) {
      ctx.log("info", "動的追加: 線形仮説との差(>0.002)が出たため air_lev3 を追加検証します");
      session.queue.splice(
        session.taskIndex + 1,
        0,
        { stage: "air_lev_extra", label: "air_lev3_dn", medium: "air", levitationLevel: 3, slowFalling: false, initVy: -0.8, ticks: 20 },
        { stage: "air_lev_extra", label: "air_lev3_up", medium: "air", levitationLevel: 3, slowFalling: false, initVy: 0.8, ticks: 20 },
      );
    } else {
      session.conclusions.push("空中浮遊Lv1/2/5: 0.784*vy + 0.0098*L に一致");
      ctx.log("info", "動的スキップ: Lv1/2/5 すべて 0.784*vy + 0.0098*L と一致のため air_lev3 は省略します");
    }
    return;
  }

  if (stage === "air_lev_extra") {
    const dn = session.runsByLabel.get("air_lev3_dn")?.samples ?? [];
    const up = session.runsByLabel.get("air_lev3_up")?.samples ?? [];
    const fit = fitLinear([...dn, ...up]);
    const hyp = evalAirLevHypothesis([dn, up], 3);
    const msg = fit ? `air_lev3 fit=(${fmt(fit.a, 4)}*vy + ${fmt(fit.b, 4)}) hyp_rms=${fmt(hyp.rms, 4)}` : "air_lev3 fit=-";
    session.conclusions.push(msg);
    ctx.log("head", `Stage2+: ${msg}`);
    return;
  }

  if (stage === "air_both") {
    const runs = [
      { lv: 1, samples: session.runsByLabel.get("air_slow_lev1_dn")?.samples ?? [] },
      { lv: 1, samples: session.runsByLabel.get("air_slow_lev1_up")?.samples ?? [] },
      { lv: 2, samples: session.runsByLabel.get("air_slow_lev2_dn")?.samples ?? [] },
    ];
    const models: Array<{ id: string; fn: (vy: number, lv: number) => number }> = [
      { id: "lev_wins(0.784*vy+0.0098*L)", fn: (vy, lv) => 0.784 * vy + 0.0098 * lv },
      { id: "slow_wins", fn: (vy) => (vy <= 0 ? 0.98 * (vy - 0.01) : 0.98 * (vy - 0.08)) },
      { id: "combine(lev+slowG)", fn: (vy, lv) => 0.98 * (0.8 * vy + 0.01 * lv - (vy <= 0 ? 0.01 : 0.08)) },
    ];
    const scored = models.map((m) => {
      let n = 0, sq = 0, max = 0;
      for (const r of runs) {
        for (let i = 0; i + 1 < r.samples.length; i++) {
          if (r.samples[i + 1].tick !== r.samples[i].tick + 1) continue;
          const e = Math.abs(r.samples[i + 1].vy - m.fn(r.samples[i].vy, r.lv));
          n++; sq += e * e; if (e > max) max = e;
        }
      }
      return { id: m.id, rms: n > 0 ? Math.sqrt(sq / n) : Infinity, max };
    }).sort((a, b) => a.rms - b.rms);

    ctx.log("head", "Stage3(空中 slow+lev 同時付与)");
    for (let i = 0; i < scored.length; i++) {
      ctx.log("result", `#${i + 1} ${scored[i].id}: rms=${fmt(scored[i].rms, 4)} max=${fmt(scored[i].max, 4)}`, true);
    }
    if (scored[0]) session.conclusions.push(`空中同時付与: ${scored[0].id} (rms=${fmt(scored[0].rms, 4)})`);
    return;
  }

  if (stage === "water") {
    ctx.log("head", "Stage4(水中 浮遊・同時付与)");
    for (const label of ["water_lev1", "water_lev2", "water_slow_lev1"]) {
      const samples = session.runsByLabel.get(label)?.samples ?? [];
      const fit = fitLinear(samples);
      const last = samples[samples.length - 1];
      const fitStr = fit ? `fit=(${fmt(fit.a, 4)}*vy + ${fmt(fit.b, 4)}, rms=${fmt(fit.rms, 4)})` : "fit=-";
      const endStr = last ? `endVy=${fmt(last.vy, 4)}` : "";
      ctx.log("result", `${label}: ${fitStr} ${endStr}`, true);
      session.conclusions.push(`${label}: ${fitStr} ${endStr}`);
    }
  }
}

function cleanupSession(ctx: DebugCallbackContext, session: Session, reason?: string): void {
  if (session.finished) return;
  session.finished = true;
  cleanupElytraEffects(ctx.player, session.effect);
  if (session.savedBlocks.length > 0) restoreSavedBlocks(session.origin.dimension, session.savedBlocks);
  restoreOrigin(ctx.player, session.origin);

  ctx.log(reason ? "warn" : "head", `${reason ?? "全検証完了"} (${session.runsByLabel.size} タスク)`);
  for (const c of session.conclusions) ctx.log("result", `・${c}`, true);
  ctx.done();
}

function startTask(ctx: DebugCallbackContext, session: Session): boolean {
  const task = session.queue[session.taskIndex];
  if (!task) return false;

  session.samples = [];
  session.phaseTicks = 0;
  session.effect = switchElytraEffects(ctx.player, session.effect, task.levitationLevel, task.slowFalling);
  if (!teleportToMedium(ctx, session, task.medium)) {
    cleanupSession(ctx, session, "TP失敗のため中止しました");
    return false;
  }
  if (task.stage === "vy0") {
    session.vy0TrialsDone = 0;
    session.vy0Results = [];
    session.phase = "vy0_reset";
  } else {
    session.phase = "settle";
  }
  ctx.log("status", `(${session.taskIndex + 1}/${session.queue.length}) ${task.label} 開始`);
  return true;
}

function completeTask(ctx: DebugCallbackContext, session: Session): void {
  const task = session.queue[session.taskIndex];
  if (!task) {
    cleanupSession(ctx, session);
    return;
  }
  session.runsByLabel.set(task.label, { task, samples: session.samples });
  if (session.detail && task.stage !== "vy0") {
    sendSeriesDetail(ctx.player, TAG, `${task.label} vy (x1000)`, [
      { label: "vy", values: session.samples.map((s) => s.vy) },
    ]);
  }
  const nextTask = session.queue[session.taskIndex + 1];
  if (!nextTask || nextTask.stage !== task.stage) evaluateStage(ctx, session, task.stage);

  session.taskIndex++;
  if (session.taskIndex >= session.queue.length) {
    cleanupSession(ctx, session);
    return;
  }
  startTask(ctx, session);
}

function stepEffectVerify(ctx: DebugCallbackContext, session: Session): void {
  const player = ctx.player;
  syncElytraEffects(player, session.effect);
  const task = session.queue[session.taskIndex];
  if (!task) {
    cleanupSession(ctx, session);
    return;
  }

  if (session.phase === "vy0_reset") {
    const v = player.getVelocity();
    try { player.applyImpulse({ x: -v.x, y: -v.y, z: -v.z }); } catch {}
    session.phase = "vy0_read0";
    return;
  }
  if (session.phase === "vy0_read0") {
    session.vy0PendingV0 = player.getVelocity().y;
    session.phase = "vy0_read1";
    return;
  }
  if (session.phase === "vy0_read1") {
    session.vy0Results.push({ v0: session.vy0PendingV0, v1: player.getVelocity().y });
    session.vy0TrialsDone++;
    if (session.vy0TrialsDone >= VY0_TRIALS) completeTask(ctx, session);
    else session.phase = "vy0_reset";
    return;
  }

  if (session.phase === "settle") {
    session.phaseTicks++;
    if (!verifyElytraEffects(player, session.effect)) {
      session.effect = switchElytraEffects(
        player,
        session.effect,
        task.levitationLevel,
        task.slowFalling,
      );
      if (session.phaseTicks < MAX_EFFECT_VERIFY_TICKS) return;
      cleanupSession(ctx, session, `効果切り替えの検証に失敗したため中止しました: ${task.label}`);
      return;
    }
    if (session.phaseTicks >= SETTLE_TICKS) {
      session.phase = task.medium === "air" ? "apply_v0" : "measure";
      session.phaseTicks = 0;
    }
    return;
  }
  if (session.phase === "apply_v0") {
    const v = player.getVelocity();
    try { player.applyImpulse({ x: -v.x, y: task.initVy - v.y, z: -v.z }); } catch {}
    session.phase = "post_v0";
    session.phaseTicks = 0;
    return;
  }
  if (session.phase === "post_v0") {
    session.phaseTicks++;
    if (session.phaseTicks >= POST_V0_SETTLE_TICKS) {
      session.phase = "measure";
      session.phaseTicks = 0;
    }
    return;
  }

  session.samples.push({
    tick: session.phaseTicks,
    y: player.location.y,
    vy: player.getVelocity().y,
    isInWater: player.isInWater,
  });
  session.phaseTicks++;
  if (session.phaseTicks >= task.ticks) completeTask(ctx, session);
}

export function registerEffectVerifyCallback(): void {
  registerDebugCallback({
    name: "effectverify",
    tag: TAG,
    description: "空中・水中の浮遊レベル依存・同時付与・vy===0境界を検証します",
    start(ctx) {
      const player = ctx.player;
      if (player.isFlying || player.isGliding) {
        ctx.log("error", "飛行・滑空を解除してから実行してください");
        return null;
      }

      const session: Session = {
        detail: ctx.args.detail,
        origin: captureOrigin(player),
        effect: resolveElytraEffectState(player, "none"),
        savedBlocks: [],
        tankCenter: null,
        queue: buildInitialQueue(),
        taskIndex: 0,
        phase: "settle",
        phaseTicks: 0,
        vy0TrialsDone: 0,
        vy0PendingV0: 0,
        vy0Results: [],
        samples: [],
        runsByLabel: new Map(),
        evaluatedStages: new Set(),
        conclusions: [],
        finished: false,
      };
      ctx.log("status", `開始${session.detail ? " (detail)" : ""}: 空中・水中の浮遊/低速落下を順次自動検証します`);
      if (!startTask(ctx, session)) return null;

      return {
        step: () => stepEffectVerify(ctx, session),
        cleanup: () => cleanupSession(ctx, session, "計測を打ち切りました"),
      };
    },
  });
}
