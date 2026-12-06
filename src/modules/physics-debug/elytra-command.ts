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
import { getEquipmentItem } from "../../lib/addon-utils/item/equipment.utils";
import { CHAT_BODY, CHAT_HEAD, fmt, fmtParam, sendSeriesDetail } from "./chat-format";
import {
  analyzeAxisKick,
  analyzeGlideSamples,
  AxisKickReport,
  AxisName,
  GlideBucketStats,
  GlideImpulse,
  GlideSample,
  RangeStats,
} from "./elytra-analysis";

/**
 * エリトラ滑空中（player.isGliding === true）の空気抵抗・速度保持率・インパルス効きを計測するコマンド。
 *
 *   /various_hookshot_addon:elytra [mode] [pitch] [ticks] [detail]
 *
 * - mode:
 *   - scan（滑空中に mode 省略時の既定）: 上空へ TP しつつ視線方向（水平・上昇・降下・急降下）と
 *     左右・上下・前後のインパルス応答を自動で連続計測し、最後に元の位置へ戻す
 *   - free（非滑空中に mode 省略時の既定）: その場で滑空開始を待ち、滑空中の速度変化を毎 tick 記録する
 *   - auto: 上空に TP して滑空開始（ジャンプ入力）を待ち、単一パターンを計測後に元の位置へ戻す
 * - pitch: auto モードで TP するときの初期ピッチ角（度、-89〜+89。省略時は現在の向き。上向きが負、下向きが正）
 * - ticks: 計測 tick 数（free/auto は省略時 80・10〜400、scan は 1 パターンあたり省略時 22・16〜100）
 * - detail: true で tick ごとの詳細系列（x1000）をチャットに出す
 *
 * 計測中にもう一度実行すると、その時点で打ち切って結果を表示します（scan/auto は元の位置に戻します）。
 */

const COMMAND_NAME = "various_hookshot_addon:elytra";
const TAG = "Elytra";
const MODE_ENUM = "various_hookshot_addon:elytra_mode";
const MODE_VALUES = ["scan", "free", "auto"] as const;
type Mode = (typeof MODE_VALUES)[number];

const DEFAULT_TICKS = 80;
const MIN_TICKS = 10;
const MAX_TICKS = 400;
const DEFAULT_SCAN_TICKS = 22;
const MIN_SCAN_TICKS = 16;
const MAX_SCAN_TICKS = 100;
const WAIT_GLIDE_TIMEOUT = 200;
const AUTO_SETTLE_TICKS = 3;
const SCAN_SETTLE_TICKS = 4;
const AUTO_ABOVE_MAX = 200;
const RESISTANCE_TICKS = 100;

interface KickSpec {
  axis: AxisName;
  amount: number;
}

interface ScanPattern {
  label: string;
  pitch: number;
  yaw: number;
  kick: KickSpec | null;
}

const SCAN_PATTERNS: ScanPattern[] = [
  { label: "level(0°)", pitch: 0, yaw: 0, kick: null },
  { label: "up(-30°)", pitch: -30, yaw: 0, kick: null },
  { label: "down(+30°)", pitch: 30, yaw: 0, kick: null },
  { label: "dive(+60°)", pitch: 60, yaw: 0, kick: null },
  { label: "kick_x(左右)", pitch: 0, yaw: 0, kick: { axis: "x", amount: 0.4 } },
  { label: "kick_y(上下)", pitch: 0, yaw: 0, kick: { axis: "y", amount: 0.3 } },
  { label: "kick_z(前後)", pitch: 0, yaw: 0, kick: { axis: "z", amount: 0.4 } },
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
  origin: OriginState | null;
  patterns: ScanPattern[];
  patternIndex: number;
  phase: "wait_glide" | "settle" | "measure";
  waitTicks: number;
  waitNotified: boolean;
  settleTicks: number;
  elapsed: number;
  samples: GlideSample[];
  completedSummaries: string[];
}

const sessions = new Map<string, Session>();
let initialized = false;

function hasElytraEquipped(player: Player): boolean {
  return getEquipmentItem(player, EquipmentSlot.Chest)?.typeId === "minecraft:elytra";
}

