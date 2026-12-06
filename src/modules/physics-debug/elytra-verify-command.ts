import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Dimension,
  EquipmentSlot,
  Player,
  system,
  Vector2,
  Vector3,
  world,
} from "@minecraft/server";
import { MOTION_OWNERS, motionSystem } from "../../core";
import { getEquipmentItem } from "../../lib/addon-utils/item/equipment.utils";
import { CHAT_BODY, CHAT_HEAD, fmt, sendSeriesDetail } from "./chat-format";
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
 * 浮遊（levitation）・低速落下（slow_falling）・横抵抗・同時付与優先順位を
 * 1 回の実行で段階的に検証し、途中結果に応じて次の検証内容を動的に切り替えるコマンド。
 *
 *   /various_hookshot_addon:elytraverify [detail]
 *
 * ステージ構成（結果に応じて動的に追加・スキップ）：
 *   1. slow: 低速落下（vy>0 vs vy<=0、必要なら境界跨ぎ slow_boundary を動的追加）
 *   2. lev1: 浮遊 Lv1（演算順序の候補評価 + kick_x 異常減衰の有無確認）
 *   3. lev_kick / lev5: 必要時のみ動的追加（kick_x<0.85 なら lev2_kick_x/lev1_kick_z、僅差なら lev5）
 *   4. both: 浮遊 Lv1 + 低速落下の同時付与時の優先順位判定
 */

const COMMAND_NAME = "various_hookshot_addon:elytraverify";
const TAG = "ElytraVerify";

const MEASURE_ALTITUDE = 5000;
const WAIT_GLIDE_TIMEOUT = 600;
const INPUT_CLEAR_WAIT_TICKS = 40;
const SETTLE_TICKS = 3;
const POST_V0_SETTLE_TICKS = 2;
const RESISTANCE_TICKS = 100;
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

interface OriginState {
  location: Vector3;
  rotation: Vector2;
  dimension: Dimension;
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
}

const sessions = new Map<string, Session>();
let initialized = false;

function hasElytraEquipped(player: Player): boolean {
  return getEquipmentItem(player, EquipmentSlot.Chest)?.typeId === "minecraft:elytra";
}

function buildStage1SlowTasks(): VerifyTask[] {
  return [
    {
      stage: "slow",
      label: "slow_up(-30°,vy=+0.5)",
      levitationLevel: 0,
      slowFalling: true,
      pitch: -30,
      yaw: 0,
      initVelocity: { x: 0, y: 0.5, z: 0.866025 },
      ticks: 30,
    },
    {
      stage: "slow",
      label: "slow_level_vy-(0°,vy=-0.5)",
      levitationLevel: 0,
      slowFalling: true,
      pitch: 0,
      yaw: 0,
      initVelocity: { x: 0, y: -0.5, z: 1.0 },
      ticks: 30,
    },
    {
      stage: "slow",
      label: "slow_dive(+60°,vy=-0.866)",
      levitationLevel: 0,
      slowFalling: true,
      pitch: 60,
      yaw: 0,
      initVelocity: { x: 0, y: -0.866025, z: 0.5 },
      ticks: 30,
    },
  ];
}

function buildStage2Lev1Tasks(): VerifyTask[] {
  return [
    {
      stage: "lev1",
      label: "lev1_up(-30°,vy=+0.5)",
      levitationLevel: 1,
      slowFalling: false,
      pitch: -30,
      yaw: 0,
      initVelocity: { x: 0, y: 0.5, z: 0.866025 },
      ticks: 30,
    },
    {
      stage: "lev1",
      label: "lev1_level(0°,vy=0)",
      levitationLevel: 1,
      slowFalling: false,
      pitch: 0,
      yaw: 0,
      initVelocity: { x: 0, y: 0, z: 1.0 },
      ticks: 30,
    },
    {
      stage: "lev1",
      label: "lev1_dive(+60°,vy=-0.866)",
      levitationLevel: 1,
      slowFalling: false,
      pitch: 60,
      yaw: 0,
      initVelocity: { x: 0, y: -0.866025, z: 0.5 },
      ticks: 30,
    },
    {
      stage: "lev1",
      label: "lev1_kick_x(0°,v=2.5)",
      levitationLevel: 1,
      slowFalling: false,
      pitch: 0,
      yaw: 0,
      initVelocity: { x: 0, y: 0, z: 2.5 },
      ticks: 42,
      kick: { frame: "x", amount: 0.4 },
    },
  ];
}

