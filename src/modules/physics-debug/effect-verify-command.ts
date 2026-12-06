import {
  BlockPermutation,
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Dimension,
  Player,
  system,
  Vector2,
  Vector3,
  world,
} from "@minecraft/server";
import { MOTION_OWNERS, motionSystem } from "../../core";
import { CHAT_BODY, CHAT_HEAD, fmt, sendSeriesDetail } from "./chat-format";
import {
  cleanupElytraEffects,
  ElytraEffectState,
  resolveElytraEffectState,
  switchElytraEffects,
  syncElytraEffects,
} from "./elytra-effect";

/**
 * 非滑空状態（空中・水中）における浮遊レベル依存・低速落下同時付与・vy===0 境界を
 * 自動計測・モデル判定するコマンド。
 *
 *   /various_hookshot_addon:effectverify [detail]
 *
 * 検証内容：
 *   1. air_slow_vy0: 低速落下中に vy===0 ちょうどの次 tick が下降扱い(-0.0098)か通常(-0.0784)か
 *   2. air_lev: 空中での浮遊 Lv1 / Lv2 / Lv5（上向き・下向き初速）の線形係数 (a, b) とモデル一致度
 *      （※ Lv2/Lv5 が線形仮説 0.784*vy + 0.0098*L から外れる場合は動的に air_lev3 を追加）
 *   3. air_both: 空中での低速落下 + 浮遊（Lv1 / Lv2）の優先順位・結合式判定
 *   4. water_eff: 水中（y=220 一時水槽）での浮遊 Lv1 / Lv2 / slow+lev1 の挙動計測
 */

const COMMAND_NAME = "various_hookshot_addon:effectverify";
const TAG = "EffectVerify";

const AIR_Y = 5000;
const WATER_BASE_Y = 220;
const TANK_HALF_W = 2;
const TANK_HEIGHT = 12;
const SETTLE_TICKS = 3;
const POST_V0_SETTLE_TICKS = 2;
const RESISTANCE_TICKS = 100;
const VY0_TRIALS = 5;

interface SavedBlock {
  x: number;
  y: number;
  z: number;
  perm: BlockPermutation;
}

interface OriginState {
  location: Vector3;
  rotation: Vector2;
  dimension: Dimension;
}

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
}

const sessions = new Map<string, Session>();
let initialized = false;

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

function buildWaterTank(dim: Dimension, cx: number, cy: number, cz: number): SavedBlock[] {
  const saved: SavedBlock[] = [];
  const stone = BlockPermutation.resolve("minecraft:stone");
  const water = BlockPermutation.resolve("minecraft:water");
  const air = BlockPermutation.resolve("minecraft:air");

  for (let dx = -TANK_HALF_W; dx <= TANK_HALF_W; dx++) {
    for (let dz = -TANK_HALF_W; dz <= TANK_HALF_W; dz++) {
      for (let dy = 0; dy <= TANK_HEIGHT; dy++) {
        const x = cx + dx;
        const y = cy + dy;
        const z = cz + dz;
        const block = dim.getBlock({ x, y, z });
        if (!block) continue;
        saved.push({ x, y, z, perm: block.permutation });
        const isWall =
          dy === 0 ||
          dy === TANK_HEIGHT ||
          Math.abs(dx) === TANK_HALF_W ||
          Math.abs(dz) === TANK_HALF_W;
        if (isWall) {
          block.setPermutation(stone);
        } else if (dy <= TANK_HEIGHT - 2) {
          block.setPermutation(water);
        } else {
          block.setPermutation(air);
        }
      }
    }
  }
  return saved;
}

function restoreWaterTank(dim: Dimension, saved: SavedBlock[]): void {
  for (const s of saved) {
    try {
      dim.getBlock({ x: s.x, y: s.y, z: s.z })?.setPermutation(s.perm);
    } catch {}
  }
}

