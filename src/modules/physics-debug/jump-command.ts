import { Dimension, InputButton, Player, Vector2, Vector3 } from "@minecraft/server";
import { motionSystem } from "../../core";
import { isInputButtonPressed } from "../../lib/addon-utils/player/player.utils";
import { CHAT_BODY, fmt, sendSeriesDetail } from "./chat-format";
import { argStr, DebugCallbackContext, registerDebugCallback } from "./debug-runner";
import {
  captureOrigin,
  fillTempBlocks,
  OriginState,
  restoreOrigin,
  restoreSavedBlocks,
  SavedBlock,
  teleportAndReset,
} from "./debug-world";

/**
 * 地上の通常ジャンプ・歩きジャンプ・ダッシュジャンプの初速（vy）と
 * ダッシュジャンプ時の移動方向追加ボーナスを計測するコマンド。
 *
 *   /various_hookshot_addon:jump [pattern] [detail]
 *
 * - pattern:
 *   - all（既定）: stand（静止）・walk（W）・sprint_W（ダッシュW）・sprint_WA・sprint_WD の 5 パターン
 *   - stand / walk / sprint_W / sprint_WA / sprint_WD: 指定の 1 パターンのみ
 * - detail: true でジャンプ前後（t=-2〜+10）の vy, dy, vx, vz（×1000）を出力
 *
 * y=200 に石の足場を生成し、各パターンで TP 後 10 tick 待機してからジャンプを待ち、
 * 離陸 tick（前 tick 接地かつ vy > 0.1）を検知して前後データを記録・解析します。
 */

const TAG = "Jump";
const PATTERN_VALUES = ["all", "stand", "walk", "sprint_W", "sprint_WA", "sprint_WD"] as const;
type JumpPatternName = (typeof PATTERN_VALUES)[number];

const STRUCTURE_Y = 200;
const SETTLE_TICKS = 10;
const PRE_HISTORY_LEN = 4;
const POST_JUMP_TICKS = 14;
const WAIT_JUMP_TIMEOUT = 400;

interface JumpPattern {
  name: Exclude<JumpPatternName, "all">;
  prompt: string;
  stance: "normal" | "sprint";
  moveScale: number;
}

const JUMP_PATTERNS: JumpPattern[] = [
  { name: "stand", prompt: "静止したまま ジャンプ（Space）を 1 回", stance: "normal", moveScale: 0 },
  { name: "walk", prompt: "W を押し続けながら ジャンプ", stance: "normal", moveScale: 1 },
  { name: "sprint_W", prompt: "ダッシュ＋W で走りながら ジャンプ", stance: "sprint", moveScale: 1 },
  { name: "sprint_WA", prompt: "ダッシュ＋W+A で走りながら ジャンプ", stance: "sprint", moveScale: 1 },
  { name: "sprint_WD", prompt: "ダッシュ＋W+D で走りながら ジャンプ", stance: "sprint", moveScale: 1 },
];

interface JumpSample {
  location: Vector3;
  velocity: Vector3;
  input: Vector2;
  isOnGround: boolean;
  isSprinting: boolean;
  jumpPressed: boolean;
  lagLevel: number;
}

interface Session {
  patterns: JumpPattern[];
  patternIndex: number;
  detail: boolean;
  origin: OriginState;
  spawnPoint: Vector3;
  savedBlocks: SavedBlock[];
  phase: "settle" | "wait_jump" | "post_jump";
  phaseTicks: number;
  preHistory: JumpSample[];
  samples: JumpSample[];
  takeoffIndex: number;
  completedCount: number;
  finished: boolean;
}

function buildPlatform(
  dimension: Dimension,
  origin: Vector3,
): { spawnPoint: Vector3; savedBlocks: SavedBlock[] } {
  const cx = Math.floor(origin.x);
  const cz = Math.floor(origin.z);
  const savedBlocks: SavedBlock[] = [
    ...fillTempBlocks(dimension, { x: cx - 12, y: STRUCTURE_Y - 1, z: cz - 4 }, { x: cx + 12, y: STRUCTURE_Y - 1, z: cz + 28 }, "minecraft:stone"),
    ...fillTempBlocks(dimension, { x: cx - 12, y: STRUCTURE_Y, z: cz - 4 }, { x: cx + 12, y: STRUCTURE_Y + 3, z: cz + 28 }, "minecraft:air"),
  ];
  return {
    spawnPoint: { x: cx + 0.5, y: STRUCTURE_Y, z: cz + 0.5 },
    savedBlocks,
  };
}

