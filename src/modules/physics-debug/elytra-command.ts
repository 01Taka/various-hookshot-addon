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
import { CHAT_BODY, CHAT_HEAD, fmt, fmtParam, sendSeriesDetail } from "./chat-format";
import {
  cleanupElytraEffects,
  ELYTRA_EFFECT_ENUM,
  ElytraEffectState,
  formatElytraEffectTag,
  registerElytraEffectEnum,
  resolveElytraEffectState,
  syncElytraEffects,
} from "./elytra-effect";
import {
  analyzeDirectionalKick,
  analyzeGlideSamples,
  analyzeProbeTransitions,
  AxisKickReport,
  checkEquilibrium,
  countStaleTicks,
  EquilibriumSummary,
  GlideBucketStats,
  GlideImpulse,
  GlideSample,
  isSameLocation,
  LagSummary,
  ProbeTransitionReport,
  RangeStats,
} from "./elytra-analysis";

/**
 * エリトラ滑空中（player.isGliding === true）の空気抵抗・釣り合い速度・インパルス効きを自動計測するコマンド。
 *
 *   /various_hookshot_addon:elytra [mode] [pitch] [ticks] [detail] [runs] [effect]
 *
 * - mode:
 *   - scan（既定）: 上空 5000m に TP し、各方向で向きと初速を設定して速度が釣り合うまで自動計測する
 *   - strict: scan と同じ内容を、settle で lagLevel=0 を待ってから計測し、計測区間に stale（古い読み取り）が出たら即座にやり直す厳密モード
 *   - free: その場で滑空開始を待ち、滑空中の速度変化を毎 tick 記録する
 *   - auto: 上空 5000m に TP して滑空開始（ジャンプ入力）を待ち、単一方向を計測後に戻る
 * - pitch: auto モードで TP するときの初期ピッチ角（度、-89〜+89。省略時は現在の向き。上向きが負、下向きが正）
 * - ticks: 1 パターンあたりの最大計測 tick 数（scan/strict は省略時 400・20〜600、free/auto は省略時 80・10〜600）
 * - detail: true で tick ごとの詳細系列（x1000）をチャットに出す
 * - runs: scan/strict の周回数（scan 既定 2・strict 既定 1、1〜5）
 *
 * 計測中にもう一度実行すると、その時点で打ち切って結果を表示します（scan/strict/auto は元の位置に戻します）。
 */

const COMMAND_NAME = "various_hookshot_addon:elytra";
const TAG = "Elytra";
const MODE_ENUM = "various_hookshot_addon:elytra_mode";
const MODE_VALUES = ["scan", "strict", "free", "auto"] as const;
type Mode = (typeof MODE_VALUES)[number];

const MEASURE_ALTITUDE = 5000;
const DEFAULT_TICKS = 80;
const MIN_TICKS = 10;
const MAX_TICKS = 600;
const DEFAULT_SCAN_MAX_TICKS = 400;
const MIN_SCAN_MAX_TICKS = 20;
const DEFAULT_SCAN_RUNS = 2;
const MAX_SCAN_RUNS = 5;
const MAX_STRICT_RETRIES = 10;
const KICK_PATTERN_TICKS = 42;
const PROBE_PATTERN_TICKS = 25;
const WAIT_GLIDE_TIMEOUT = 600;
const AUTO_SETTLE_TICKS = 3;
const SCAN_SETTLE_TICKS = 3;
const MAX_STRICT_LAG_WAIT_TICKS = 80;
const POST_V0_SETTLE_TICKS = 2;
const INPUT_CLEAR_WAIT_TICKS = 40;
const RESISTANCE_TICKS = 100;

type KickFrame = "x" | "y" | "z" | "fwd" | "upv";

interface KickSpec {
  frame: KickFrame;
  amount: number;
}

interface ScanPattern {
  label: string;
  pitch: number;
  yaw: number;
  initSpeed: number;
  /** 指定時は視線方向ではなくこの速度ベクトルを初期速度として設定する */
  initVelocity?: Vector3;
  kick: KickSpec | null;
  /** 指定時は釣り合いを待たず固定 tick で終了し、dvh/dvy プローブとして出力する */
  fixedTicks?: number;
}

