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
import { PlayerMedium } from "../../lib/addon-utils";
import {
  HoldController,
  RobustHoldController,
  RobustHoldEvent,
} from "../../lib/addon-utils/physics-legacy";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";
import { computeHoldReport, HoldSample } from "./hold-stats";

/**
 * 点保持の自動計測コマンド。上空に TP して、始まり方の違う保持を何通りか自動で計測し、
 * 1 回 1 行・最後にケースごとのまとめを出します（位置は cm、bias は 0.001 単位）。
 *
 *   /various_hookshot_addon:rholdscan [rounds] [ticks] [above] [compare]
 *
 * - rounds: 全ケースを何周するか（省略時 2、最大 10）
 * - ticks: 1 回の保持 tick 数（省略時 160、40〜600）
 * - above: TP 先の高さ（建築限界からの距離。省略時 100）
 * - compare: true（省略時）で、同じケースを HoldController（予測あり）でも計測して比べる
 *
 * ケース（目標はどれも TP 先の基準点 P）：
 * - rest: P で止まった状態から保持
 * - drop: P の 2 ブロック上で止まった状態から保持（落ちながら目標に入る）
 * - rise: P の 1.5 ブロック下で止まった状態から保持（上がって目標に入る）
 * - catch: P の 12 ブロック上から CATCH_FREE_TICKS 自由落下し、その位置を目標にして保持（落下中に止める）
 *
 * 各回は、開始位置に SETTLE_TICKS の間毎 tick TP し直して止めてから始めます。
 * 終わったら元の位置に TP し、落下ダメージを防ぐため短い時間「耐性 V」を付けます。
 * 計測中にもう一度実行すると、その時点で打ち切って元の位置に戻します。
 */

const COMMAND_NAME = "various_hookshot_addon:rholdscan";
const TAG = "RScan";
const DEFAULT_ROUNDS = 2;
const MAX_ROUNDS = 10;
const DEFAULT_TICKS = 160;
const MIN_TICKS = 40;
const MAX_TICKS = 600;
const DEFAULT_ABOVE = 100;
const MIN_ABOVE = -200;
const MAX_ABOVE = 1000;
/** 開始位置に止めておく tick 数 */
const SETTLE_TICKS = 20;
/** catch で保持を始める前に自由落下させる tick 数（約 8.6 ブロック、速度約 −1.0） */
const CATCH_FREE_TICKS = 15;
const RESISTANCE_TICKS = 100;

type CaseName = "rest" | "drop" | "rise" | "catch";
type Algo = "R" | "P";

interface CaseDef {
  name: CaseName;
  /** 開始位置の、基準点からの高さ */
  startOffset: number;
  /** 保持の前の自由落下 tick 数 */
  freeTicks: number;
}

const CASES: CaseDef[] = [
  { name: "rest", startOffset: 0, freeTicks: 0 },
  { name: "drop", startOffset: 2, freeTicks: 0 },
  { name: "rise", startOffset: -1.5, freeTicks: 0 },
  { name: "catch", startOffset: 12, freeTicks: CATCH_FREE_TICKS },
];

interface RunPlan {
  def: CaseDef;
  algo: Algo;
}

interface RunResult {
  caseName: CaseName;
  algo: Algo;
  settleTick: number | null;
  /** 統計区間の誤差 y（目標 − 位置）: 平均・標準偏差・p-p・最大 |誤差|、全体の最大 |誤差| (blocks) */
  mean: number;
  std: number;
  peakToPeak: number;
  maxAfterSettle: number;
  maxAll: number;
  staleTicks: number;
  /** R のときだけ */
  events: Record<RobustHoldEvent, number> | null;
  stormTicks: number;
  bias: number;
  /** P のときだけ：予測を使った tick 数 */
  predictedTicks: number;
  /** P のときだけ：揺れのガードでゲインを下げた tick 数 */
  guardedTicks: number;
}

interface Session {
  origin: { location: Vector3; rotation: Vector2; dimension: Dimension };
  base: Vector3;
  ticks: number;
  above: number;
  plans: RunPlan[];
  run: number;
  phase: "settle" | "free" | "hold";
  phaseTick: number;
  target: Vector3;
  robust: RobustHoldController | null;
  predict: HoldController | null;
  samples: HoldSample[];
  lastPosition: Vector3 | null;
  staleTicks: number;
  events: Record<RobustHoldEvent, number>;
  stormTicks: number;
  bias: number;
  predictedTicks: number;
  /** P のときだけ：揺れのガードでゲインを下げた tick 数 */
  guardedTicks: number;
  results: RunResult[];
}

const sessions = new Map<string, Session>();
let initialized = false;

function emptyEvents(): Record<RobustHoldEvent, number> {
  return { none: 0, pending: 0, confirmed: 0, rejected: 0, reset: 0 };
}

/** cm、符号付き・小数 1 桁 */
function cm1(n: number): string {
  const v = Math.round(n * 1000) / 10;
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
}