function teleportToMedium(player: Player, session: Session, medium: "air" | "water"): boolean {
  const dim = session.origin.dimension;
  const cx = Math.floor(session.origin.location.x);
  const cz = Math.floor(session.origin.location.z);
  let target: Vector3;
  if (medium === "air") {
    target = { x: session.origin.location.x, y: Math.max(AIR_Y, session.origin.location.y), z: session.origin.location.z };
  } else {
    if (!session.tankCenter) {
      session.tankCenter = { x: cx, y: WATER_BASE_Y, z: cz };
      session.savedBlocks = buildWaterTank(dim, cx, WATER_BASE_Y, cz);
    }
    target = { x: cx + 0.5, y: WATER_BASE_Y + 3, z: cz + 0.5 };
  }

  try {
    player.teleport(target, {
      dimension: dim,
      rotation: { x: 0, y: 0 },
      keepVelocity: false,
      checkForBlocks: false,
    });
    motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
    try {
      player.clearVelocity();
    } catch {}
    return true;
  } catch {
    return false;
  }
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
  } catch {}
}

function fitLinear(samples: Sample[]): LinearFit | null {
  const pairs: Array<{ x: number; y: number }> = [];
  for (let i = 0; i + 1 < samples.length; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    if (s1.tick !== s0.tick + 1) continue;
    pairs.push({ x: s0.vy, y: s1.vy });
  }
  if (pairs.length < 3) return null;

  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const p of pairs) {
    sx += p.x;
    sy += p.y;
    sxx += p.x * p.x;
    sxy += p.x * p.y;
  }
  const n = pairs.length;
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const a = (n * sxy - sx * sy) / denom;
  const b = (sy - a * sx) / n;

  let sq = 0;
  let maxErr = 0;
  for (const p of pairs) {
    const e = Math.abs(p.y - (a * p.x + b));
    sq += e * e;
    if (e > maxErr) maxErr = e;
  }
  return { count: n, a, b, rms: Math.sqrt(sq / n), maxErr };
}

function evalAirLevHypothesis(samplesList: Sample[][], level: number): { rms: number; maxErr: number; count: number } {
  let count = 0;
  let sq = 0;
  let maxErr = 0;
  for (const samples of samplesList) {
    for (let i = 0; i + 1 < samples.length; i++) {
      const s0 = samples[i];
      const s1 = samples[i + 1];
      if (s1.tick !== s0.tick + 1) continue;
      const pred = 0.784 * s0.vy + 0.0098 * level;
      const e = Math.abs(s1.vy - pred);
      count++;
      sq += e * e;
      if (e > maxErr) maxErr = e;
    }
  }
  return { count, rms: count > 0 ? Math.sqrt(sq / count) : Infinity, maxErr };
}