function viewDirUnit(pitchDeg: number, yawDeg: number): Vector3 {
  const pitchRad = (pitchDeg * Math.PI) / 180;
  const yawRad = (yawDeg * Math.PI) / 180;
  const cosP = Math.cos(pitchRad);
  return {
    x: -Math.sin(yawRad) * cosP,
    y: -Math.sin(pitchRad),
    z: Math.cos(yawRad) * cosP,
  };
}

function upViewDirUnit(pitchDeg: number, yawDeg: number): Vector3 {
  return viewDirUnit(pitchDeg - 90, yawDeg);
}

function resolveKickDir(pattern: ScanPattern, frame: KickFrame): Vector3 {
  switch (frame) {
    case "x":
      return { x: 1, y: 0, z: 0 };
    case "y":
      return { x: 0, y: 1, z: 0 };
    case "z":
      return { x: 0, y: 0, z: 1 };
    case "fwd":
      return viewDirUnit(pattern.pitch, pattern.yaw);
    case "upv":
      return upViewDirUnit(pattern.pitch, pattern.yaw);
  }
}

const SCAN_PATTERNS: ScanPattern[] = [
  { label: "kick_fwd_p30(+30°,進行)", pitch: 30, yaw: 0, initSpeed: 1.0, kick: { frame: "fwd", amount: 0.4 } },
  { label: "kick_upv_p30(+30°,視線縦)", pitch: 30, yaw: 0, initSpeed: 1.0, kick: { frame: "upv", amount: 0.3 } },
  { label: "kick_fwd_p60(+60°,進行)", pitch: 60, yaw: 0, initSpeed: 1.0, kick: { frame: "fwd", amount: 0.4 } },
  { label: "kick_upv_p60(+60°,視線縦)", pitch: 60, yaw: 0, initSpeed: 1.0, kick: { frame: "upv", amount: 0.3 } },
  { label: "kick_z_slow(0°,v=0.4)", pitch: 0, yaw: 0, initSpeed: 0.4, kick: { frame: "z", amount: 0.2 } },
  { label: "kick_z_fast(0°,v=2.5)", pitch: 0, yaw: 0, initSpeed: 2.5, kick: { frame: "z", amount: 0.4 } },
  { label: "kick_y_fast(0°,v=2.5)", pitch: 0, yaw: 0, initSpeed: 2.5, kick: { frame: "y", amount: 0.3 } },
  { label: "kick_x_fast(0°,v=2.5)", pitch: 0, yaw: 0, initSpeed: 2.5, kick: { frame: "x", amount: 0.4 } },
  {
    label: "probe_p0_vy+(0°,vh=1,vy=+0.5)",
    pitch: 0,
    yaw: 0,
    initSpeed: 1.0,
    initVelocity: { x: 0, y: 0.5, z: 1.0 },
    kick: null,
    fixedTicks: PROBE_PATTERN_TICKS,
  },
  {
    label: "probe_p0_vy-(0°,vh=1,vy=-0.5)",
    pitch: 0,
    yaw: 0,
    initSpeed: 1.0,
    initVelocity: { x: 0, y: -0.5, z: 1.0 },
    kick: null,
    fixedTicks: PROBE_PATTERN_TICKS,
  },
  {
    label: "probe_p30_vy0(+30°,vh=1,vy=0)",
    pitch: 30,
    yaw: 0,
    initSpeed: 1.0,
    initVelocity: { x: 0, y: 0, z: 1.0 },
    kick: null,
    fixedTicks: PROBE_PATTERN_TICKS,
  },
  {
    label: "probe_m30_vh2(-30°,vh=2,vy=0)",
    pitch: -30,
    yaw: 0,
    initSpeed: 2.0,
    initVelocity: { x: 0, y: 0, z: 2.0 },
    kick: null,
    fixedTicks: PROBE_PATTERN_TICKS,
  },
];

interface OriginState {
  location: Vector3;
  rotation: Vector2;
  dimension: Dimension;
}

