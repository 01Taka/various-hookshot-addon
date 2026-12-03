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
import { CHAT_BODY, CHAT_HEAD, fmt, fmtParam } from "./chat-format";
import {
  FallEvent,
  FallSample,
  findFallEvents,
  summarizeFallEvents,
} from "./fall-events";

/**
 * 自由落下の自動計測コマンド。上空に TP して落下を何回か記録し、めぼしいデータが出たときだけチャットに出します。
 *
 *   /various_hookshot_addon:gravityscan [runs] [ticks] [nudge]
 *
 * - runs: 計測回数（省略時 6、最大 20）
 * - ticks: 1 回の計測 tick 数（省略時 60、最大 60。上空から建築限界より上で落ち切れる長さ）
 * - nudge: 毎 tick 加える上向きのインパルス（省略時 0.001、±0.01 まで）。
 *   0 以外なら、nudge あり・なしを交互に計測する（1 回目があり）。0 なら全部なし
 *
 * 1 回ごとに、実行した位置の真上（建築限界 + TELEPORT_ABOVE_LIMIT）へ TP し、SETTLE_TICKS 待ってから記録します。
 * 記録した落下を、新しい読み取りごとにモデル v' = 0.98(v − 0.08) + 0.98·nudge の予想と比べ、
 * 古い読み取りを挟んだ tick や、予想から外れた tick（fall-events.ts）が出た回だけ、その tick を表示します。
 * 終わったら元の位置に TP し、落下ダメージを防ぐため短い時間「耐性 V」を付けます。
 * 計測中にもう一度実行すると、その時点で打ち切って元の位置に戻します。
 */

const COMMAND_NAME = "various_hookshot_addon:gravityscan";
const TAG = "GScan";
const DEFAULT_RUNS = 6;
const MAX_RUNS = 20;
const DEFAULT_TICKS = 60;
/** 終端速度（約 3.9 ブロック/tick）で 60 tick 落ちても、建築限界より上に留まる */
const MAX_TICKS = 60;
const DEFAULT_NUDGE = 0.001;
const MAX_NUDGE = 0.01;
/** TP 先の高さ（建築限界からの距離） */
const TELEPORT_ABOVE_LIMIT = 240;
/** TP 直後に記録しない tick 数（TP 直後は位置の更新が乱れるため） */
const SETTLE_TICKS = 5;
/** 1 回の結果で表示する tick の最大数 */
const MAX_EVENT_LINES = 8;
/** 戻ったあとに付ける耐性の長さ (tick) */
const RESISTANCE_TICKS = 100;

interface RunResult {
  nudge: number;
  staleTicks: number;
  events: FallEvent[];
}

interface Session {
  origin: { location: Vector3; rotation: Vector2; dimension: Dimension };
  runs: number;
  ticks: number;
  nudge: number;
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

function signed(n: number): string {
  return `${n >= 0 ? "+" : ""}${fmt(n)}`;
}

function teleportUp(player: Player, session: Session): void {
  const { location, dimension } = session.origin;
  player.teleport(
    { x: location.x, y: dimension.heightRange.max + TELEPORT_ABOVE_LIMIT, z: location.z },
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

function finishRun(player: Player, session: Session): void {
  const nudge = runNudge(session, session.run);
  const air = MEASURED_PLAYER_VERTICAL.air;
  const events = findFallEvents(session.samples, {
    drag: air.drag,
    offset: air.offset + air.drag * nudge,
  });
  const result: RunResult = {
    nudge,
    staleTicks: countStale(session.samples),
    events,
  };
  session.results.push(result);

  // めぼしいデータ（予想から外れた tick）が出た回だけ表示する
  if (events.length > 0) {
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}] run ${session.run + 1}/${session.runs}, nudge ${fmtParam(nudge)}, ` +
        `stale ${result.staleTicks}t, events ${events.length}`,
    );
    for (const e of events.slice(0, MAX_EVENT_LINES)) {
      player.sendMessage(
        `${CHAT_BODY} t${e.tick}, n${e.steps}, jump ${signed(e.jump)}, dyErr ${signed(e.dyError)}, exp ${fmt(e.expectedVy, 3)}`,
      );
    }
    if (events.length > MAX_EVENT_LINES) {
      player.sendMessage(`${CHAT_BODY} … 他 ${events.length - MAX_EVENT_LINES} 件`);
    }
  }
}

function sendSummary(player: Player, session: Session): void {
  const { results } = session;
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] 終了: ${results.length}/${session.runs} runs, ` +
      `events ありの回 ${results.filter((r) => r.events.length > 0).length}`,
  );
  const nudges = [...new Set(results.map((r) => r.nudge))];
  for (const nudge of nudges) {
    const group = results.filter((r) => r.nudge === nudge);
    const s = summarizeFallEvents(group.flatMap((r) => r.events));
    player.sendMessage(
      `${CHAT_BODY} nudge ${fmtParam(nudge)}: ${group.length} runs, ` +
        `stale ${group.reduce((a, r) => a + r.staleTicks, 0)}t, ` +
        `stale後 ${s.staleEvents}, うち飛び ${s.staleBigJumps}, ` +
        `jump mean ${s.staleJumpMean === null ? "-" : signed(s.staleJumpMean)}, ` +
        `stale無し飛び ${s.freshBigJumps}`,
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
        ],
      },
      (origin, runs?: number, ticks?: number, nudge?: number) => {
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
            run: 0,
            phase: "settle",
            phaseTick: 0,
            samples: [],
            results: [],
          };
          sessions.set(player.id, session);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 計測開始: ${session.runs} runs, ${session.ticks}t, ` +
              `nudge ${fmtParam(session.nudge)}${session.nudge !== 0 ? " / 0 交互" : ""}` +
              `（めぼしいデータが出た回だけ表示）`,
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