function evaluateStage(player: Player, session: Session, stage: StageId): void {
  if (session.evaluatedStages.has(stage)) return;
  session.evaluatedStages.add(stage);

  if (stage === "vy0") {
    if (session.vy0Results.length === 0) return;
    const meanV0 = session.vy0Results.reduce((a, b) => a + b.v0, 0) / session.vy0Results.length;
    const meanV1 = session.vy0Results.reduce((a, b) => a + b.v1, 0) / session.vy0Results.length;
    const target = Math.abs(meanV0) < 0.002 ? meanV1 : meanV0;
    const isDesc = Math.abs(target - -0.0098) < Math.abs(target - -0.0784);
    const verdict = isDesc ? "下降扱い(-0.0098)" : "通常落下(-0.0784)";
    const line = `vy===0境界: v0=${fmt(meanV0, 4)} v1=${fmt(meanV1, 4)} -> ${verdict} (n=${session.vy0Results.length})`;
    session.conclusions.push(line);
    player.sendMessage(`${CHAT_HEAD}[${TAG}] Stage1: ${CHAT_BODY}${line}`);
    return;
  }

  if (stage === "air_lev") {
    let anyDeviation = false;
    for (const lv of [1, 2, 5]) {
      const dn = session.runsByLabel.get(`air_lev${lv}_dn`)?.samples ?? [];
      const up = session.runsByLabel.get(`air_lev${lv}_up`)?.samples ?? [];
      const combined = [...dn, ...up];
      const fit = fitLinear(combined);
      const hyp = evalAirLevHypothesis([dn, up], lv);
      if (hyp.maxErr > 0.002) anyDeviation = true;
      const fitStr = fit ? `fit=(${fmt(fit.a, 4)}*vy + ${fmt(fit.b, 4)}, rms=${fmt(fit.rms, 4)})` : "fit=-";
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] Stage2(air_lev${lv}): ${CHAT_BODY}${fitStr} | 仮説(0.784,0.0098*${lv}) rms=${fmt(hyp.rms, 4)} max=${fmt(hyp.maxErr, 4)}`,
      );
    }
    if (anyDeviation) {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}動的追加: 線形仮説との差(>0.002)が出たため air_lev3 を追加検証します`,
      );
      const insertAt = session.taskIndex + 1;
      session.queue.splice(
        insertAt,
        0,
        { stage: "air_lev_extra", label: "air_lev3_dn", medium: "air", levitationLevel: 3, slowFalling: false, initVy: -0.8, ticks: 20 },
        { stage: "air_lev_extra", label: "air_lev3_up", medium: "air", levitationLevel: 3, slowFalling: false, initVy: 0.8, ticks: 20 },
      );
    } else {
      session.conclusions.push("空中浮遊Lv1/2/5: 0.784*vy + 0.0098*L に一致");
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}動的スキップ: Lv1/2/5 すべて 0.784*vy + 0.0098*L と一致のため air_lev3 は省略します`,
      );
    }
    return;
  }

  if (stage === "air_lev_extra") {
    const dn = session.runsByLabel.get("air_lev3_dn")?.samples ?? [];
    const up = session.runsByLabel.get("air_lev3_up")?.samples ?? [];
    const fit = fitLinear([...dn, ...up]);
    const hyp = evalAirLevHypothesis([dn, up], 3);
    const msg = fit
      ? `air_lev3 fit=(${fmt(fit.a, 4)}*vy + ${fmt(fit.b, 4)}) hyp_rms=${fmt(hyp.rms, 4)}`
      : "air_lev3 fit=-";
    session.conclusions.push(msg);
    player.sendMessage(`${CHAT_HEAD}[${TAG}] Stage2+: ${CHAT_BODY}${msg}`);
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
      let n = 0;
      let sq = 0;
      let max = 0;
      for (const r of runs) {
        for (let i = 0; i + 1 < r.samples.length; i++) {
          const s0 = r.samples[i];
          const s1 = r.samples[i + 1];
          if (s1.tick !== s0.tick + 1) continue;
          const e = Math.abs(s1.vy - m.fn(s0.vy, r.lv));
          n++;
          sq += e * e;
          if (e > max) max = e;
        }
      }
      return { id: m.id, rms: n > 0 ? Math.sqrt(sq / n) : Infinity, max };
    }).sort((a, b) => a.rms - b.rms);

    player.sendMessage(`${CHAT_HEAD}[${TAG}] Stage3(空中 slow+lev 同時付与)`);
    for (let i = 0; i < scored.length; i++) {
      player.sendMessage(`${CHAT_BODY}#${i + 1} ${scored[i].id}: rms=${fmt(scored[i].rms, 4)} max=${fmt(scored[i].max, 4)}`);
    }
    if (scored[0]) {
      session.conclusions.push(`空中同時付与: ${scored[0].id} (rms=${fmt(scored[0].rms, 4)})`);
    }
    return;
  }

  if (stage === "water") {
    player.sendMessage(`${CHAT_HEAD}[${TAG}] Stage4(水中 浮遊・同時付与)`);
    for (const label of ["water_lev1", "water_lev2", "water_slow_lev1"]) {
      const samples = session.runsByLabel.get(label)?.samples ?? [];
      const fit = fitLinear(samples);
      const last = samples[samples.length - 1];
      const fitStr = fit
        ? `fit=(${fmt(fit.a, 4)}*vy + ${fmt(fit.b, 4)}, rms=${fmt(fit.rms, 4)})`
        : "fit=-";
      const endStr = last ? `endVy=${fmt(last.vy, 4)}` : "";
      player.sendMessage(`${CHAT_BODY}${label}: ${fitStr} ${endStr}`);
      session.conclusions.push(`${label}: ${fitStr} ${endStr}`);
    }
  }
}

function finishSession(player: Player, session: Session, reason?: string): void {
  sessions.delete(player.id);
  cleanupElytraEffects(player, session.effect);
  if (session.savedBlocks.length > 0) {
    restoreWaterTank(session.origin.dimension, session.savedBlocks);
  }
  restoreOrigin(player, session.origin);

  const head = reason ? `${CHAT_HEAD}[${TAG}] ${reason}` : `${CHAT_HEAD}[${TAG}] 全検証完了`;
  player.sendMessage(`${head} (${session.runsByLabel.size} タスク)`);
  for (const c of session.conclusions) {
    player.sendMessage(`${CHAT_BODY}・${c}`);
  }
}