function restoreOrigin(player: Player, origin: OriginState): void {
  try {
    player.teleport(origin.location, {
      dimension: origin.dimension,
      rotation: origin.rotation,
      keepVelocity: false,
    });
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

function formatBucketLine(b: GlideBucketStats, prefix?: string): string {
  const label = prefix ?? b.label;
  return (
    `${CHAT_BODY}${label} n=${b.count} pitch=${b.avgPitch.toFixed(1)}° spd=${fmt(b.avgSpeed, 3)} | ` +
    `|v'|/|v|=${fmtRange(b.speedRatio)} vh'/vh=${fmtRange(b.vhRatio)} ` +
    `dragNoG=${fmt(b.dragNoG.mean, 4)} dvy=${fmt(b.avgVyDelta, 4)} a⊥=${fmt(b.avgAPerp, 4)}`
  );
}

function formatKickLine(label: string, r: AxisKickReport): string {
  const axisLabel = `${r.axis}'/${r.axis}`;
  return (
    `${CHAT_BODY}${label} k=${r.kickCount}(stale=${r.staleKicks}) | ` +
    `軸抗力 ${axisLabel}=${fmtRange(r.axisDrag)} | ` +
    `I効き 即時=${fmtRange(r.immediateEff, 3)} 次t=${fmtRange(r.nextRawEff, 3)} 補正=${fmtRange(r.nextAdjustedEff, 3)}`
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
): void {
  try {
    player.teleport(
      {
        x: origin.location.x,
        y: origin.dimension.heightRange.max + AUTO_ABOVE_MAX,
        z: origin.location.z,
      },
      {
        dimension: origin.dimension,
        rotation: { x: pitch, y: yaw },
        keepVelocity,
      },
    );
  } catch {
    // TP 失敗時は現在位置のまま継続
  }
}

function summarizeCurrentScanPattern(player: Player, session: Session): void {
  const pattern = session.patterns[session.patternIndex];
  if (!pattern || session.samples.length === 0) return;

  let line: string;
  if (pattern.kick) {
    const kickReport = analyzeAxisKick(session.samples, pattern.kick.axis);
    line = formatKickLine(pattern.label, kickReport);
  } else {
    const report = analyzeGlideSamples(session.samples);
    line = report.overall
      ? formatBucketLine(report.overall, pattern.label)
      : `${CHAT_BODY}${pattern.label} 有効ペアなし (n=${report.totalSamples}, stale=${report.stalePairs})`;
  }

  session.completedSummaries.push(line);
  player.sendMessage(line);
  if (session.detail) {
    sendDetail(player, session.samples, ` [${pattern.label}]`);
  }
}

function advanceScanPattern(player: Player, session: Session): void {
  summarizeCurrentScanPattern(player, session);
  session.patternIndex++;
  if (session.patternIndex >= session.patterns.length) {
    finishSession(player, session);
    return;
  }

  const next = session.patterns[session.patternIndex];
  session.samples = [];
  session.elapsed = 0;
  session.settleTicks = 0;
  session.waitTicks = 0;
  session.waitNotified = false;

  if (session.origin) {
    teleportForPattern(player, session.origin, next.pitch, next.yaw, true);
  }
  session.phase = "settle";
}

function finishSession(player: Player, session: Session, reason?: string): void {
  sessions.delete(player.id);
  if (session.origin) restoreOrigin(player, session.origin);

  const head = reason ? `${CHAT_HEAD}[${TAG}] ${reason}` : `${CHAT_HEAD}[${TAG}] 計測完了`;

  if (session.mode === "scan") {
    if (reason && session.samples.length >= 2) {
      summarizeCurrentScanPattern(player, session);
    }
    player.sendMessage(
      `${head}: ${session.completedSummaries.length}/${session.patterns.length} パターン完了`,
    );
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}] 参考: 通常空中 vh'/vh=0.9100, vy'=0.9800·(vy−0.08)`,
    );
    return;
  }

  const report = analyzeGlideSamples(session.samples);
  player.sendMessage(
    `${head}: サンプル=${report.totalSamples}t, 有効ペア=${report.validPairs} ` +
      `(stale=${report.stalePairs}, 非滑空=${report.skippedNonGlide}, 低速=${report.skippedLowSpeed})`,
  );

  if (!report.overall) {
    player.sendMessage(`${CHAT_BODY}有効な滑空データがありませんでした（isGliding 中の連続ペアが不足）`);
    return;
  }

  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] 参考: 通常空中は vh'/vh=0.9100, vy'=0.9800·(vy−0.08)`,
  );
  player.sendMessage(formatBucketLine(report.overall));
  for (const bucket of report.buckets) {
    player.sendMessage(formatBucketLine(bucket));
  }

  if (session.detail) {
    sendDetail(player, session.samples);
  }
}

function getKickAmountForTick(session: Session): KickSpec | null {
  if (session.mode !== "scan") return null;
  const pattern = session.patterns[session.patternIndex];
  if (!pattern?.kick) return null;

  const firstKickTick = 2;
  const secondKickTick = Math.max(8, Math.floor(session.totalTicks / 2));
  if (session.elapsed === firstKickTick) {
    return pattern.kick;
  }
  if (session.elapsed === secondKickTick) {
    return { axis: pattern.kick.axis, amount: -pattern.kick.amount };
  }
  return null;
}

function stepSession(player: Player, session: Session): void {
  const gliding = player.isGliding;

  if (session.phase === "wait_glide") {
    if (gliding) {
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

  if (session.phase === "settle") {
    if (!gliding) {
      if (session.mode === "scan") {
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
    const targetSettle = session.mode === "scan" ? SCAN_SETTLE_TICKS : AUTO_SETTLE_TICKS;
    session.settleTicks++;
    if (session.settleTicks >= targetSettle) {
      session.phase = "measure";
    }
    return;
  }

  // measure phase
  if (!gliding || player.isOnGround) {
    if (session.mode === "scan" && session.samples.length >= 2) {
      advanceScanPattern(player, session);
      return;
    }
    finishSession(player, session, player.isOnGround ? "接地により計測終了" : "滑空終了により計測終了");
    return;
  }

  const rot = player.getRotation();
  const sample: GlideSample = {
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
  };

  const kick = getKickAmountForTick(session);
  if (kick) {
    const imp: Vector3 = {
      x: kick.axis === "x" ? kick.amount : 0,
      y: kick.axis === "y" ? kick.amount : 0,
      z: kick.axis === "z" ? kick.amount : 0,
    };
    let vAfter: number | null = null;
    try {
      player.applyImpulse(imp);
      vAfter = player.getVelocity()[kick.axis];
    } catch {
      vAfter = null;
    }
    const recorded: GlideImpulse = { axis: kick.axis, amount: kick.amount, vAfter };
    sample.impulse = recorded;
  }

  session.samples.push(sample);
  session.elapsed++;

  if (session.elapsed >= session.totalTicks) {
    if (session.mode === "scan") {
      advanceScanPattern(player, session);
    } else {
      finishSession(player, session);
    }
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
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "エリトラ滑空中（isGliding）の空気抵抗・方向別抵抗・インパルス効きを自動計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: MODE_ENUM, type: CustomCommandParamType.Enum },
          { name: "pitch", type: CustomCommandParamType.Float },
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "detail", type: CustomCommandParamType.Boolean },
        ],
      },
      (
        origin,
        modeParam?: string,
        pitchParam?: number,
        ticksParam?: number,
        detailParam?: boolean,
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
            : wasGliding
              ? "scan"
              : "free";

          const totalTicks =
            mode === "scan"
              ? Math.min(MAX_SCAN_TICKS, Math.max(MIN_SCAN_TICKS, Math.floor(ticksParam ?? DEFAULT_SCAN_TICKS)))
              : Math.min(MAX_TICKS, Math.max(MIN_TICKS, Math.floor(ticksParam ?? DEFAULT_TICKS)));
          const targetPitch =
            pitchParam !== undefined ? Math.min(89, Math.max(-89, pitchParam)) : null;
          const detail = detailParam ?? false;

          let savedOrigin: OriginState | null = null;
          if (mode === "auto" || mode === "scan") {
            const loc = { ...player.location };
            const rot = player.getRotation();
            const dim = player.dimension;
            savedOrigin = { location: loc, rotation: rot, dimension: dim };

            if (mode === "scan") {
              const first = SCAN_PATTERNS[0];
              teleportForPattern(player, savedOrigin, first.pitch, first.yaw, wasGliding);
            } else {
              teleportForPattern(player, savedOrigin, targetPitch ?? rot.x, rot.y, false);
            }
          }

          const phase: Session["phase"] =
            mode === "scan"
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
            origin: savedOrigin,
            patterns: mode === "scan" ? SCAN_PATTERNS : [],
            patternIndex: 0,
            phase,
            waitTicks: 0,
            waitNotified: false,
            settleTicks: 0,
            elapsed: 0,
            samples: [],
            completedSummaries: [],
          };
          sessions.set(player.id, session);

          if (mode === "scan") {
            const note = wasGliding
              ? "自動スキャン開始（7 パターン）"
              : "上空へ TP しました。ジャンプで滑空を開始すると自動スキャンが始まります（7 パターン）";
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] scan (${totalTicks}t/pattern${detail ? ", detail" : ""}): ${note}`,
            );
            return;
          }

          const pitchNote = targetPitch !== null ? ` pitch=${fmtParam(targetPitch)}°` : "";
          const waitNote =
            phase === "measure"
              ? "滑空中のため即記録開始"
              : "ジャンプ入力で滑空を開始してください";
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 開始 (${mode}${pitchNote}, ${totalTicks}t${detail ? ", detail" : ""}): ${waitNote}`,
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