interface Session {
  mode: Mode;
  targetPitch: number | null;
  totalTicks: number;
  detail: boolean;
  effect: ElytraEffectState;
  origin: OriginState | null;
  patterns: ScanPattern[];
  runs: number;
  runIndex: number;
  patternIndex: number;
  strictAttempt: number;
  phase: "wait_glide" | "wait_input_clear" | "settle" | "apply_v0" | "post_v0_settle" | "measure";
  waitTicks: number;
  waitNotified: boolean;
  settleTicks: number;
  postV0Ticks: number;
  elapsed: number;
  samples: GlideSample[];
  completedSummaries: string[];
}

const sessions = new Map<string, Session>();
let initialized = false;

function hasElytraEquipped(player: Player): boolean {
  return getEquipmentItem(player, EquipmentSlot.Chest)?.typeId === "minecraft:elytra";
}

function getMeasureY(origin: OriginState): number {
  return Math.max(MEASURE_ALTITUDE, origin.location.y);
}

function getFallbackAltitudes(origin: OriginState): number[] {
  const maxY = origin.dimension.heightRange.max;
  return [
    getMeasureY(origin),
    Math.max(2000, origin.location.y),
    Math.max(maxY + 1000, origin.location.y),
    Math.max(maxY + 320, origin.location.y),
  ];
}

function velocityAlongAngles(pitchDeg: number, yawDeg: number, speed: number): Vector3 {
  const pitchRad = (pitchDeg * Math.PI) / 180;
  const yawRad = (yawDeg * Math.PI) / 180;
  const cosP = Math.cos(pitchRad);
  return {
    x: -Math.sin(yawRad) * cosP * speed,
    y: -Math.sin(pitchRad) * speed,
    z: Math.cos(yawRad) * cosP * speed,
  };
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
    } catch {
      // clearVelocity が失敗しても続行
    }
    player.addEffect("resistance", RESISTANCE_TICKS, {
      amplifier: 4,
      showParticles: false,
    });
  } catch {
    // 戻せない場合はそのままにする
  }
}

function fmtRange(r: RangeStats | null, digits = 4): string {
  if (!r) return "-";
  if (r.count === 1) return fmt(r.mean, digits);
  return `${fmt(r.mean, digits)}(${fmt(r.min, 3)}..${fmt(r.max, 3)})`;
}

function formatEquilibriumSuffix(eq: EquilibriumSummary | null): string {
  if (!eq) return "";
  const tag = eq.reached ? `釣り合い@t${eq.ticks}` : `上限t${eq.ticks}`;
  return ` | ${tag} spd:${fmt(eq.startSpeed, 2)}→${fmt(eq.endSpeed, 3)}(vh=${fmt(eq.endVh, 3)},vy=${fmt(eq.endVy, 3)})`;
}

function formatLagTag(lag: LagSummary, stale = 0): string {
  const stalePart = stale > 0 ? `,st=${stale}` : "";
  return `lag=${lag.min}..${lag.max}(>${lag.nonZero}${stalePart})`;
}

function formatBucketLine(
  b: GlideBucketStats,
  prefix?: string,
  eq?: EquilibriumSummary | null,
  lag?: LagSummary,
  stale = 0,
  dxVelRatio?: RangeStats | null,
): string {
  const label = prefix ?? b.label;
  const lagStr = lag ? ` ${formatLagTag(lag, stale)}` : "";
  const dxStr = dxVelRatio ? ` dx/v=${fmt(dxVelRatio.mean, 4)}` : "";
  return (
    `${CHAT_BODY}${label} n=${b.count} pitch=${b.avgPitch.toFixed(1)}° | ` +
    `|v'|/|v|=${fmtRange(b.speedRatio)} vh'/vh=${fmtRange(b.vhRatio)} ` +
    `dragNoG=${fmt(b.dragNoG.mean, 4)}${dxStr}${formatEquilibriumSuffix(eq ?? null)}${lagStr}`
  );
}

function formatKickLine(label: string, frame: KickFrame, r: AxisKickReport): string {
  const axisLabel = `${frame}'/${frame}`;
  const fitStr = r.linearFit
    ? `fit(a=${fmt(r.linearFit.a, 4)},b=${fmt(r.linearFit.b, 4)},rms=${fmt(r.linearFit.rms, 4)})`
    : "fit(-)";
  return (
    `${CHAT_BODY}${label} k=${r.kickCount}(stale=${r.staleKicks}) | ` +
    `${axisLabel}=${fmtRange(r.axisDrag)} ${fitStr} | ` +
    `I効き 次t=${fmtRange(r.nextRawEff, 3)} 線形=${fmtRange(r.nextLinearEff, 3)} t2=${fmtRange(r.next2LinearEff, 3)} ${formatLagTag(r.lag)}`
  );
}

