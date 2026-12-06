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
import { analyzeGlideSamples, GlideBucketStats, GlideSample } from "./elytra-analysis";

/**
 * エリトラ滑空中（player.isGliding === true）の空気抵抗・速度保持率を計測するコマンド。
 *
 *   /various_hookshot_addon:elytra [mode] [pitch] [ticks] [detail]
 *
 * - mode:
 *   - free（既定）: その場で滑空開始を待ち、滑空中の速度変化を毎 tick 記録する
 *   - auto: 上空に TP して滑空開始（ジャンプ入力）を待ち、計測後に元の位置へ戻す
 * - pitch: auto モードで TP するときの初期ピッチ角（度、-89〜+89。省略時は現在の向き。上向きが負、下向きが正）
 * - ticks: 滑空中の計測 tick 数（省略時 80、10〜400）
 * - detail: true で tick ごとの pitch・速さ・水平速さ・vy・保持率（x1000）をチャットに出す
 *
 * 計測中にもう一度実行すると、その時点で打ち切って結果を表示します（auto は元の位置に戻します）。
 */

const COMMAND_NAME = "various_hookshot_addon:elytra";
const TAG = "Elytra";
const MODE_ENUM = "various_hookshot_addon:elytra_mode";
const MODE_VALUES = ["free", "auto"] as const;
type Mode = (typeof MODE_VALUES)[number];

const DEFAULT_TICKS = 80;
const MIN_TICKS = 10;
const MAX_TICKS = 400;
const WAIT_GLIDE_TIMEOUT = 200;
const AUTO_SETTLE_TICKS = 3;
const AUTO_ABOVE_MAX = 200;
const RESISTANCE_TICKS = 100;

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
  phase: "wait_glide" | "settle" | "measure";
  waitTicks: number;
  settleTicks: number;
  elapsed: number;
  samples: GlideSample[];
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

function formatBucketLine(b: GlideBucketStats): string {
  const vh = b.vhRatio ? `${fmt(b.vhRatio.mean, 4)}(${fmt(b.vhRatio.min, 3)}..${fmt(b.vhRatio.max, 3)})` : "-";
  return (
    `${CHAT_BODY}${b.label} n=${b.count} pitch=${b.avgPitch.toFixed(1)}° spd=${fmt(b.avgSpeed, 3)} | ` +
    `|v'|/|v|=${fmt(b.speedRatio.mean, 4)}(${fmt(b.speedRatio.min, 3)}..${fmt(b.speedRatio.max, 3)}) ` +
    `vh'/vh=${vh} dragNoG=${fmt(b.dragNoG.mean, 4)} dvy=${fmt(b.avgVyDelta, 4)} a⊥=${fmt(b.avgAPerp, 4)}`
  );
}

function sendDetail(player: Player, samples: GlideSample[]): void {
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

  sendSeriesDetail(player, TAG, "pitch(°), spd, vh, vy, r_spd, r_vh", [
    { label: "pitch", values: pitchVals },
    { label: "spd  ", values: spdVals },
    { label: "vh   ", values: vhVals },
    { label: "vy   ", values: vyVals },
    { label: "r_spd", values: rSpdVals },
    { label: "r_vh ", values: rVhVals },
  ]);
}

function finishSession(player: Player, session: Session, reason?: string): void {
  sessions.delete(player.id);
  if (session.origin) restoreOrigin(player, session.origin);

  const report = analyzeGlideSamples(session.samples);
  const head = reason ? `${CHAT_HEAD}[${TAG}] ${reason}` : `${CHAT_HEAD}[${TAG}] 計測完了`;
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

function stepSession(player: Player, session: Session): void {
  const gliding = player.isGliding;

  if (session.phase === "wait_glide") {
    if (gliding) {
      if (session.mode === "auto" && AUTO_SETTLE_TICKS > 0) {
        session.phase = "settle";
        session.settleTicks = 0;
      } else {
        session.phase = "measure";
      }
      player.sendMessage(`${CHAT_HEAD}[${TAG}] 滑空を検知、計測を開始します`);
      return;
    }

    session.waitTicks++;
    if (session.waitTicks >= WAIT_GLIDE_TIMEOUT) {
      finishSession(player, session, "滑空開始待ちがタイムアウトしました");
    }
    return;
  }

  if (session.phase === "settle") {
    if (!gliding || player.isOnGround) {
      finishSession(player, session, "安定待ち中に滑空が終了しました");
      return;
    }
    session.settleTicks++;
    if (session.settleTicks >= AUTO_SETTLE_TICKS) {
      session.phase = "measure";
    }
    return;
  }

  // measure phase
  if (!gliding || player.isOnGround) {
    finishSession(player, session, player.isOnGround ? "接地により計測終了" : "滑空終了により計測終了");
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
  });

  session.elapsed++;
  if (session.elapsed >= session.totalTicks) {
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
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "エリトラ滑空中（isGliding）の空気抵抗・速度保持率を計測します（再実行で打ち切り）",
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

          const mode: Mode = (MODE_VALUES as readonly string[]).includes(modeParam ?? "")
            ? (modeParam as Mode)
            : "free";

          if (!hasElytraEquipped(player)) {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}チェストスロットにエリトラ（minecraft:elytra）を装備してから実行してください`,
            );
            return;
          }

          const totalTicks = Math.min(MAX_TICKS, Math.max(MIN_TICKS, Math.floor(ticksParam ?? DEFAULT_TICKS)));
          const targetPitch =
            pitchParam !== undefined ? Math.min(89, Math.max(-89, pitchParam)) : null;
          const detail = detailParam ?? false;

          let savedOrigin: OriginState | null = null;
          if (mode === "auto") {
            const loc = { ...player.location };
            const rot = player.getRotation();
            const dim = player.dimension;
            savedOrigin = { location: loc, rotation: rot, dimension: dim };

            const tpPitch = targetPitch ?? rot.x;
            player.teleport(
              { x: loc.x, y: dim.heightRange.max + AUTO_ABOVE_MAX, z: loc.z },
              {
                dimension: dim,
                rotation: { x: tpPitch, y: rot.y },
                keepVelocity: false,
              },
            );
          }

          const session: Session = {
            mode,
            targetPitch,
            totalTicks,
            detail,
            origin: savedOrigin,
            phase: mode === "auto" ? "wait_glide" : player.isGliding ? "measure" : "wait_glide",
            waitTicks: 0,
            settleTicks: 0,
            elapsed: 0,
            samples: [],
          };
          sessions.set(player.id, session);

          const pitchNote = targetPitch !== null ? ` pitch=${fmtParam(targetPitch)}°` : "";
          const waitNote =
            session.phase === "measure"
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