/** cm、符号なし・小数 1 桁 */
function cmAbs(n: number): string {
  return (Math.round(Math.abs(n) * 1000) / 10).toFixed(1);
}

/** 0.001 単位、符号付き・小数 1 桁 */
function milli1(n: number): string {
  const v = Math.round(n * 10000) / 10;
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
}

function readMedium(player: Player): PlayerMedium {
  let slowFalling = false;
  try {
    slowFalling = player.getEffect("slow_falling") !== undefined;
  } catch {
    // 取得できない場合は無いものとして扱う
  }
  return { inWater: player.isInWater, slowFalling };
}

function startPosition(session: Session, def: CaseDef): Vector3 {
  return { ...session.base, y: session.base.y + def.startOffset };
}

function startRun(player: Player, session: Session): void {
  const plan = session.plans[session.run];
  session.phase = "settle";
  session.phaseTick = 0;
  session.target = { ...session.base };
  session.robust = plan.algo === "R" ? new RobustHoldController() : null;
  session.predict = plan.algo === "P" ? new HoldController() : null;
  session.samples = [];
  session.lastPosition = null;
  session.staleTicks = 0;
  session.events = emptyEvents();
  session.stormTicks = 0;
  session.bias = 0;
  session.predictedTicks = 0;
  session.guardedTicks = 0;
}

function finishRun(player: Player, session: Session): void {
  const plan = session.plans[session.run];
  const { samples, target } = session;
  const r = computeHoldReport(samples, target);
  const maxAll = samples.length
    ? Math.max(...samples.map((s) => Math.abs(target.y - s.location.y)))
    : 0;
  const result: RunResult = {
    caseName: plan.def.name,
    algo: plan.algo,
    settleTick: r.settleTick,
    mean: r.error.y.mean,
    std: r.error.y.std,
    peakToPeak: r.error.y.peakToPeak,
    maxAfterSettle: r.maxAbsErrorY,
    maxAll,
    staleTicks: session.staleTicks,
    events: plan.algo === "R" ? { ...session.events } : null,
    stormTicks: session.stormTicks,
    bias: session.bias,
    predictedTicks: session.predictedTicks,
    guardedTicks: session.guardedTicks,
  };
  session.results.push(result);

  const head =
    `${CHAT_HEAD}[${TAG}] r${session.run + 1}/${session.plans.length}, ${plan.def.name} ${plan.algo}, ` +
    `st${result.staleTicks}, set ${result.settleTick === null ? "-" : `t${result.settleTick}`}, ` +
    `ey m${cm1(result.mean)}, s${cmAbs(result.std)}, pp${cmAbs(result.peakToPeak)}, ` +
    `mx${cmAbs(result.maxAfterSettle)}, all${cmAbs(result.maxAll)}`;
  const tail =
    result.events
      ? `, pd${result.events.pending}, cf${result.events.confirmed}, rj${result.events.rejected}, ` +
        `rs${result.events.reset}, sm${result.stormTicks}, b${milli1(result.bias)}`
      : `, pr${result.predictedTicks}, gd${result.guardedTicks}`;
  player.sendMessage(head + tail);
}