function readSample(player: Player): JumpSample {
  return {
    location: { ...player.location },
    velocity: player.getVelocity(),
    input: player.inputInfo.getMovementVector(),
    isOnGround: player.isOnGround,
    isSprinting: player.isSprinting,
    jumpPressed: isInputButtonPressed(player, InputButton.Jump) || player.isJumping,
    lagLevel: motionSystem.getLagLevel(player),
  };
}

function startPattern(ctx: DebugCallbackContext, session: Session): boolean {
  const pat = session.patterns[session.patternIndex];
  if (!pat) return false;
  if (!teleportAndReset(ctx.player, session.spawnPoint, session.origin.dimension, { x: 0, y: 0 })) {
    ctx.log("error", "TP失敗");
    return false;
  }
  session.phase = "settle";
  session.phaseTicks = 0;
  session.preHistory = [];
  session.samples = [];
  session.takeoffIndex = -1;
  ctx.log("status", `(${session.patternIndex + 1}/${session.patterns.length}) §a§l【 ${pat.prompt} 】§r${CHAT_BODY}（待機中）`);
  return true;
}

function reportJump(
  ctx: DebugCallbackContext,
  pat: JumpPattern,
  samples: JumpSample[],
  idx: number,
  detail: boolean,
): void {
  if (idx < 1 || idx + 1 >= samples.length) {
    ctx.log("result", `${pat.name} 離陸サンプルが不足しています`, true);
    return;
  }

  const sPre = samples[idx - 1];
  const s0 = samples[idx];
  const s1 = samples[idx + 1];

  const dy0 = s0.location.y - sPre.location.y;
  const dy1 = s1.location.y - s0.location.y;
  const vy1Model = 0.98 * (s0.velocity.y - 0.08);
  const vy1Diff = s1.velocity.y - vy1Model;

  // 水平の予測との差（空中式 0.91·v + I_air と地上式 0.546·v + I_gnd の両方と比較）
  const mult = pat.stance === "sprint" ? 1.3 : 1.0;
  const inLen = Math.hypot(s0.input.x, s0.input.y);
  const ux = inLen > 0.2 ? s0.input.x / inLen : 0;
  const uz = inLen > 0.2 ? s0.input.y / inLen : 0;

  const iAirX = 0.0196 * mult * pat.moveScale * ux;
  const iAirZ = 0.0196 * mult * pat.moveScale * uz;
  const bAirX = s0.velocity.x - (0.91 * sPre.velocity.x + iAirX);
  const bAirZ = s0.velocity.z - (0.91 * sPre.velocity.z + iAirZ);
  const bAirNorm = Math.hypot(bAirX, bAirZ);

  const iGndX = 0.098 * mult * pat.moveScale * ux;
  const iGndZ = 0.098 * mult * pat.moveScale * uz;
  const bGndX = s0.velocity.x - (0.546 * sPre.velocity.x + iGndX);
  const bGndZ = s0.velocity.z - (0.546 * sPre.velocity.z + iGndZ);
  const bGndNorm = Math.hypot(bGndX, bGndZ);

  const dvx = s0.velocity.x - sPre.velocity.x;
  const dvz = s0.velocity.z - sPre.velocity.z;

  const lagMax = Math.max(...samples.map((s) => s.lagLevel));

  ctx.log(
    "result",
    `${pat.name} sp=${sPre.isSprinting ? 1 : 0}->${s0.isSprinting ? 1 : 0} | ` +
      `vy0=${fmt(s0.velocity.y, 4)} (dy0=${fmt(dy0, 4)}) vy1=${fmt(s1.velocity.y, 4)} (dy1=${fmt(dy1, 4)}, 空中式差=${fmt(vy1Diff, 4)}) | ` +
      `vPre=(${fmt(sPre.velocity.x, 4)},${fmt(sPre.velocity.z, 4)})→v0=(${fmt(s0.velocity.x, 4)},${fmt(s0.velocity.z, 4)}) ` +
      `dv=(${fmt(dvx, 4)},${fmt(dvz, 4)}) | ` +
      `bAir=(${fmt(bAirX, 4)},${fmt(bAirZ, 4)},|${fmt(bAirNorm, 4)}|) ` +
      `bGnd=(${fmt(bGndX, 4)},${fmt(bGndZ, 4)},|${fmt(bGndNorm, 4)}|) lagMax=${lagMax}`,
    true,
  );

  if (detail) {
    const start = Math.max(0, idx - 2);
    const end = Math.min(samples.length, idx + 11);
    const slice = samples.slice(start, end);
    sendSeriesDetail(ctx.player, TAG, `${pat.name} vy, dy, vx, vz (x1000, t0=離陸)`, [
      { label: "vy", values: slice.map((s) => s.velocity.y) },
      {
        label: "dy",
        values: slice.map((s, k) => {
          const prev = start + k > 0 ? samples[start + k - 1] : null;
          return prev ? s.location.y - prev.location.y : "-";
        }),
      },
      { label: "vx", values: slice.map((s) => s.velocity.x) },
      { label: "vz", values: slice.map((s) => s.velocity.z) },
    ]);
  }
}

