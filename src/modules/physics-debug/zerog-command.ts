import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Dimension,
  Player,
  system,
  Vector3,
} from "@minecraft/server";
import {
  calculateAxisModelImpulse,
  getPlayerAxisModels,
  PlayerMedium,
  readPlayerMedium,
} from "../../lib/addon-utils";
import { CHAT_BODY, CHAT_HEAD, DetailSample, sendVyDyDetail } from "./chat-format";
import { analyzeZeroG, AXES, ZeroGRecord } from "./zerog-analysis";

/**
 * 無重力部分（lib の player-axis-model.ts。点保持・反重力のホバーと共通）が合っているかを、
 * 停止・各方向の等速直線移動・速い等速直線移動のパターンで自動計測するコマンド。
 *
 *   /various_hookshot_addon:zerog [pattern] [speed] [ticks] [detail]
 *
 * - pattern: auto（既定。stop・slow の 6 方向・fast の 6 方向の 13 パターン）、stop、slow（6 方向）、
 *   fast（6 方向）、x+・x-・y+・y-・z+・z-（1 方向を speed で）
 * - speed: 1 方向のときの速さ（省略時 0.1、0.01〜1）
 * - ticks: 1 パターンの tick 数（省略時 40、20〜200）
 * - detail: true で、パターンごとに tick ごとの vy・dy も出す
 * もう一度実行すると止める。
 *
 * 各パターンは、実行した位置の LIFT ブロック上に移して止めてから始める。最初の tick に速度を v0 にし、
 * その後は「v0 のまま進む」と予測したインパルス（無重力部分 + 抗力で減る分）を毎 tick 同じだけ加える
 * （読んだ速度で補正しない）。モデルが合っていれば速度は v0 のまま。ずれ ε は zerog-analysis.ts で求める。
 * stop は無重力部分だけを加えるのと同じ。
 *
 * 空が開けた場所で、反重力・マグネットなど他の力を使っていないときに実行すること
 * （このコマンドはそれらに依存しない）。速い（0.4）パターンは 1 回で約 16 ブロック進む。
 */

const COMMAND_NAME = "various_hookshot_addon:zerog";
const TAG = "ZeroG";
const PATTERN_ENUM = "various_hookshot_addon:zerog_pattern";
const PATTERN_VALUES = ["auto", "stop", "slow", "fast", "x+", "x-", "y+", "y-", "z+", "z-"] as const;
type PatternName = (typeof PATTERN_VALUES)[number];

const SLOW = 0.1;
const FAST = 0.4;
const DEFAULT_SPEED = 0.1;
const DEFAULT_TICKS = 40;
const MIN_TICKS = 20;
const MAX_TICKS = 200;
/** 実行した位置から何ブロック上で計測するか */
const LIFT = 20;
/** 移して止めてから始めるまでの tick 数 */
const SETTLE_TICKS = 3;
/** 最初・最後の区間の長さ */
const SPAN = 8;

interface Pattern {
  label: string;
  v0: Vector3;
}

interface ZeroGSession {
  patterns: Pattern[];
  index: number;
  ticks: number;
  detail: boolean;
  origin: Vector3;
  dimension: Dimension;
  /** 移してから待つ残りの tick 数（0 で計測中） */
  wait: number;
  medium: PlayerMedium | null;
  records: ZeroGRecord[];
  intervalId: number;
}

const sessions = new Map<string, ZeroGSession>();
let initialized = false;

const DIRECTIONS: { name: string; dir: Vector3 }[] = [
  { name: "x+", dir: { x: 1, y: 0, z: 0 } },
  { name: "x-", dir: { x: -1, y: 0, z: 0 } },
  { name: "y+", dir: { x: 0, y: 1, z: 0 } },
  { name: "y-", dir: { x: 0, y: -1, z: 0 } },
  { name: "z+", dir: { x: 0, y: 0, z: 1 } },
  { name: "z-", dir: { x: 0, y: 0, z: -1 } },
];

function scale(v: Vector3, k: number): Vector3 {
  return { x: v.x * k, y: v.y * k, z: v.z * k };
}

function directional(speed: number): Pattern[] {
  return DIRECTIONS.map((d) => ({ label: `${d.name} ${speed.toFixed(2)}`, v0: scale(d.dir, speed) }));
}

function buildPatterns(name: PatternName, speed: number): Pattern[] {
  const stop: Pattern = { label: "stop", v0: { x: 0, y: 0, z: 0 } };
  switch (name) {
    case "auto":
      return [stop, ...directional(SLOW), ...directional(FAST)];
    case "stop":
      return [stop];
    case "slow":
      return directional(SLOW);
    case "fast":
      return directional(FAST);
    default: {
      const d = DIRECTIONS.find((x) => x.name === name);
      return d ? [{ label: `${d.name} ${speed.toFixed(2)}`, v0: scale(d.dir, speed) }] : [stop];
    }
  }
}

function copy(v: Vector3): Vector3 {
  return { x: v.x, y: v.y, z: v.z };
}

/** ×1000、符号付き、小数 2 桁 */
function milli(n: number): string {
  const v = Math.round(n * 100000) / 100;
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;
}

function mediumLabel(m: PlayerMedium): string {
  const parts = [m.surrounding ?? (m.inWater ? "water" : "air")];
  if (m.surrounding && m.inWater) parts.push("water");
  if (m.slowFalling) parts.push("slow");
  if (m.levitation) parts.push(`lev${m.levitation}`);
  return parts.join("+");
}