function sendSummary(player: Player, session: Session): void {
  const { results } = session;
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] 終了 ${results.length}/${session.plans.length}, ${session.ticks}t, above ${session.above} (cm)`,
  );
  for (const def of CASES) {
    for (const algo of ["R", "P"] as Algo[]) {
      const group = results.filter((r) => r.caseName === def.name && r.algo === algo);
      if (group.length === 0) continue;
      const avg = (f: (r: RunResult) => number) =>
        group.reduce((a, r) => a + f(r), 0) / group.length;
      const settled = group.filter((r) => r.settleTick !== null);
      const sum = (f: (r: RunResult) => number) => group.reduce((a, r) => a + f(r), 0);
      const extra =
        algo === "R"
          ? `, pd${sum((r) => r.events?.pending ?? 0)}, cf${sum((r) => r.events?.confirmed ?? 0)}, ` +
            `rj${sum((r) => r.events?.rejected ?? 0)}, rs${sum((r) => r.events?.reset ?? 0)}, ` +
            `sm${sum((r) => r.stormTicks)}, b${milli1(avg((r) => r.bias))}`
          : `, pr${sum((r) => r.predictedTicks)}, gd${sum((r) => r.guardedTicks)}`;
      player.sendMessage(
        `${CHAT_BODY} ${def.name} ${algo}: ${group.length}r, st${sum((r) => r.staleTicks)}, ` +
          `set ${settled.length}/${group.length}` +
          `${settled.length ? ` t${Math.round(settled.reduce((a, r) => a + (r.settleTick as number), 0) / settled.length)}` : ""}, ` +
          `m${cm1(avg((r) => r.mean))}, s${cmAbs(avg((r) => r.std))}, pp${cmAbs(Math.max(...group.map((r) => r.peakToPeak)))}, ` +
          `mx${cmAbs(Math.max(...group.map((r) => r.maxAfterSettle)))}, all${cmAbs(Math.max(...group.map((r) => r.maxAll)))}` +
          extra,
      );
    }
  }
}

function endSession(player: Player, session: Session): void {
  sessions.delete(player.id);
  const { location, rotation, dimension } = session.origin;
  try {
    player.teleport(location, { dimension, rotation, keepVelocity: false });
    player.addEffect("resistance", RESISTANCE_TICKS, { amplifier: 4, showParticles: false });
  } catch {
    player.sendMessage(`${CHAT_HEAD}[${TAG}] 元の位置に戻せませんでした`);
  }
  sendSummary(player, session);
}

function holdStep(player: Player, session: Session): void {
  const velocity = player.getVelocity();
  const location = { ...player.location };
  const medium = readMedium(player);
  const onGround = player.isOnGround;

  if (
    session.lastPosition &&
    location.x === session.lastPosition.x &&
    location.y === session.lastPosition.y &&
    location.z === session.lastPosition.z
  ) {
    session.staleTicks++;
  }
  session.lastPosition = location;

  let impulse: Vector3;
  if (session.robust) {
    const res = session.robust.update({
      position: location,
      velocity,
      target: session.target,
      medium,
      onGround,
    });
    impulse = res.impulse;
    session.events[res.event]++;
    if (res.storm) session.stormTicks++;
    session.bias = res.bias.y;
  } else {
    const res = (session.predict as HoldController).update({
      position: location,
      velocity,
      target: session.target,
      medium,
      onGround,
    });
    impulse = res.impulse;
    if (res.predicted) session.predictedTicks++;
    if (res.guarded) session.guardedTicks++;
  }
  try {
    player.applyImpulse(impulse);
  } catch {
    // 加えられなかった tick もそのまま記録する
  }
  session.samples.push({
    tick: session.phaseTick,
    location,
    velocity,
    impulse,
    isOnGround: onGround,
    isInWater: medium.inWater,
  });
}

function stepSession(player: Player, session: Session): void {
  const plan = session.plans[session.run];
  const { dimension } = session.origin;

  if (session.phase === "settle") {
    // 開始位置に止めておく
    player.teleport(startPosition(session, plan.def), { dimension, keepVelocity: false });
    session.phaseTick++;
    if (session.phaseTick >= SETTLE_TICKS) {
      session.phase = plan.def.freeTicks > 0 ? "free" : "hold";
      session.phaseTick = 0;
    }
    return;
  }

  if (session.phase === "free") {
    session.phaseTick++;
    if (session.phaseTick >= plan.def.freeTicks) {
      // 今の位置を目標にして、落下中に止める
      session.target = { ...player.location };
      session.phase = "hold";
      session.phaseTick = 0;
    }
    return;
  }

  holdStep(player, session);
  session.phaseTick++;
  if (session.phaseTick < session.ticks) return;

  finishRun(player, session);
  session.run++;
  if (session.run >= session.plans.length) endSession(player, session);
  else startRun(player, session);
}

/**
 * 点保持の自動計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initHoldScanCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "上空に TP して、点保持を始まり方の違うケースで自動計測し、1 回 1 行とまとめを表示します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "rounds", type: CustomCommandParamType.Integer },
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "above", type: CustomCommandParamType.Integer },
          { name: "compare", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, rounds?: number, ticks?: number, above?: number, compare?: boolean) => {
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

          const roundCount = Math.min(MAX_ROUNDS, Math.max(1, rounds ?? DEFAULT_ROUNDS));
          const algos: Algo[] = (compare ?? true) ? ["R", "P"] : ["R"];
          const plans: RunPlan[] = [];
          for (let i = 0; i < roundCount; i++) {
            for (const def of CASES) {
              for (const algo of algos) plans.push({ def, algo });
            }
          }
          const aboveValue = Math.min(MAX_ABOVE, Math.max(MIN_ABOVE, above ?? DEFAULT_ABOVE));
          const dimension = player.dimension;
          const at = player.location;
          const session: Session = {
            origin: { location: { ...at }, rotation: player.getRotation(), dimension },
            base: { x: at.x, y: dimension.heightRange.max + aboveValue, z: at.z },
            ticks: Math.min(MAX_TICKS, Math.max(MIN_TICKS, ticks ?? DEFAULT_TICKS)),
            above: aboveValue,
            plans,
            run: 0,
            phase: "settle",
            phaseTick: 0,
            target: { x: 0, y: 0, z: 0 },
            robust: null,
            predict: null,
            samples: [],
            lastPosition: null,
            staleTicks: 0,
            events: emptyEvents(),
            stormTicks: 0,
            bias: 0,
            predictedTicks: 0,
            guardedTicks: 0,
            results: [],
          };
          sessions.set(player.id, session);
          const seconds = Math.round(
            plans.reduce((a, p) => a + SETTLE_TICKS + p.def.freeTicks + session.ticks, 0) / 20,
          );
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 計測開始: ${roundCount} rounds × ${CASES.map((c) => c.name).join("/")}` +
              ` × ${algos.join("/")} = ${plans.length} runs, ${session.ticks}t, above ${aboveValue}（約 ${seconds} 秒）`,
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
