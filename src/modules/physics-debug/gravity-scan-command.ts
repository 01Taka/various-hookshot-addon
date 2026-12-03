import {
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
import { MEASURED_PLAYER_VERTICAL } from "../../lib/addon-utils";
import { CHAT_BODY, CHAT_HEAD, fmtParam } from "./chat-format";
import {
  checkFallSteps,
  estimateFallBias,
  FallCluster,
  countFallJumpSizes,
  FallSample,
  findFallClusters,
  summarizeFallClusters,
  windowFallBias,
} from "./fall-events";

/**
 * 自由落下の自動計測コマンド。上空に TP して落下を何回か記録し、めぼしいデータが出た回だけチャットに出します。
 * 画面 1 回分で多く読めるよう、1 回の結果は 1〜2 行にまとめます（値は 0.001 単位）。
 *
 *   /various_hookshot_addon:gravityscan [runs] [ticks] [nudge] [above]
 *
 * - runs: 計測回数（省略時 6、最大 20）
 * - ticks: 1 回の計測 tick 数（省略時 60、最大 60）
 * - nudge: 毎 tick 加える上向きのインパルス（省略時 0.001、±0.08 まで）。
 *   0 以外なら、nudge あり・なしを交互に計測する（1 回目があり）。0 なら全部なし
 * - above: TP 先の高さ（建築限界からの距離。省略時 320）。高さで結果が変わるかを見るときに変える。
 *   建築限界より下にすると地形にぶつかることがある
 *
 * 1 回ごとに、実行した位置の真上へ TP し、SETTLE_TICKS 待ってから記録します。
 * 記録した落下を、新しい読み取りごとにモデル v' = 0.98(v − 0.08) + 0.98·nudge の予想と比べ（fall-events.ts）、
 * - bias: 乱れのない tick の予想とのずれの平均（BIAS_WINDOW tick ごと）
 * - 乱れ: 古い読み取りを挟んだ tick や、bias を足したモデルから外れた tick。近いものはまとめ、
 *   乱れの前後の乱れのない読み取りを比べて、ずれが残ったか（重力の抜け）・戻ったか（読み取りのずれ）を調べる
 * 乱れがあった回と、bias が BIAS_REPORT 以上の回だけ表示します。
 * 終わったら元の位置に TP し、落下ダメージを防ぐため短い時間「耐性 V」を付けます。
 * 計測中にもう一度実行すると、その時点で打ち切って元の位置に戻します。
 */

const COMMAND_NAME = "various_hookshot_addon:gravityscan";
const TAG = "GScan";
const DEFAULT_RUNS = 6;
const MAX_RUNS = 20;
const DEFAULT_TICKS = 60;
const MAX_TICKS = 60;
const DEFAULT_NUDGE = 0.001;
/** 重力の打ち消し（約 0.08）まで。インパルスが何回分効いたかを、重力 1 回分と区別できる大きさで測るため */
const MAX_NUDGE = 0.08;
/** 残ったずれを「インパルス n 回分」「重力 1 回分」に振り分けるときの幅 */
const JUMP_SIZE_TOLERANCE = 0.01;
/**
 * TP 先の高さ（建築限界からの距離）の既定値。待ち 20 tick と計測 60 tick を終端速度（約 3.9 ブロック/tick）で
 * 落ちても、建築限界より上に留まる
 */
const DEFAULT_ABOVE = 320;
const MIN_ABOVE = -200;
const MAX_ABOVE = 1000;
/** TP 直後に記録しない tick 数（TP 直後は位置と速度の読み取りが乱れるため） */
const SETTLE_TICKS = 20;
/** bias を平均する区間 (tick) */
const BIAS_WINDOW = 10;
/** これ以上の bias（区間のどれか）があれば、乱れがなくても表示する */
const BIAS_REPORT = 0.002;
/** 1 行に並べる乱れのまとまりの最大数 */
const MAX_CLUSTERS_SHOWN = 6;
/** 戻ったあとに付ける耐性の長さ (tick) */
const RESISTANCE_TICKS = 100;

interface RunResult {
  nudge: number;
  staleTicks: number;
  bias: number;
  clusters: FallCluster[];
}

interface Session {
  origin: { location: Vector3; rotation: Vector2; dimension: Dimension };
  runs: number;
  ticks: number;
  nudge: number;
  above: number;
  run: number;
  phase: "settle" | "measure";
  phaseTick: number;
  samples: FallSample[];
  results: RunResult[];
}

const sessions = new Map<string, Session>();
let initialized = false;

function runNudge(session: Session, run: number): number {
  return session.nudge !== 0 && run % 2 === 0 ? session.nudge : 0;
}

/** 0.001 単位で、符号付き・小数 1 桁 */
function milli1(n: number): string {
  const v = Math.round(n * 10000) / 10;
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
}

/** 0.001 単位で、符号付き・整数 */
function milli0(n: number): string {
  const v = Math.round(n * 1000);
  return `${v >= 0 ? "+" : ""}${v}`;
}

function teleportUp(player: Player, session: Session): void {
  const { location, dimension } = session.origin;
  player.teleport(
    { x: location.x, y: dimension.heightRange.max + session.above, z: location.z },
    { dimension, keepVelocity: false },
  );
}

function startRun(player: Player, session: Session): void {
  session.phase = "settle";
  session.phaseTick = 0;
  session.samples = [];
  teleportUp(player, session);
}

function countStale(samples: FallSample[]): number {
  let n = 0;
  for (let k = 1; k < samples.length; k++) {
    if (samples[k].free && samples[k].y === samples[k - 1].y) n++;
  }
  return n;
}

function formatCluster(c: FallCluster): string {
  const span = c.start === c.end ? `t${c.start}` : `t${c.start}-${c.end}`;
  const persistent = c.persistent === null ? "?" : milli0(c.persistent);
  return `${span}${c.stale ? "s" : ""}${persistent}`;
}

function finishRun(player: Player, session: Session): void {
  const nudge = runNudge(session, session.run);
  const air = MEASURED_PLAYER_VERTICAL.air;
  const step = { drag: air.drag, offset: air.offset + air.drag * nudge };
  const { samples } = session;
  const checks = checkFallSteps(samples, step);
  const bias = estimateFallBias(checks);
  const windows = windowFallBias(checks, samples.length, BIAS_WINDOW);
  const clusters = findFallClusters(samples, step, bias);
  const staleTicks = countStale(samples);
  session.results.push({ nudge, staleTicks, bias, clusters });

  // 乱れがあった回と、bias が大きい回だけ表示する（1 回 1〜2 行）
  const biasNotable = windows.some((w) => w !== null && Math.abs(w) >= BIAS_REPORT);
  if (clusters.length === 0 && !biasNotable) return;
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] r${session.run + 1}/${session.runs}, n${fmtParam(nudge)}, st${staleTicks}, ` +
      `bias ${windows.map((w) => (w === null ? "-" : milli1(w))).join(", ")}`,
  );
  if (clusters.length > 0) {
    const shown = clusters.slice(0, MAX_CLUSTERS_SHOWN).map(formatCluster);
    const more = clusters.length - shown.length;
    player.sendMessage(`${CHAT_BODY} cl ${shown.join(", ")}${more > 0 ? `, +${more}` : ""}`);
  }
}

function sendSummary(player: Player, session: Session): void {
  const { results } = session;
  const nudges = [...new Set(results.map((r) => r.nudge))];
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] 終了 ${results.length}/${session.runs}, above ${session.above} (x1000)`,
  );
  for (const nudge of nudges) {
    const group = results.filter((r) => r.nudge === nudge);
    const s = summarizeFallClusters(group.flatMap((r) => r.clusters));
    const bias = group.reduce((a, r) => a + r.bias, 0) / group.length;
    const air = MEASURED_PLAYER_VERTICAL.air;
    // インパルス 1 回分が速度に効く大きさ（抗力 1 回）と、重力 1 回分
    const sizes = countFallJumpSizes(
      group.flatMap((r) => r.clusters),
      air.drag * nudge,
      -air.offset,
      JUMP_SIZE_TOLERANCE,
    );
    player.sendMessage(
      `${CHAT_BODY} n${fmtParam(nudge)}: ${group.length}r, st${group.reduce((a, r) => a + r.staleTicks, 0)}, ` +
        `cl ${s.clusters} (s${s.staleClusters}), up ${s.lostUp}, down ${s.lostDown}, ` +
        `back ${s.recovered}, ? ${s.unknown}, bias ${milli1(bias)}` +
        `${nudge !== 0 ? `, ~1n ${sizes.nearOne}, ~2n ${sizes.nearTwo}` : ""}, ~g ${sizes.nearGravity}`,
    );
  }
}