function startTask(player: Player, session: Session): boolean {
  const task = session.queue[session.taskIndex];
  if (!task) return false;

  session.samples = [];
  session.phaseTicks = 0;
  session.effect = switchElytraEffects(
    player,
    session.effect,
    task.levitationLevel,
    task.slowFalling,
  );
  if (!teleportToMedium(player, session, task.medium)) {
    finishSession(player, session, "TP失敗のため中止しました");
    return false;
  }

  if (task.stage === "vy0") {
    session.vy0TrialsDone = 0;
    session.vy0Results = [];
    session.phase = "vy0_reset";
  } else {
    session.phase = "settle";
  }
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] (${session.taskIndex + 1}/${session.queue.length}) ${task.label} 開始`,
  );
  return true;
}

function completeTask(player: Player, session: Session): void {
  const task = session.queue[session.taskIndex];
  if (!task) {
    finishSession(player, session);
    return;
  }
  session.runsByLabel.set(task.label, { task, samples: session.samples });

  if (session.detail && task.stage !== "vy0") {
    sendSeriesDetail(player, TAG, `${task.label} vy (x1000)`, [
      { label: "vy", values: session.samples.map((s) => s.vy) },
    ]);
  }

  const nextTask = session.queue[session.taskIndex + 1];
  if (!nextTask || nextTask.stage !== task.stage) {
    evaluateStage(player, session, task.stage);
  }

  session.taskIndex++;
  if (session.taskIndex >= session.queue.length) {
    finishSession(player, session);
    return;
  }
  startTask(player, session);
}

function stepSession(player: Player, session: Session): void {
  syncElytraEffects(player, session.effect);
  const task = session.queue[session.taskIndex];
  if (!task) {
    finishSession(player, session);
    return;
  }

  // vy === 0 境界専用ステートマシン
  if (session.phase === "vy0_reset") {
    const v = player.getVelocity();
    try {
      player.applyImpulse({ x: -v.x, y: -v.y, z: -v.z });
    } catch {}
    session.phase = "vy0_read0";
    return;
  }

  if (session.phase === "vy0_read0") {
    session.vy0PendingV0 = player.getVelocity().y;
    session.phase = "vy0_read1";
    return;
  }

  if (session.phase === "vy0_read1") {
    const v1 = player.getVelocity().y;
    session.vy0Results.push({ v0: session.vy0PendingV0, v1 });
    session.vy0TrialsDone++;
    if (session.vy0TrialsDone >= VY0_TRIALS) {
      completeTask(player, session);
      return;
    }
    session.phase = "vy0_reset";
    return;
  }

  if (session.phase === "settle") {
    session.phaseTicks++;
    if (session.phaseTicks >= SETTLE_TICKS) {
      session.phase = task.medium === "air" ? "apply_v0" : "measure";
      session.phaseTicks = 0;
    }
    return;
  }

  if (session.phase === "apply_v0") {
    const v = player.getVelocity();
    try {
      player.applyImpulse({ x: -v.x, y: task.initVy - v.y, z: -v.z });
    } catch {}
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

  // measure
  const v = player.getVelocity();
  session.samples.push({
    tick: session.phaseTicks,
    y: player.location.y,
    vy: v.y,
    isInWater: player.isInWater,
  });
  session.phaseTicks++;

  if (session.phaseTicks >= task.ticks) {
    completeTask(player, session);
  }
}

/**
 * 非滑空状態（空中・水中）の浮遊レベル・同時付与・vy===0 境界を計測するコマンドを登録します。
 */
export function initEffectVerifyCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "空中・水中の浮遊レベル比例性、低速落下との同時付与、vy===0境界を自動計測・判定します（再実行で打ち切り）",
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
            finishSession(player, running, "計測を打ち切りました");
            return;
          }

          if (player.isFlying || player.isGliding) {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}飛行・滑空を解除してから実行してください`,
            );
            return;
          }

          const savedOrigin: OriginState = {
            location: { ...player.location },
            rotation: player.getRotation(),
            dimension: player.dimension,
          };
          const session: Session = {
            detail: detailParam ?? false,
            origin: savedOrigin,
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
          };
          sessions.set(player.id, session);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 開始${session.detail ? " (detail)" : ""}: 空中・水中の浮遊/低速落下を順次自動検証します`,
          );
          startTask(player, session);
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