function buildStage4BothTasks(): VerifyTask[] {
  return [
    {
      stage: "both",
      label: "both_level_vy-(0°,vy=-0.5)",
      levitationLevel: 1,
      slowFalling: true,
      pitch: 0,
      yaw: 0,
      initVelocity: { x: 0, y: -0.5, z: 1.0 },
      ticks: 30,
    },
    {
      stage: "both",
      label: "both_dive(+60°,vy=-0.866)",
      levitationLevel: 1,
      slowFalling: true,
      pitch: 60,
      yaw: 0,
      initVelocity: { x: 0, y: -0.866025, z: 0.5 },
      ticks: 30,
    },
  ];
}

function getFallbackAltitudes(origin: OriginState): number[] {
  const maxY = origin.dimension.heightRange.max;
  return [
    Math.max(MEASURE_ALTITUDE, origin.location.y),
    Math.max(2000, origin.location.y),
    Math.max(maxY + 1000, origin.location.y),
    Math.max(maxY + 320, origin.location.y),
  ];
}

function teleportToTest(player: Player, origin: OriginState, pitch: number, yaw: number): number | null {
  for (const y of getFallbackAltitudes(origin)) {
    try {
      player.teleport(
        { x: origin.location.x, y, z: origin.location.z },
        { dimension: origin.dimension, rotation: { x: pitch, y: yaw }, keepVelocity: false, checkForBlocks: false },
      );
      motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
      try {
        player.clearVelocity();
      } catch {}
      try {
        player.setRotation({ x: pitch, y: yaw });
      } catch {}
      return y;
    } catch {
      // 次の高度で再試行
    }
  }
  return null;
}

function restoreOrigin(player: Player, origin: OriginState): void {
  try {
    player.teleport(origin.location, {
      dimension: origin.dimension,
      rotation: origin.rotation,
      keepVelocity: false,
    });
    motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
    try {
      player.clearVelocity();
    } catch {}
    player.addEffect("resistance", RESISTANCE_TICKS, { amplifier: 4, showParticles: false });
  } catch {
    // 戻せない場合はそのまま
  }
}

function formatScore(s: EffectModelScore, rank: number): string {
  const pct = s.count > 0 ? ((s.within001 / s.count) * 100).toFixed(0) : "0";
  return (
    `${CHAT_BODY}#${rank} ${s.id}: rms=${fmt(s.rmsErr, 4)} max=${fmt(s.maxErr, 4)} ` +
    `<=1m:${s.within001}/${s.count}(${pct}%) [${s.description}]`
  );
}

function printTopScores(player: Player, title: string, scores: EffectModelScore[], limit = 2): void {
  player.sendMessage(`${CHAT_HEAD}[${TAG}] ${title}`);
  for (let i = 0; i < Math.min(limit, scores.length); i++) {
    player.sendMessage(formatScore(scores[i], i + 1));
  }
}