function endSession(player: Player, session: Session): void {
  sessions.delete(player.id);
  const { location, rotation, dimension } = session.origin;
  try {
    player.teleport(location, { dimension, rotation, keepVelocity: false });
    player.addEffect("resistance", RESISTANCE_TICKS, {
      amplifier: 4,
      showParticles: false,
    });
  } catch {
    player.sendMessage(`${CHAT_HEAD}[${TAG}] 元の位置に戻せませんでした`);
  }
  sendSummary(player, session);
}

function stepSession(player: Player, session: Session): void {
  if (session.phase === "settle") {
    session.phaseTick++;
    if (session.phaseTick >= SETTLE_TICKS) {
      session.phase = "measure";
      session.phaseTick = 0;
    }
    return;
  }

  session.samples.push({
    y: player.location.y,
    vy: player.getVelocity().y,
    free:
      !player.isOnGround &&
      !player.isFlying &&
      !player.isGliding &&
      !player.isInWater,
  });
  const nudge = runNudge(session, session.run);
  if (nudge !== 0) {
    try {
      player.applyImpulse({ x: 0, y: nudge, z: 0 });
    } catch {
      // 加えられなかった tick もそのまま記録する
    }
  }

  session.phaseTick++;
  if (session.phaseTick < session.ticks) return;

  finishRun(player, session);
  session.run++;
  if (session.run >= session.runs) endSession(player, session);
  else startRun(player, session);
}