function reportPattern(player: Player, session: ZeroGSession, note: string): void {
  const pattern = session.patterns[session.index];
  const medium = session.medium ?? { inWater: false, slowFalling: false };
  const models = getPlayerAxisModels(medium, pattern.v0.y, false);
  const drag = { x: models.x.drag, y: models.y.drag, z: models.z.drag };
  const result = analyzeZeroG(session.records, pattern.v0, drag, SPAN);
  const head = `${CHAT_HEAD}[${TAG}] ${pattern.label}, ${mediumLabel(medium)}${CHAT_BODY}`;
  const count = Math.max(0, session.records.length - 1);
  if (!result) {
    player.sendMessage(`${head}, ${count}t で短すぎる${note}`);
    return;
  }
  const stale = session.records.slice(1).filter((r) => r.stale).length;
  const eps = (key: "epsV" | "epsP") => AXES.map((a) => milli(result[a][key])).join("/");
  player.sendMessage(`${head}, ${count}t, εv ${eps("epsV")}, εp ${eps("epsP")}, st${stale}${note}`);
  if (session.detail) {
    const samples: DetailSample[] = session.records.map((rec, i) => ({
      tick: i,
      location: rec.location,
      velocity: rec.velocity,
      isOnGround: rec.onGround,
    }));
    sendVyDyDetail(player, TAG, samples);
  }
}

function finish(player: Player, session: ZeroGSession, message: string): void {
  system.clearRun(session.intervalId);
  sessions.delete(player.id);
  if (!player.isValid) return;
  try {
    player.teleport(session.origin, { dimension: session.dimension, keepVelocity: false });
  } catch {}
  player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${message}`);
}

/** 次のパターンの準備（上へ移して止める）。なければ終える */
function prepare(player: Player, session: ZeroGSession): void {
  if (session.index >= session.patterns.length) {
    finish(player, session, `完了、${session.patterns.length} パターン`);
    return;
  }
  session.records = [];
  session.medium = null;
  session.wait = SETTLE_TICKS;
  const o = session.origin;
  try {
    player.teleport({ x: o.x, y: o.y + LIFT, z: o.z }, { dimension: session.dimension, keepVelocity: false });
    player.clearVelocity();
  } catch {}
}

function tick(player: Player): void {
  const session = sessions.get(player.id);
  if (!session) return;
  if (!player.isValid) {
    system.clearRun(session.intervalId);
    sessions.delete(player.id);
    return;
  }
  if (session.wait > 0) {
    session.wait--;
    // 待つ間は重力を打ち消して止めておく
    try {
      player.clearVelocity();
    } catch {}
    if (session.wait > 0) return;
  }

  const pattern = session.patterns[session.index];
  const location = copy(player.location);
  const velocity = copy(player.getVelocity());
  const onGround = player.isOnGround;
  const last = session.records[session.records.length - 1];
  session.records.push({
    location,
    velocity,
    onGround,
    stale:
      last !== undefined &&
      last.location.x === location.x &&
      last.location.y === location.y &&
      last.location.z === location.z,
  });
  const first = session.records.length === 1;
  const done = session.records.length > session.ticks;
  if (!first && (onGround || done)) {
    // 最後の記録はインパルスを加えずに終える（次のパターンへ）
    reportPattern(player, session, onGround && !done ? "（接地で中断）" : "");
    session.index++;
    prepare(player, session);
    return;
  }

  const medium = readPlayerMedium(player);
  if (first) session.medium = medium;
  const v0 = pattern.v0;
  // 最初の tick は読んだ速度から v0 にする。その後は v0 のまま進むと予測したインパルスを毎 tick 同じだけ
  const impulse = first
    ? calculateAxisModelImpulse(getPlayerAxisModels(medium, velocity.y, onGround), velocity, v0)
    : calculateAxisModelImpulse(getPlayerAxisModels(medium, v0.y, false), v0, v0);
  try {
    player.applyImpulse(impulse);
  } catch {}
}

function start(player: Player, patterns: Pattern[], ticks: number, detail: boolean): void {
  const session: ZeroGSession = {
    patterns,
    index: 0,
    ticks,
    detail,
    origin: copy(player.location),
    dimension: player.dimension,
    wait: 0,
    medium: null,
    records: [],
    intervalId: 0,
  };
  sessions.set(player.id, session);
  prepare(player, session);
  session.intervalId = system.runInterval(() => tick(player), 1);
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}]${CHAT_BODY} 開始、${patterns.length} パターン × ${ticks} tick（${LIFT} ブロック上で計測。もう一度実行で停止）`,
  );
}

/**
 * 無重力部分の自動計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initZeroGCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(PATTERN_ENUM, [...PATTERN_VALUES]);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "重力の打ち消し（無重力部分）が合っているかを、停止・等速直線移動のパターンで自動計測します（再実行で止める）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: PATTERN_ENUM, type: CustomCommandParamType.Enum },
          { name: "speed", type: CustomCommandParamType.Float },
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "detail", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, pattern?: string, speed?: number, ticks?: number, detail?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          if (!player.isValid) return;
          const running = sessions.get(player.id);
          if (running) {
            finish(player, running, "停止");
            return;
          }
          const name = (PATTERN_VALUES as readonly string[]).includes(pattern ?? "")
            ? (pattern as PatternName)
            : "auto";
          const s = Math.min(1, Math.max(0.01, Number((speed ?? DEFAULT_SPEED).toFixed(4))));
          const n = Math.min(MAX_TICKS, Math.max(MIN_TICKS, Math.floor(ticks ?? DEFAULT_TICKS)));
          start(player, buildPatterns(name, s), n, detail ?? false);
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