function evaluateCompletedStage(player: Player, session: Session, stage: StageName): void {
  if (session.stageEvaluated.has(stage)) return;
  session.stageEvaluated.add(stage);

  if (stage === "slow") {
    const scores = rankEffectModels(session.runsByStage.slow, SLOW_MODEL_CANDIDATES);
    session.bestSlow = scores[0] ?? null;
    printTopScores(player, "Stage1(slow) 判定", scores);

    const top = scores[0];
    const second = scores[1];
    const ambiguous =
      !top || !second || top.maxErr > 0.002 || second.rmsErr - top.rmsErr < 0.0015;
    const insertAt = session.taskIndex + 1;
    const added: VerifyTask[] = [];
    if (ambiguous) {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}動的追加: 境界判定を明確化するため slow_boundary(0°,vy=+0.12) を追加します`,
      );
      added.push({
        stage: "slow_extra",
        label: "slow_boundary(0°,vy=+0.12)",
        levitationLevel: 0,
        slowFalling: true,
        pitch: 0,
        yaw: 0,
        initVelocity: { x: 0, y: 0.12, z: 1.0 },
        ticks: 30,
      });
    } else {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}動的スキップ: slow モデルが明確（${top.id}）、境界追加は省略します`,
      );
    }
    added.push(...buildStage2Lev1Tasks());
    session.queue.splice(insertAt, 0, ...added);
    return;
  }

  if (stage === "slow_extra") {
    const combined = [...session.runsByStage.slow, ...session.runsByStage.slow_extra];
    const scores = rankEffectModels(combined, SLOW_MODEL_CANDIDATES);
    session.bestSlow = scores[0] ?? null;
    printTopScores(player, "Stage1+(slow統合) 再判定", scores);
    return;
  }

  if (stage === "lev1") {
    const modelRuns = session.runsByStage.lev1.filter((r) => !r.label.includes("kick"));
    const scores = rankEffectModels(modelRuns, LEV_MODEL_CANDIDATES);
    session.bestLev = scores[0] ?? null;
    printTopScores(player, "Stage2(lev1) 順序候補判定", scores);

    const kickRun = session.runsByStage.lev1.find((r) => r.label.includes("kick_x"));
    let abnormalKickX = false;
    if (kickRun) {
      const rep = analyzeDirectionalKick(kickRun.samples, { x: 1, y: 0, z: 0 });
      const dragMean = rep.axisDrag?.mean ?? NaN;
      const effMean = rep.nextLinearEff?.mean ?? NaN;
      session.kickSummary = `lev1 x'/x=${Number.isFinite(dragMean) ? fmt(dragMean, 4) : "-"} 線形I=${Number.isFinite(effMean) ? fmt(effMean, 3) : "-"}`;
      player.sendMessage(`${CHAT_HEAD}[${TAG}] Stage2(kick_x): ${session.kickSummary}`);
      if (Number.isFinite(dragMean) && dragMean < 0.85) {
        abnormalKickX = true;
      }
    }

    const insertAt = session.taskIndex + 1;
    const dynamicTasks: VerifyTask[] = [];

    if (abnormalKickX) {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}動的追加: x'/x<0.85 のため lev2_kick_x と lev1_kick_z を追加検証します`,
      );
      dynamicTasks.push(
        {
          stage: "lev_kick",
          label: "lev2_kick_x(0°,v=2.5)",
          levitationLevel: 2,
          slowFalling: false,
          pitch: 0,
          yaw: 0,
          initVelocity: { x: 0, y: 0, z: 2.5 },
          ticks: 42,
          kick: { frame: "x", amount: 0.4 },
        },
        {
          stage: "lev_kick",
          label: "lev1_kick_z(0°,v=2.5)",
          levitationLevel: 1,
          slowFalling: false,
          pitch: 0,
          yaw: 0,
          initVelocity: { x: 0, y: 0, z: 2.5 },
          ticks: 42,
          kick: { frame: "z", amount: 0.4 },
        },
      );
    } else {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}動的スキップ: kick_x が通常範囲（~0.891）のため追加横抵抗計測は省略します`,
      );
    }

    const top = scores[0];
    const second = scores[1];
    const needLev5 =
      !top || !second || top.maxErr > 0.0015 || second.rmsErr - top.rmsErr < 0.002;
    if (needLev5) {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}動的追加: 演算順序を確定するため高レベル lev5（-30°/+60°）を追加します`,
      );
      dynamicTasks.push(
        {
          stage: "lev5",
          label: "lev5_up(-30°,vy=+0.5)",
          levitationLevel: 5,
          slowFalling: false,
          pitch: -30,
          yaw: 0,
          initVelocity: { x: 0, y: 0.5, z: 0.866025 },
          ticks: 30,
        },
        {
          stage: "lev5",
          label: "lev5_dive(+60°,vy=-1.0)",
          levitationLevel: 5,
          slowFalling: false,
          pitch: 60,
          yaw: 0,
          initVelocity: { x: 0, y: -1.0, z: 0.5 },
          ticks: 30,
        },
      );
    } else {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}動的スキップ: lev1 だけで一意に確定したため lev5 は省略します`,
      );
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
      const dir = isZ ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
      const rep = analyzeDirectionalKick(r.samples, dir);
      parts.push(`${r.label} ${axis}'/${axis}=${rep.axisDrag ? fmt(rep.axisDrag.mean, 4) : "-"}`);
    }
    session.kickSummary = `${session.kickSummary} | ${parts.join(", ")}`;
    player.sendMessage(`${CHAT_HEAD}[${TAG}] Stage3(追加kick): ${parts.join(", ")}`);
    return;
  }

  if (stage === "lev5") {
    const lev1Clean = session.runsByStage.lev1.filter((r) => !r.label.includes("kick"));
    const combined = [...lev1Clean, ...session.runsByStage.lev5];
    const scores = rankEffectModels(combined, LEV_MODEL_CANDIDATES);
    session.bestLev = scores[0] ?? null;
    printTopScores(player, "Stage3(lev1+lev5統合) 確定判定", scores, 3);
    return;
  }

  if (stage === "both") {
    const bestSlowId = session.bestSlow?.id ?? "slow_desc_only";
    const bestLevId = session.bestLev?.id ?? "lev_with_gravity";
    const candidates = buildCombinedCandidates(bestLevId, bestSlowId);
    const scores = rankEffectModels(session.runsByStage.both, candidates);
    session.bestBoth = scores[0] ?? null;
    printTopScores(player, "Stage4(lev1+slow 優先順位) 判定", scores);
  }
}