function formatProbeLine(label: string, r: ProbeTransitionReport): string {
  const dxStr = r.dxVelRatio ? ` dx/v=${fmt(r.dxVelRatio.mean, 4)}` : "";
  return (
    `${CHAT_BODY}${label} n=${r.count} | ` +
    `vh:${fmt(r.startVh, 2)}→${fmt(r.endVh, 3)}(d=${fmt(r.avgDvh, 4)}) ` +
    `vy:${fmt(r.startVy, 2)}→${fmt(r.endVy, 3)}(d=${fmt(r.avgDvy, 4)})${dxStr} ${formatLagTag(r.lag)}`
  );
}

function sendDetail(player: Player, samples: GlideSample[], titleSuffix = ""): void {
  if (samples.length < 2) return;

  const pitchVals: string[] = [];
  const spdVals: number[] = [];
  const vhVals: number[] = [];
  const vyVals: number[] = [];
  const rSpdVals: Array<number | string> = [];
  const rVhVals: Array<number | string> = [];

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const spd = Math.hypot(s.velocity.x, s.velocity.y, s.velocity.z);
    const vh = Math.hypot(s.velocity.x, s.velocity.z);
    pitchVals.push(`${s.pitch.toFixed(1)}`);
    spdVals.push(spd);
    vhVals.push(vh);
    vyVals.push(s.velocity.y);

    if (i === 0) {
      rSpdVals.push("-");
      rVhVals.push("-");
    } else {
      const prev = samples[i - 1];
      const prevSpd = Math.hypot(prev.velocity.x, prev.velocity.y, prev.velocity.z);
      const prevVh = Math.hypot(prev.velocity.x, prev.velocity.z);
      rSpdVals.push(prevSpd >= 0.05 ? spd / prevSpd : "-");
      rVhVals.push(prevVh >= 0.03 ? vh / prevVh : "-");
    }
  }

  sendSeriesDetail(player, TAG, `pitch(°), spd, vh, vy, r_spd, r_vh${titleSuffix}`, [
    { label: "pitch", values: pitchVals },
    { label: "spd  ", values: spdVals },
    { label: "vh   ", values: vhVals },
    { label: "vy   ", values: vyVals },
    { label: "r_spd", values: rSpdVals },
    { label: "r_vh ", values: rVhVals },
  ]);
}

function teleportForPattern(
  player: Player,
  origin: OriginState,
  pitch: number,
  yaw: number,
  keepVelocity: boolean,
): number | null {
  const candidates = getFallbackAltitudes(origin);
  let lastError: unknown = null;

  for (const targetY of candidates) {
    try {
      player.teleport(
        {
          x: origin.location.x,
          y: targetY,
          z: origin.location.z,
        },
        {
          dimension: origin.dimension,
          rotation: { x: pitch, y: yaw },
          keepVelocity,
          checkForBlocks: false,
        },
      );
      motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
      try {
        player.clearVelocity();
      } catch {
        // clearVelocity が失敗しても続行
      }
      try {
        player.setRotation({ x: pitch, y: yaw });
      } catch {
        // setRotation が失敗しても teleport 側の rotation を使う
      }
      if (targetY !== candidates[0]) {
        player.sendMessage(
          `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}y=${Math.round(candidates[0])} へのTPに失敗したため y=${Math.round(targetY)} にフォールバックしました (${String(lastError)})`,
        );
      }
      return targetY;
    } catch (e) {
      lastError = e;
    }
  }

  player.sendMessage(`${CHAT_HEAD}[${TAG}] TP失敗: ${String(lastError)}`);
  return null;
}

