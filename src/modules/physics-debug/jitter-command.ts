import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import { MINECRAFT_DRAG, MINECRAFT_GRAVITY } from "../../lib/addon-utils";
import { calculateZeroVelocityImpulse, PhysicsOrder } from "./jitter-control";
import { computeJitterReport, JitterReport, JitterSample } from "./jitter-stats";

/**
 * 留まる処理のジッター計測コマンド。結果はすべてチャットに出します。
 *
 *   /various_hookshot_addon:jitter [ticks] [gain] [order] [detail]
 *
 * - ticks: 計測 tick 数（省略時 100、最大 1200）
 * - gain: 速度の誤差を 1 tick で打ち消す割合（省略時 1.0 = 今のフックと同じ）
 * - order: 重力と抗力の順番の想定。java（省略時、今のコードの前提）/ bedrock
 * - detail: true で tick ごとの vy と実際の y 移動量もチャットに出す
 *
 * 実行したプレイヤーに、目標速度 {0,0,0} のインパルスを毎 tick 加え、速度と位置の揺れを記録します。
 * 位置の補正はしないので、ゆっくりした位置のずれ（drift）は想定どおりです。
 * 計測中にもう一度実行すると、その時点で打ち切って結果を表示します。
 */

const COMMAND_NAME = "various_hookshot_addon:jitter";
const ORDER_ENUM = "various_hookshot_addon:jitter_order";
const ORDER_VALUES: PhysicsOrder[] = ["java", "bedrock"];
const DEFAULT_TICKS = 100;
const MAX_TICKS = 1200;
/** 開始直後の過渡応答（元の速度が抜けるまで）を統計から外す tick 数 */
const WARMUP_TICKS = 5;
/** detail 出力で 1 行に並べる tick 数 */
const DETAIL_PER_LINE = 10;

interface JitterOptions {
  totalTicks: number;
  gain: number;
  order: PhysicsOrder;
  detail: boolean;
}

interface Session extends JitterOptions {
  elapsed: number;
  startedOnGround: boolean;
  samples: JitterSample[];
}

const sessions = new Map<string, Session>();
let initialized = false;

function f(n: number, digits = 4): string {
  return n.toFixed(digits);
}

function vec(v: Vector3, digits = 3): string {
  return `(${f(v.x, digits)}, ${f(v.y, digits)}, ${f(v.z, digits)})`;
}

/** 0.001 単位の整数にして短く表示する */
function milli(n: number): string {
  return String(Math.round(n * 1000));
}

function sendReport(player: Player, session: Session, report: JitterReport): void {
  const { velocity: v } = report;
  const axisLine = (name: string, a: JitterReport["velocity"]["x"]) =>
    `§f v${name} mean ${f(a.mean)} std ${f(a.std)} p-p ${f(a.peakToPeak)} ` +
    `flips ${a.signFlips} period ${a.periodTicks === null ? "-" : a.periodTicks.toFixed(1)}`;

  player.sendMessage(
    `§e[Jitter] gain ${session.gain} order ${session.order} ` +
      `start ${session.startedOnGround ? "ground" : "air"} / ${report.sampleCount}t (skip ${WARMUP_TICKS})`,
  );
  player.sendMessage(axisLine("x", v.x));
  player.sendMessage(axisLine("y", v.y));
  player.sendMessage(axisLine("z", v.z));
  player.sendMessage(
    `§f |v| mean ${f(report.speedMean)} max ${f(report.speedMax)} imp ${f(report.impulseMean)}`,
  );
  player.sendMessage(`§f pos p-p ${vec(report.positionPeakToPeak)}`);
  player.sendMessage(`§f pos drift ${vec(report.positionDrift)}`);
  player.sendMessage(`§f sum v ${vec(report.velocityIntegral)}`);
  player.sendMessage(
    `§f ground ${report.groundTicks}t water ${report.waterTicks}t`,
  );
}