/**
 * 自由落下の自動計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initGravityScanCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "上空に TP して自由落下を自動で何回か計測し、予想から外れた tick だけ表示します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "runs", type: CustomCommandParamType.Integer },
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "nudge", type: CustomCommandParamType.Float },
          { name: "above", type: CustomCommandParamType.Integer },
        ],
      },
      (origin, runs?: number, ticks?: number, nudge?: number, above?: number) => {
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
            player.sendMessage(`${CHAT_HEAD}[${TAG}] 計測を打ち切りました`);
            endSession(player, running);
            return;
          }
          if (player.isFlying) {
            player.sendMessage(`${CHAT_HEAD}[${TAG}] 飛行を解除してから実行してください`);
            return;
          }

          const session: Session = {
            origin: {
              location: { ...player.location },
              rotation: player.getRotation(),
              dimension: player.dimension,
            },
            runs: Math.min(MAX_RUNS, Math.max(1, runs ?? DEFAULT_RUNS)),
            ticks: Math.min(MAX_TICKS, Math.max(10, ticks ?? DEFAULT_TICKS)),
            nudge: Math.min(MAX_NUDGE, Math.max(-MAX_NUDGE, nudge ?? DEFAULT_NUDGE)),
            above: Math.min(MAX_ABOVE, Math.max(MIN_ABOVE, above ?? DEFAULT_ABOVE)),
            run: 0,
            phase: "settle",
            phaseTick: 0,
            samples: [],
            results: [],
          };
          sessions.set(player.id, session);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 計測開始: ${session.runs} runs, ${session.ticks}t, ` +
              `nudge ${fmtParam(session.nudge)}${session.nudge !== 0 ? " / 0 交互" : ""}, ` +
              `above ${session.above}（めぼしい回だけ表示）`,
          );
          startRun(player, session);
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
    // 退出したプレイヤーのセッションを破棄
    for (const id of sessions.keys()) {
      if (!world.getEntity(id)) sessions.delete(id);
    }
  }, 1);
}
