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
import { getPlayerStep, PlayerMedium } from "../../lib/addon-utils";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * 仮の値（player-physics.ts）を確かめる自動計測コマンド。
 * 空中・空中＋低速落下・水中・水中＋低速落下の 4 つの状態で、
 * - 水平の抗力（インパルスなしの tick の v' / v）
 * - 水平のインパルスの効き（インパルスを加えた tick の (v' − 抗力·v) / I）
 * - 縦のインパルスの効き（インパルスを加えた tick の (v' − 計測済みの縦のモデル) / I）
 * - 縦の計測済みのモデル（0.98·(v − 0.08) など）からのずれ（インパルスなしの tick）
 * を測り、状態ごとに 1 行チャットに出します。
 *
 *   /various_hookshot_addon:physscan [runs] [airY] [waterY]
 *
 * - runs: 状態ごとの計測回数（省略時 3、最大 40。1 回 4 秒 × 4 状態なので、40 で約 10 分 40 秒）
 * - airY: 空中の計測で TP する高さ（省略時 300）。下まで空気のある高さにする
 * - waterY: 水中の計測で TP する高さ（省略時 60）。上下とも十分に水のある高さにする
 *   （y16〜105 が水、y106 以上が空気の水のフラットワールドを想定）
 *
 * 1 回ごとに、実行した位置の x・z のまま TP し、SETTLE_TICKS 待ってから MEASURE_TICKS 記録します。
 * 記録中は H_KICK_TICKS の tick に水平（x）のインパルス ±H_KICK、V_KICK_TICKS の tick に縦のインパルス V_KICK
 * （下向き。低速落下が効く落下中のままにするため）を加えます。
 * 位置が前の tick とまったく同じ読み取り（古い読み取り）を挟む組は使いません。
 * 計測中は移動キーなどを押さないでください。もう一度実行すると打ち切ります。
 * 終わったら元の位置に戻し、低速落下を消して、落下ダメージを防ぐため短い時間「耐性 V」を付けます。
 */

const COMMAND_NAME = "various_hookshot_addon:physscan";
const TAG = "PScan";
const DEFAULT_RUNS = 3;
const MAX_RUNS = 40;
const DEFAULT_AIR_Y = 300;
const DEFAULT_WATER_Y = 60;
/** TP 直後に記録しない tick 数（TP 直後は読み取りが乱れ、TP 前の速度も消えるまで待つ） */
const SETTLE_TICKS = 20;
const MEASURE_TICKS = 60;
/** 水平のインパルスの大きさ (blocks/tick) と、加える tick */
const H_KICK = 0.4;
const H_KICK_TICKS = [2, 22, 42];
/** 縦のインパルス (blocks/tick、下向き) と、加える tick */
const V_KICK = -0.2;
const V_KICK_TICKS = [12, 32, 52];
/** 水平の抗力を測るのに使う、tick の開始時の速さの下限 (blocks/tick) */
const MIN_DRAG_SPEED = 0.02;
const EFFECT_TICKS = 20000;
const RESISTANCE_TICKS = 100;

interface Condition {
  label: string;
  inWater: boolean;
  slowFalling: boolean;
}

const CONDITIONS: Condition[] = [
  { label: "air", inWater: false, slowFalling: false },
  { label: "air+slow", inWater: false, slowFalling: true },
  { label: "water", inWater: true, slowFalling: false },
  { label: "water+slow", inWater: true, slowFalling: true },
];

interface Sample {
  location: Vector3;
  velocity: Vector3;
  inWater: boolean;
  onGround: boolean;
  slowFalling: boolean;
  /** この tick に加えたインパルス */
  impulse: Vector3;
}

interface ConditionResult {
  runs: number;
  /** 状態が想定と違った tick の数（水中のはずが水の外など） */
  wrongTicks: number;
  staleTicks: number;
  hDrag: number[];
  /** 水平のキックの tick の (v_before, v_after, I) */
  hKicks: Array<{ before: number; after: number; impulse: number }>;
  vEff: number[];
  /** インパルスなしの tick の、縦の計測済みモデルとのずれ */
  vResidual: number[];
}

interface Session {
  origin: { location: Vector3; rotation: Vector2; dimension: Dimension };
  runs: number;
  airY: number;
  waterY: number;
  condition: number;
  run: number;
  phase: "settle" | "measure";
  phaseTick: number;
  samples: Sample[];
  results: ConditionResult[];
}

const sessions = new Map<string, Session>();
let initialized = false;

function emptyResult(): ConditionResult {
  return {
    runs: 0,
    wrongTicks: 0,
    staleTicks: 0,
    hDrag: [],
    hKicks: [],
    vEff: [],
    vResidual: [],
  };
}

function sameLocation(a: Vector3, b: Vector3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

function setSlowFalling(player: Player, on: boolean): void {
  try {
    if (on) {
      player.addEffect("slow_falling", EFFECT_TICKS, { amplifier: 0, showParticles: false });
    } else {
      player.removeEffect("slow_falling");
    }
  } catch {
    // 効果を付けられなかった場合は、記録した状態（slowFalling）で見分ける
  }
}

function startRun(player: Player, session: Session): void {
  const condition = CONDITIONS[session.condition];
  session.phase = "settle";
  session.phaseTick = 0;
  session.samples = [];
  setSlowFalling(player, condition.slowFalling);
  if (condition.inWater) {
    try {
      player.addEffect("water_breathing", EFFECT_TICKS, { amplifier: 0, showParticles: false });
    } catch {}
  }
  const { location, dimension } = session.origin;
  player.teleport(
    { x: location.x, y: condition.inWater ? session.waterY : session.airY, z: location.z },
    { dimension, keepVelocity: false },
  );
}

function readSample(player: Player): Omit<Sample, "impulse"> {
  let slowFalling = false;
  try {
    slowFalling = player.getEffect("slow_falling") !== undefined;
  } catch {}
  const v = player.getVelocity();
  const p = player.location;
  return {
    location: { x: p.x, y: p.y, z: p.z },
    velocity: { x: v.x, y: v.y, z: v.z },
    inWater: player.isInWater,
    onGround: player.isOnGround,
    slowFalling,
  };
}

/** 1 回分の記録を、状態ごとの結果に足す */
function analyzeRun(session: Session): void {
  const condition = CONDITIONS[session.condition];
  const result = session.results[session.condition];
  const s = session.samples;
  result.runs++;
  const medium: PlayerMedium = { inWater: condition.inWater, slowFalling: condition.slowFalling };
  const fresh = (k: number) => k > 0 && !sameLocation(s[k].location, s[k - 1].location);
  const ok = (k: number) =>
    s[k].inWater === condition.inWater &&
    s[k].slowFalling === condition.slowFalling &&
    !s[k].onGround;

  for (let k = 0; k < s.length; k++) {
    if (!ok(k)) result.wrongTicks++;
    if (k > 0 && !fresh(k)) result.staleTicks++;
  }

  for (let k = 1; k + 1 < s.length; k++) {
    // 前後どちらの読み取りも新しく、どちらも想定どおりの状態の組だけ使う
    if (!fresh(k) || !fresh(k + 1) || !ok(k) || !ok(k + 1)) continue;
    const a = s[k];
    const b = s[k + 1];

    // 水平（x）
    if (a.impulse.x !== 0) {
      result.hKicks.push({ before: a.velocity.x, after: b.velocity.x, impulse: a.impulse.x });
    } else if (Math.abs(a.velocity.x) >= MIN_DRAG_SPEED) {
      result.hDrag.push(b.velocity.x / a.velocity.x);
    }

    // 縦：計測済みのモデル（抗力と重力）で、インパルスの分を取り出す
    const vertical = getPlayerStep(medium, a.velocity.y, false).vertical;
    const free = vertical.drag * a.velocity.y + vertical.offset;
    if (a.impulse.y !== 0) {
      result.vEff.push((b.velocity.y - free) / a.impulse.y);
    } else {
      result.vResidual.push(b.velocity.y - free);
    }
  }
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function std(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, v) => a + v, 0) / values.length;
  return Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / (values.length - 1));
}

function stat(values: number[], assumed: number | null, digits = 4): string {
  const m = median(values);
  if (m === null) return "-";
  const assumedPart = assumed === null ? "" : `/${assumed.toFixed(digits)}`;
  return `${m.toFixed(digits)}${assumedPart} n${values.length} sd${std(values).toFixed(digits)}`;
}

function signedMilli(n: number | null): string {
  if (n === null) return "-";
  const v = Math.round(n * 10000) / 10;
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
}

function sendResult(player: Player, index: number, result: ConditionResult): void {
  const condition = CONDITIONS[index];
  const medium: PlayerMedium = { inWater: condition.inWater, slowFalling: condition.slowFalling };
  // 仮の値：水平は接地なし。縦の効きは落下中の値で比べる（キックは下向き）
  const assumed = getPlayerStep(medium, -0.1, false);
  const hDrag = median(result.hDrag);
  // 水平の効きは、この状態で測った抗力で計算する（測れなければ仮の値）
  const dragForEff = hDrag ?? assumed.horizontal.drag;
  const hEff = result.hKicks.map((k) => (k.after - dragForEff * k.before) / k.impulse);
  const vRes = median(result.vResidual);
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] ${condition.label}${CHAT_BODY}, ${result.runs}r, st${result.staleTicks}, ng${result.wrongTicks}, ` +
      `hd ${stat(result.hDrag, assumed.horizontal.drag)}, ` +
      `he ${stat(hEff, assumed.horizontal.efficiency)}, ` +
      `ve ${stat(result.vEff, assumed.vertical.efficiency)}, ` +
      `vr ${signedMilli(vRes)} n${result.vResidual.length}`,
  );
}

function endSession(player: Player, session: Session, aborted: boolean): void {
  sessions.delete(player.id);
  const { location, rotation, dimension } = session.origin;
  try {
    player.removeEffect("slow_falling");
    player.removeEffect("water_breathing");
    player.teleport(location, { dimension, rotation, keepVelocity: false });
    player.addEffect("resistance", RESISTANCE_TICKS, { amplifier: 4, showParticles: false });
  } catch {
    player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} 元の位置に戻せませんでした`);
  }
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${aborted ? "打ち切り" : "終了"}（測った値/仮の値、x1000 は vr だけ）`,
  );
  session.results.forEach((result, index) => {
    if (result.runs > 0) sendResult(player, index, result);
  });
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

  const t = session.phaseTick;
  const kickIndex = H_KICK_TICKS.indexOf(t);
  const impulse: Vector3 = {
    x: kickIndex >= 0 ? (kickIndex % 2 === 0 ? H_KICK : -H_KICK) : 0,
    y: V_KICK_TICKS.includes(t) ? V_KICK : 0,
    z: 0,
  };
  session.samples.push({ ...readSample(player), impulse });
  if (impulse.x !== 0 || impulse.y !== 0) {
    try {
      player.applyImpulse(impulse);
    } catch {
      // 加えられなかった tick もそのまま記録する
    }
  }

  session.phaseTick++;
  if (session.phaseTick < MEASURE_TICKS) return;

  analyzeRun(session);
  session.run++;
  if (session.run >= session.runs) {
    session.run = 0;
    session.condition++;
  }
  if (session.condition >= CONDITIONS.length) endSession(player, session, false);
  else startRun(player, session);
}

/**
 * 仮の値を確かめる自動計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initPhysicsScanCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "空中・水中と低速落下の有無で、水平の抗力とインパルスの効き（水平・縦）を自動で計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "runs", type: CustomCommandParamType.Integer },
          { name: "airY", type: CustomCommandParamType.Integer },
          { name: "waterY", type: CustomCommandParamType.Integer },
        ],
      },
      (origin, runs?: number, airY?: number, waterY?: number) => {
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
            endSession(player, running, true);
            return;
          }
          if (player.isFlying) {
            player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} 飛行を解除してから実行してください`);
            return;
          }

          const session: Session = {
            origin: {
              location: { ...player.location },
              rotation: player.getRotation(),
              dimension: player.dimension,
            },
            runs: Math.min(MAX_RUNS, Math.max(1, runs ?? DEFAULT_RUNS)),
            airY: airY ?? DEFAULT_AIR_Y,
            waterY: waterY ?? DEFAULT_WATER_Y,
            condition: 0,
            run: 0,
            phase: "settle",
            phaseTick: 0,
            samples: [],
            results: CONDITIONS.map(() => emptyResult()),
          };
          sessions.set(player.id, session);
          const seconds = Math.ceil(
            (CONDITIONS.length * session.runs * (SETTLE_TICKS + MEASURE_TICKS)) / 20,
          );
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} 計測開始, ${session.runs} runs × ${CONDITIONS.length}, ` +
              `air y${session.airY}, water y${session.waterY}, 約 ${seconds} 秒（キーに触らないでください）`,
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
    for (const id of sessions.keys()) {
      if (!world.getEntity(id)) sessions.delete(id);
    }
  }, 1);
}