function finishSession(player: Player, session: Session, reason?: string): void {
  sessions.delete(player.id);
  cleanupElytraEffects(player, session.effect);
  restoreOrigin(player, session.origin);

  const head = reason ? `${CHAT_HEAD}[${TAG}] ${reason}` : `${CHAT_HEAD}[${TAG}] 全動的検証完了`;
  player.sendMessage(`${head}: ${session.runsByStage.slow.length + session.runsByStage.slow_extra.length + session.runsByStage.lev1.length + session.runsByStage.lev_kick.length + session.runsByStage.lev5.length + session.runsByStage.both.length} タスク記録`);

  if (session.bestSlow) {
    player.sendMessage(
      `${CHAT_BODY}・低速落下結論: ${session.bestSlow.id} (rms=${fmt(session.bestSlow.rmsErr, 4)}, max=${fmt(session.bestSlow.maxErr, 4)})`,
    );
  }
  if (session.bestLev) {
    player.sendMessage(
      `${CHAT_BODY}・浮遊結論: ${session.bestLev.id} (rms=${fmt(session.bestLev.rmsErr, 4)}, max=${fmt(session.bestLev.maxErr, 4)})`,
    );
  }
  if (session.kickSummary) {
    player.sendMessage(`${CHAT_BODY}・横抵抗確認: ${session.kickSummary}`);
  }
  if (session.bestBoth) {
    player.sendMessage(
      `${CHAT_BODY}・同時付与結論: ${session.bestBoth.id} (rms=${fmt(session.bestBoth.rmsErr, 4)}, max=${fmt(session.bestBoth.maxErr, 4)})`,
    );
  }
}