function cleanupSession(ctx: DebugCallbackContext, session: Session, reason?: string): void {
  if (session.finished) return;
  session.finished = true;
  restoreOrigin(ctx.player, session.origin);
  restoreSavedBlocks(session.origin.dimension, session.savedBlocks);

  ctx.log(reason ? "warn" : "head", `${reason ?? "計測完了"}: ${session.completedCount}/${session.patterns.length} パターン完了`);
  ctx.done();
}

function advancePattern(ctx: DebugCallbackContext, session: Session): void {
  const cur = session.patterns[session.patternIndex];
  if (cur && session.takeoffIndex >= 0) {
    reportJump(ctx, cur, session.samples, session.takeoffIndex, session.detail);
    session.completedCount++;
  }

  session.patternIndex++;
  if (session.patternIndex >= session.patterns.length) {
    cleanupSession(ctx, session);
    return;
  }

  if (!startPattern(ctx, session)) {
    cleanupSession(ctx, session, "TP失敗のため中止しました");
  }
}

function stepSession(ctx: DebugCallbackContext, session: Session): void {
  const player = ctx.player;
  if (player.isFlying || player.isGliding) {
    cleanupSession(ctx, session, "飛行または滑空状態のため中断しました");
    return;
  }

  const sample = readSample(player);

  if (session.phase === "settle") {
    session.phaseTicks++;
    if (session.phaseTicks >= SETTLE_TICKS) {
      session.phase = "wait_jump";
      session.phaseTicks = 0;
      session.preHistory = [sample];
    }
    return;
  }

  if (session.phase === "wait_jump") {
    const prev = session.preHistory[session.preHistory.length - 1];
    const tookOff = prev !== undefined && prev.isOnGround && sample.velocity.y > 0.1 && !sample.isOnGround;

    if (tookOff) {
      session.samples = [...session.preHistory, sample];
      session.takeoffIndex = session.preHistory.length;
      session.phase = "post_jump";
      session.phaseTicks = 0;
      return;
    }

    session.preHistory.push(sample);
    if (session.preHistory.length > PRE_HISTORY_LEN) session.preHistory.shift();

    session.phaseTicks++;
    if (session.phaseTicks >= WAIT_JUMP_TIMEOUT) {
      cleanupSession(ctx, session, "ジャンプ待ちがタイムアウトしました");
    }
    return;
  }

  session.samples.push(sample);
  session.phaseTicks++;
  if (session.phaseTicks >= POST_JUMP_TICKS) {
    advancePattern(ctx, session);
  }
}

export function registerJumpCallback(): void {
  registerDebugCallback({
    name: "jump",
    tag: TAG,
    description: "地上ジャンプの上方向初速とダッシュジャンプの水平ボーナスを計測します（args: [pattern]）",
    start(ctx) {
      const player = ctx.player;
      if (player.isFlying || player.isGliding) {
        ctx.log("error", "飛行・滑空を解除してから実行してください");
        return null;
      }

      const patParam = argStr(ctx.args, "pattern", 0);
      const patName: JumpPatternName = (PATTERN_VALUES as readonly string[]).includes(patParam ?? "")
        ? (patParam as JumpPatternName)
        : "all";
      const patterns = patName === "all" ? JUMP_PATTERNS : JUMP_PATTERNS.filter((p) => p.name === patName);

      const origin = captureOrigin(player);
      const { spawnPoint, savedBlocks } = buildPlatform(origin.dimension, origin.location);

      const session: Session = {
        patterns,
        patternIndex: 0,
        detail: ctx.args.detail,
        origin,
        spawnPoint,
        savedBlocks,
        phase: "settle",
        phaseTicks: 0,
        preHistory: [],
        samples: [],
        takeoffIndex: -1,
        completedCount: 0,
        finished: false,
      };

      ctx.log("status", `開始 (${patName}, ${patterns.length} パターン${session.detail ? ", detail" : ""})`);
      if (!startPattern(ctx, session)) {
        cleanupSession(ctx, session, "TP失敗のため中止しました");
        return null;
      }

      return {
        step: () => stepSession(ctx, session),
        cleanup: () => cleanupSession(ctx, session, "計測を打ち切りました"),
      };
    },
  });
}