function summarizeCurrentScanPattern(player: Player, session: Session): void {
  const pattern = session.patterns[session.patternIndex];
  if (!pattern || session.samples.length === 0) return;

  const runPrefix = session.runs > 1 ? `r${session.runIndex + 1}/${session.runs} ` : "";
  const label = `${runPrefix}${pattern.label}`;

  let line: string;
  if (pattern.kick) {
    const dir = resolveKickDir(pattern, pattern.kick.frame);
    const kickReport = analyzeDirectionalKick(session.samples, dir);
    line = formatKickLine(label, pattern.kick.frame, kickReport);
  } else if (pattern.fixedTicks) {
    const probeReport = analyzeProbeTransitions(session.samples);
    line = formatProbeLine(label, probeReport);
  } else {
    const report = analyzeGlideSamples(session.samples);
    const eq = checkEquilibrium(session.samples);
    line = report.overall
      ? formatBucketLine(report.overall, label, eq, report.lag, report.stalePairs, report.dxVelRatio)
      : `${CHAT_BODY}${label} 有効ペアなし (n=${report.totalSamples}, stale=${report.stalePairs}, ${formatLagTag(report.lag)})`;
  }

  session.completedSummaries.push(line);
  player.sendMessage(line);
  if (session.detail) {
    sendDetail(player, session.samples, ` [${label}]`);
  }
}

function isScanLikeMode(mode: Mode): boolean {
  return mode === "scan" || mode === "strict";
}