function startCurrentTask(player: Player, session: Session): boolean {
  const task = session.queue[session.taskIndex];
  if (!task) return false;

  session.samples = [];
  session.elapsed = 0;
  session.settleTicks = 0;
  session.postV0Ticks = 0;
  session.waitTicks = 0;
  session.waitNotified = false;

  session.effect = switchElytraEffects(
    player,
    session.effect,
    task.levitationLevel,
    task.slowFalling,
  );
  const y = teleportToTest(player, session.origin, task.pitch, task.yaw);
  if (y === null) {
    finishSession(player, session, "TP失敗のため中止しました");
    return false;
  }

  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] (${session.taskIndex + 1}/${session.queue.length}) ${task.label} 開始`,
  );
  return true;
}

function completeCurrentTask(player: Player, session: Session): void {
  const task = session.queue[session.taskIndex];
  if (!task) {
    finishSession(player, session);
    return;
  }

  session.runsByStage[task.stage].push({
    label: task.label,
    levitationLevel: task.levitationLevel,
    slowFalling: task.slowFalling,
    samples: session.samples,
  });

  if (session.detail) {
    sendSeriesDetail(
      player,
      TAG,
      `${task.label} vx,vy,vz (x1000)`,
      [
        { label: "vx", values: session.samples.map((s) => s.velocity.x) },
        { label: "vy", values: session.samples.map((s) => s.velocity.y) },
        { label: "vz", values: session.samples.map((s) => s.velocity.z) },
      ],
    );
  }

  const nextTask = session.queue[session.taskIndex + 1];
  const stageEnded = !nextTask || nextTask.stage !== task.stage;
  if (stageEnded) {
    evaluateCompletedStage(player, session, task.stage);
  }

  session.taskIndex++;
  session.retryCount = 0;
  if (session.taskIndex >= session.queue.length) {
    finishSession(player, session);
    return;
  }

  if (startCurrentTask(player, session)) {
    session.phase = "settle";
  }
}

function stepSession(player: Player, session: Session): void {
  syncElytraEffects(player, session.effect);
  const gliding = player.isGliding;
  const task = session.queue[session.taskIndex];
  if (!task) {
    finishSession(player, session);
    return;
  }

  if (session.phase === "wait_glide") {
    if (gliding) {
      const y = teleportToTest(player, session.origin, task.pitch, task.yaw);
      if (y === null) {
        finishSession(player, session, "TP失敗のため中止しました");
        return;
      }
      session.phase = "wait_input_clear";
      session.waitTicks = 0;
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] 滑空を検知、y=${Math.round(y)} へ TP しました。2秒後に検証を開始します（操作を離してください）`,
      );
      return;
    }
    session.waitTicks++;
    if (session.waitTicks >= WAIT_GLIDE_TIMEOUT) {
      finishSession(player, session, "滑空開始待ちがタイムアウトしました");
    }
    return;
  }

  if (session.phase === "wait_input_clear") {
    if (!gliding) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      return;
    }
    session.waitTicks++;
    if (session.waitTicks >= INPUT_CLEAR_WAIT_TICKS) {
      if (startCurrentTask(player, session)) {
        session.phase = "settle";
      }
    }
    return;
  }

  if (session.phase === "settle") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      if (!session.waitNotified) {
        session.waitNotified = true;
        player.sendMessage(`${CHAT_HEAD}[${TAG}] 滑空が解除されました。ジャンプで再滑空してください`);
      }
      return;
    }
    session.settleTicks++;
    if (session.settleTicks >= SETTLE_TICKS) {
      session.phase = "apply_v0";
    }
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
      player.applyImpulse({
        x: task.initVelocity.x - cur.x,
        y: task.initVelocity.y - cur.y,
        z: task.initVelocity.z - cur.z,
      });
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
    if (session.postV0Ticks >= POST_V0_SETTLE_TICKS) {
      session.phase = "measure";
    }
    return;
  }

  // measure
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
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}stale 検知のため即再計測 (${session.retryCount}/${MAX_TASK_RETRIES}): ${task.label}`,
    );
    if (startCurrentTask(player, session)) {
      session.phase = "settle";
    }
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
      const dir: Vector3 =
        task.kick.frame === "x" ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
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

  if (session.elapsed >= task.ticks) {
    completeCurrentTask(player, session);
  }
}

/**
 * 浮遊・低速落下・横抵抗・同時付与を 1 コマンドで動的に検証するコマンドを登録します。
 */
export function initElytraVerifyCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "浮遊・低速落下・同時付与・横抵抗の検証を 1 コマンドで段階実行し、結果に応じて動的に追加計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [{ name: "detail", type: CustomCommandParamType.Boolean }],
      },
      (origin, detailParam?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }

        system.run(() => {
          if (!player.isValid) return;

          const running = sessions.get(player.id);
          if (running) {
            finishSession(player, running, "検証を打ち切りました");
            return;
          }

          if (!hasElytraEquipped(player)) {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}チェストスロットにエリトラ（minecraft:elytra）を装備してから実行してください`,
            );
            return;
          }

          const detail = detailParam ?? false;
          const wasGliding = player.isGliding;
          const baseEffect = resolveElytraEffectState(player, "none");
          const savedOrigin: OriginState = {
            location: { ...player.location },
            rotation: player.getRotation(),
            dimension: player.dimension,
          };

          const session: Session = {
            detail,
            origin: savedOrigin,
            effect: baseEffect,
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
            runsByStage: {
              slow: [],
              slow_extra: [],
              lev1: [],
              lev_kick: [],
              lev5: [],
              both: [],
            },
            bestSlow: null,
            bestLev: null,
            bestBoth: null,
            kickSummary: "",
            stageEvaluated: new Set(),
          };
          sessions.set(player.id, session);

          if (wasGliding) {
            if (startCurrentTask(player, session)) {
              session.phase = "settle";
            }
          } else {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] 開始${detail ? " (detail)" : ""}: 滑空状態になるまで待機します（滑空開始後に y=5000 へ TP して Stage1 から動的検証を実行）`,
            );
          }
        });

        return { status: CustomCommandStatus.Success };
      },
    );
  });

  system.runInterval(() => {
    if (sessions.size === 0) return;
    for (const player of world.getAllPlayers()) {
      const session = sessions.get(player.id);
      if (session) stepSession(player, session);
    }
    for (const id of sessions.keys()) {
      if (!world.getEntity(id)) sessions.delete(id);
    }
  }, 1);
}