/**
 * tick ごとの vy と、実際の y 移動量 dy（前 tick の位置との差）を 0.001 単位でチャットに出します。
 * 接地していた tick には「g」を付けます。
 */
function sendDetail(player: Player, samples: JitterSample[]): void {
  player.sendMessage("§e[Jitter] detail (x1000) vy / dy, g=ground");
  for (let i = 0; i < samples.length; i += DETAIL_PER_LINE) {
    const chunk = samples.slice(i, i + DETAIL_PER_LINE);
    const vy = chunk
      .map((s) => milli(s.velocity.y) + (s.isOnGround ? "g" : ""))
      .join(" ");
    const dy = chunk
      .map((s, j) => {
        const prev = samples[i + j - 1];
        return prev ? milli(s.location.y - prev.location.y) : "-";
      })
      .join(" ");
    player.sendMessage(`§ft${chunk[0].tick} vy ${vy}`);
    player.sendMessage(`§ft${chunk[0].tick} dy ${dy}`);
  }
}

function finish(player: Player, session: Session): void {
  sessions.delete(player.id);
  const measured = session.samples.filter((s) => s.tick >= WARMUP_TICKS);
  if (measured.length === 0) {
    player.sendMessage("§e[Jitter] 計測サンプルがありません（tick 数を増やしてください）");
    return;
  }
  sendReport(player, session, computeJitterReport(measured));
  if (session.detail) sendDetail(player, session.samples);
}

function stepSession(player: Player, session: Session): void {
  const velocity = player.getVelocity();
  const impulse = calculateZeroVelocityImpulse({
    velocity,
    gain: session.gain,
    order: session.order,
    gravity: MINECRAFT_GRAVITY,
    dragY: MINECRAFT_DRAG.air.y,
  });
  try {
    player.applyImpulse(impulse);
  } catch {
    // 適用できない tick もそのまま記録する
  }
  session.samples.push({
    tick: session.elapsed,
    location: { ...player.location },
    velocity,
    impulse,
    isOnGround: player.isOnGround,
    isInWater: player.isInWater,
  });
  session.elapsed++;
  if (session.elapsed >= session.totalTicks) finish(player, session);
}

function parseOrder(value: string | undefined): PhysicsOrder {
  return ORDER_VALUES.includes(value as PhysicsOrder)
    ? (value as PhysicsOrder)
    : "java";
}

/**
 * ジッター計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initJitterCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(ORDER_ENUM, ORDER_VALUES);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "目標速度 0 を毎 tick 与え、留まる処理のジッター量を計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "gain", type: CustomCommandParamType.Float },
          { name: ORDER_ENUM, type: CustomCommandParamType.Enum },
          { name: "detail", type: CustomCommandParamType.Boolean },
        ],
      },
      (
        origin,
        ticks?: number,
        gain?: number,
        order?: string,
        detail?: boolean,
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
            player.sendMessage("§e[Jitter] 計測を打ち切りました");
            finish(player, running);
            return;
          }

          const options: JitterOptions = {
            totalTicks: Math.min(
              MAX_TICKS,
              Math.max(WARMUP_TICKS + 1, ticks ?? DEFAULT_TICKS),
            ),
            gain: Math.min(1, Math.max(0.01, gain ?? 1)),
            order: parseOrder(order),
            detail: detail ?? false,
          };
          sessions.set(player.id, {
            ...options,
            elapsed: 0,
            startedOnGround: player.isOnGround,
            samples: [],
          });
          player.sendMessage(
            `§e[Jitter] 計測開始: ${options.totalTicks}t gain ${options.gain} order ${options.order}` +
              `${options.detail ? " detail" : ""}（フックは使わずに）`,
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
    // 退出したプレイヤーのセッションを破棄
    for (const id of sessions.keys()) {
      if (!world.getEntity(id)) sessions.delete(id);
    }
  }, 1);
}