function retryStrictPattern(player: Player, session: Session, reason: string): boolean {
  const current = session.patterns[session.patternIndex];
  if (!current || session.strictAttempt >= MAX_STRICT_RETRIES) return false;

  session.strictAttempt++;
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}strict 即時再計測 (${session.strictAttempt}/${MAX_STRICT_RETRIES}): ${current.label} (${reason})`,
  );
  session.samples = [];
  session.elapsed = 0;
  session.settleTicks = 0;
  session.postV0Ticks = 0;
  session.waitTicks = 0;
  session.waitNotified = false;
  if (session.origin) {
    teleportForPattern(player, session.origin, current.pitch, current.yaw, false);
  }
  session.phase = "settle";
  return true;
}

function advanceScanPattern(player: Player, session: Session): void {
  const current = session.patterns[session.patternIndex];
  if (session.mode === "strict" && current && session.samples.length > 0) {
    const stale = countStaleTicks(session.samples);
    if (stale > 0 && retryStrictPattern(player, session, `stale=${stale}`)) {
      return;
    }
    if (stale > 0) {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}strict 上限到達 (${MAX_STRICT_RETRIES}回): ${current.label} を採用します`,
      );
    }
  }

  summarizeCurrentScanPattern(player, session);
  session.strictAttempt = 0;
  session.patternIndex++;
  if (session.patternIndex >= session.patterns.length) {
    session.runIndex++;
    if (session.runIndex >= session.runs) {
      finishSession(player, session);
      return;
    }
    session.patternIndex = 0;
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}] 周回 ${session.runIndex + 1}/${session.runs} を開始します`,
    );
  }

  const next = session.patterns[session.patternIndex];
  session.samples = [];
  session.elapsed = 0;
  session.settleTicks = 0;
  session.postV0Ticks = 0;
  session.waitTicks = 0;
  session.waitNotified = false;

  if (session.origin) {
    teleportForPattern(player, session.origin, next.pitch, next.yaw, false);
  }
  session.phase = "settle";
}

function finishSession(player: Player, session: Session, reason?: string): void {
  sessions.delete(player.id);
  cleanupElytraEffects(player, session.effect);
  if (session.origin) restoreOrigin(player, session.origin);

  const effTag = formatElytraEffectTag(session.effect);
  const head = reason ? `${CHAT_HEAD}[${TAG}] ${reason}` : `${CHAT_HEAD}[${TAG}] 計測完了${effTag}`;

  if (isScanLikeMode(session.mode)) {
    if (reason && session.samples.length >= 2) {
      summarizeCurrentScanPattern(player, session);
    }
    const totalExpected = session.patterns.length * session.runs;
    player.sendMessage(
      `${head}: ${session.completedSummaries.length}/${totalExpected} パターン完了 (${session.runs} 周)`,
    );
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}] 参考: 通常空中 vh'/vh=0.9100, vy'=0.9800·(vy−0.08)`,
    );
    return;
  }

  const report = analyzeGlideSamples(session.samples);
  const eq = checkEquilibrium(session.samples);
  player.sendMessage(
    `${head}: サンプル=${report.totalSamples}t, 有効ペア=${report.validPairs} ` +
      `(stale=${report.stalePairs}, 非滑空=${report.skippedNonGlide}, 低速=${report.skippedLowSpeed}, ${formatLagTag(report.lag)})`,
  );

  if (!report.overall) {
    player.sendMessage(`${CHAT_BODY}有効な滑空データがありませんでした（isGliding 中の連続ペアが不足）`);
    return;
  }

  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] 参考: 通常空中は vh'/vh=0.9100, vy'=0.9800·(vy−0.08)`,
  );
  player.sendMessage(formatBucketLine(report.overall, undefined, eq, report.lag, report.stalePairs));
  for (const bucket of report.buckets) {
    player.sendMessage(formatBucketLine(bucket));
  }

  if (session.detail) {
    sendDetail(player, session.samples);
  }
}

function getPatternMaxTicks(session: Session): number {
  const pattern = session.patterns[session.patternIndex];
  if (pattern?.fixedTicks) return pattern.fixedTicks;
  if (pattern?.kick) return KICK_PATTERN_TICKS;
  return session.totalTicks;
}

function getKickAmountForTick(session: Session): KickSpec | null {
  if (!isScanLikeMode(session.mode)) return null;
  const pattern = session.patterns[session.patternIndex];
  if (!pattern?.kick) return null;

  if (session.elapsed === 2 || session.elapsed === 22) {
    return pattern.kick;
  }
  if (session.elapsed === 12 || session.elapsed === 32) {
    return { frame: pattern.kick.frame, amount: -pattern.kick.amount };
  }
  return null;
}

function stepSession(player: Player, session: Session): void {
  syncElytraEffects(player, session.effect);
  const gliding = player.isGliding;

  if (session.phase === "wait_glide") {
    if (gliding) {
      if (isScanLikeMode(session.mode) && session.origin) {
        const current = session.patterns[session.patternIndex];
        const tpY = teleportForPattern(
          player,
          session.origin,
          current ? current.pitch : (session.targetPitch ?? player.getRotation().x),
          current ? current.yaw : player.getRotation().y,
          false,
        );
        if (tpY === null) {
          finishSession(player, session, "TP失敗のため中止しました");
          return;
        }
        session.phase = "wait_input_clear";
        session.waitTicks = 0;
        player.sendMessage(
          `${CHAT_HEAD}[${TAG}] 滑空を検知、y=${Math.round(tpY)} へ TP しました。2 秒後に再 TP して計測を開始します（操作を離してください）`,
        );
        return;
      }
      if (session.mode === "free") {
        session.phase = "measure";
      } else {
        session.phase = "settle";
        session.settleTicks = 0;
      }
      if (!session.waitNotified) {
        player.sendMessage(`${CHAT_HEAD}[${TAG}] 滑空を検知、計測を開始します`);
      }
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
      session.waitNotified = true;
      player.sendMessage(`${CHAT_HEAD}[${TAG}] 滑空が解除されました。ジャンプで再滑空してください`);
      return;
    }
    session.waitTicks++;
    if (session.waitTicks >= INPUT_CLEAR_WAIT_TICKS) {
      if (session.origin) {
        const first = session.patterns[session.patternIndex];
        const tpY = teleportForPattern(
          player,
          session.origin,
          first ? first.pitch : (session.targetPitch ?? player.getRotation().x),
          first ? first.yaw : player.getRotation().y,
          false,
        );
        if (tpY === null) {
          finishSession(player, session, "TP失敗のため中止しました");
          return;
        }
      }
      session.phase = "settle";
      session.settleTicks = 0;
      player.sendMessage(`${CHAT_HEAD}[${TAG}] 再 TP 完了、計測を開始します`);
    }
    return;
  }

  if (session.phase === "settle") {
    if (!gliding) {
      if (isScanLikeMode(session.mode)) {
        session.phase = "wait_glide";
        session.waitTicks = 0;
        if (!session.waitNotified) {
          session.waitNotified = true;
          player.sendMessage(`${CHAT_HEAD}[${TAG}] 滑空が解除されました。ジャンプで再滑空してください`);
        }
        return;
      }
      finishSession(player, session, "安定待ち中に滑空が終了しました");
      return;
    }
    if (player.isOnGround) {
      finishSession(player, session, "接地により計測終了");
      return;
    }
    const targetSettle = isScanLikeMode(session.mode) ? SCAN_SETTLE_TICKS : AUTO_SETTLE_TICKS;
    session.settleTicks++;
    if (session.settleTicks >= targetSettle) {
      if (
        session.mode === "strict" &&
        motionSystem.getLagLevel(player) > 0 &&
        session.settleTicks < MAX_STRICT_LAG_WAIT_TICKS
      ) {
        return;
      }
      session.phase = isScanLikeMode(session.mode) ? "apply_v0" : "measure";
    }
    return;
  }

  if (session.phase === "apply_v0") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      return;
    }
    const pattern = session.patterns[session.patternIndex];
    if (pattern) {
      const v0 = pattern.initVelocity
        ? pattern.initVelocity
        : velocityAlongAngles(pattern.pitch, pattern.yaw, pattern.initSpeed);
      const cur = player.getVelocity();
      try {
        player.applyImpulse({
          x: v0.x - cur.x,
          y: v0.y - cur.y,
          z: v0.z - cur.z,
        });
      } catch {
        // インパルス適用失敗時はそのまま計測する
      }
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
    if (session.postV0Ticks >= POST_V0_SETTLE_TICKS) {
      session.phase = "measure";
    }
    return;
  }

  // measure phase
  if (!gliding || player.isOnGround) {
    if (isScanLikeMode(session.mode) && session.samples.length >= 2) {
      advanceScanPattern(player, session);
      return;
    }
    finishSession(player, session, player.isOnGround ? "接地により計測終了" : "滑空終了により計測終了");
    return;
  }

  const rot = player.getRotation();
  const loc = { ...player.location };
  const lagLevel = motionSystem.getLagLevel(player);
  const prevSample = session.samples[session.samples.length - 1];
  const isStale = prevSample !== undefined && isSameLocation(prevSample.location, loc);

  if (session.mode === "strict" && isStale) {
    if (retryStrictPattern(player, session, `stale@t${session.elapsed}`)) {
      return;
    }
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
    lagLevel,
  };

  const kick = getKickAmountForTick(session);
  if (kick) {
    const pattern = session.patterns[session.patternIndex];
    const dir = pattern ? resolveKickDir(pattern, kick.frame) : { x: 0, y: 0, z: 1 };
    const imp: Vector3 = {
      x: dir.x * kick.amount,
      y: dir.y * kick.amount,
      z: dir.z * kick.amount,
    };
    try {
      player.applyImpulse(imp);
    } catch {
      // 適用失敗時もそのまま記録を続ける
    }
    const recorded: GlideImpulse = { dir, amount: kick.amount, label: kick.frame };
    sample.impulse = recorded;
  }

  session.samples.push(sample);
  session.elapsed++;

  if (isScanLikeMode(session.mode)) {
    const pattern = session.patterns[session.patternIndex];
    const maxTicks = getPatternMaxTicks(session);
    if (!pattern?.kick && !pattern?.fixedTicks) {
      const eq = checkEquilibrium(session.samples);
      if (eq?.reached || session.elapsed >= maxTicks) {
        advanceScanPattern(player, session);
      }
    } else if (session.elapsed >= maxTicks) {
      advanceScanPattern(player, session);
    }
  } else if (session.elapsed >= session.totalTicks) {
    finishSession(player, session);
  }
}

/**
 * エリトラ滑空中の空気抵抗計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initElytraCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(MODE_ENUM, [...MODE_VALUES]);
    registerElytraEffectEnum(event.customCommandRegistry);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "上空5000mへTPし、エリトラ滑空中の各方向の抵抗・釣り合い速度・インパルス効きを計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: MODE_ENUM, type: CustomCommandParamType.Enum },
          { name: "pitch", type: CustomCommandParamType.Float },
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "detail", type: CustomCommandParamType.Boolean },
          { name: "runs", type: CustomCommandParamType.Integer },
          { name: ELYTRA_EFFECT_ENUM, type: CustomCommandParamType.Enum },
        ],
      },
      (
        origin,
        modeParam?: string,
        pitchParam?: number,
        ticksParam?: number,
        detailParam?: boolean,
        runsParam?: number,
        effectParam?: string,
      ) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }

        system.run(() => {
          if (!player.isValid) return;

          const running = sessions.get(player.id);
          if (running) {
            finishSession(player, running, "計測を打ち切りました");
            return;
          }

          if (!hasElytraEquipped(player)) {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}チェストスロットにエリトラ（minecraft:elytra）を装備してから実行してください`,
            );
            return;
          }

          const wasGliding = player.isGliding;
          const mode: Mode = (MODE_VALUES as readonly string[]).includes(modeParam ?? "")
            ? (modeParam as Mode)
            : "scan";

          const scanLike = isScanLikeMode(mode);
          const totalTicks = scanLike
            ? Math.min(
                MAX_TICKS,
                Math.max(MIN_SCAN_MAX_TICKS, Math.floor(ticksParam ?? DEFAULT_SCAN_MAX_TICKS)),
              )
            : Math.min(MAX_TICKS, Math.max(MIN_TICKS, Math.floor(ticksParam ?? DEFAULT_TICKS)));
          const targetPitch =
            pitchParam !== undefined ? Math.min(89, Math.max(-89, pitchParam)) : null;
          const detail = detailParam ?? false;
          const defaultRuns = mode === "strict" ? 1 : DEFAULT_SCAN_RUNS;
          const runs = scanLike
            ? Math.min(MAX_SCAN_RUNS, Math.max(1, Math.floor(runsParam ?? defaultRuns)))
            : 1;
          const effect = resolveElytraEffectState(player, effectParam);

          let savedOrigin: OriginState | null = null;
          let actualY = MEASURE_ALTITUDE;
          if (mode === "auto" || scanLike) {
            const loc = { ...player.location };
            const rot = player.getRotation();
            const dim = player.dimension;
            savedOrigin = { location: loc, rotation: rot, dimension: dim };

            if (scanLike) {
              if (wasGliding) {
                const tpResult = teleportForPattern(
                  player,
                  savedOrigin,
                  SCAN_PATTERNS[0].pitch,
                  SCAN_PATTERNS[0].yaw,
                  false,
                );
                if (tpResult === null) return;
                actualY = tpResult;
              }
            } else {
              const tpResult = teleportForPattern(
                player,
                savedOrigin,
                targetPitch ?? rot.x,
                rot.y,
                false,
              );
              if (tpResult === null) return;
              actualY = tpResult;
            }
          }

          const phase: Session["phase"] = scanLike
            ? wasGliding
              ? "settle"
              : "wait_glide"
            : mode === "auto"
              ? "wait_glide"
              : wasGliding
                ? "measure"
                : "wait_glide";

          const session: Session = {
            mode,
            targetPitch,
            totalTicks,
            detail,
            effect,
            origin: savedOrigin,
            patterns: scanLike ? SCAN_PATTERNS : [],
            runs,
            runIndex: 0,
            patternIndex: 0,
            strictAttempt: 0,
            phase,
            waitTicks: 0,
            waitNotified: false,
            settleTicks: 0,
            postV0Ticks: 0,
            elapsed: 0,
            samples: [],
            completedSummaries: [],
          };
          sessions.set(player.id, session);

          const effTag = formatElytraEffectTag(effect);
          if (scanLike) {
            const y = Math.round(actualY);
            const strictNote = mode === "strict" ? "・無ラグまで再計測" : "";
            const note = wasGliding
              ? `y=${y} で自動スキャン開始（${SCAN_PATTERNS.length} パターン × ${runs} 周、釣り合いまで計測${strictNote}）`
              : `滑空状態になるまで待機します（滑空開始後に y=${y} へ TP して ${SCAN_PATTERNS.length} パターン × ${runs} 周を自動計測${strictNote}）`;
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] ${mode}${effTag} (最大${totalTicks}t/pattern, ${runs}周${detail ? ", detail" : ""}): ${note}`,
            );
            return;
          }

          const pitchNote = targetPitch !== null ? ` pitch=${fmtParam(targetPitch)}°` : "";
          const waitNote =
            phase === "measure"
              ? "滑空中のため即記録開始"
              : "ジャンプ入力で滑空を開始してください";
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 開始 (${mode}${effTag}${pitchNote}, ${totalTicks}t${detail ? ", detail" : ""}): ${waitNote}`,
          );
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
