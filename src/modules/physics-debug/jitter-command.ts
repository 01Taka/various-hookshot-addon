import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import { convertTargetVelocityToImpulse } from "../hookshot/math/physics-utils";
import { computeJitterReport, JitterReport, JitterSample } from "./jitter-stats";

/**
 * 留まる処理のジッター計測コマンド。
 *
 *   /various_hookshot_addon:jitter [ticks]
 *
 * 実行したプレイヤーに、フックが使っているのと同じ変換
 * （convertTargetVelocityToImpulse：常に「空中」の抗力・重力を前提）で
 * 目標速度 {0,0,0} のインパルスを毎 tick 加え、実際の速度・位置の揺れを記録します。
 * 位置の補正はしないので、ゆっくりした位置のずれ（drift）は想定どおりです。
 * 計測中にもう一度実行すると、その時点で打ち切って結果を表示します。
 */

const COMMAND_NAME = "various_hookshot_addon:jitter";
const DEFAULT_TICKS = 100;
const MAX_TICKS = 1200;
/** 開始直後の過渡応答（元の速度が抜けるまで）を統計から外す tick 数 */
const WARMUP_TICKS = 5;
const ZERO: Vector3 = { x: 0, y: 0, z: 0 };

interface Session {
  totalTicks: number;
  elapsed: number;
  samples: JitterSample[];
}

const sessions = new Map<string, Session>();
let initialized = false;

function f(n: number, digits = 4): string {
  return n.toFixed(digits);
}

function vec(v: Vector3, digits = 4): string {
  return `(${f(v.x, digits)}, ${f(v.y, digits)}, ${f(v.z, digits)})`;
}

function sendReport(player: Player, report: JitterReport, warmup: number): void {
  const { velocity: v } = report;
  const axisLine = (name: string, a: JitterReport["velocity"]["x"]) =>
    `§7  v${name}: mean ${f(a.mean)} std ${f(a.std)} p-p ${f(a.peakToPeak)} ` +
    `flips ${a.signFlips} period ${a.periodTicks === null ? "-" : a.periodTicks.toFixed(1) + "t"}`;

  player.sendMessage(
    `§a[Jitter] 目標速度 0 / ${report.sampleCount} tick（先頭 ${warmup} tick 除外）`,
  );
  player.sendMessage(axisLine("x", v.x));
  player.sendMessage(axisLine("y", v.y));
  player.sendMessage(axisLine("z", v.z));
  player.sendMessage(
    `§7  |v| mean ${f(report.speedMean)} max ${f(report.speedMax)} / impulse mean ${f(report.impulseMean)}`,
  );
  player.sendMessage(`§7  位置 p-p ${vec(report.positionPeakToPeak, 3)}`);
  player.sendMessage(`§7  位置 drift ${vec(report.positionDrift, 3)}`);
  player.sendMessage(
    `§7  接地 ${report.groundTicks} tick / 水中 ${report.waterTicks} tick`,
  );
  player.sendMessage("§8  tick ごとの記録はコンテンツログ（[jitter] 行）に出力しました");
}

function dumpSamples(player: Player, samples: JitterSample[]): void {
  console.warn(
    `[jitter] ${player.name} tick,x,y,z,vx,vy,vz,ix,iy,iz,ground,water`,
  );
  for (const s of samples) {
    console.warn(
      `[jitter] ${s.tick},${s.location.x.toFixed(4)},${s.location.y.toFixed(4)},${s.location.z.toFixed(4)},` +
        `${s.velocity.x.toFixed(5)},${s.velocity.y.toFixed(5)},${s.velocity.z.toFixed(5)},` +
        `${s.impulse.x.toFixed(5)},${s.impulse.y.toFixed(5)},${s.impulse.z.toFixed(5)},` +
        `${s.isOnGround ? 1 : 0},${s.isInWater ? 1 : 0}`,
    );
  }
}

function finish(player: Player, session: Session): void {
  sessions.delete(player.id);
  const measured = session.samples.filter((s) => s.tick >= WARMUP_TICKS);
  if (measured.length === 0) {
    player.sendMessage("§c[Jitter] 計測サンプルがありません（tick 数を増やしてください）");
    return;
  }
  dumpSamples(player, session.samples);
  sendReport(player, computeJitterReport(measured), WARMUP_TICKS);
}

function stepSession(player: Player, session: Session): void {
  const velocity = player.getVelocity();
  const impulse = convertTargetVelocityToImpulse(player, ZERO);
  try {
    player.applyImpulse(impulse);
  } catch {
    // 適用できない tick はインパルス 0 として記録する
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

/**
 * ジッター計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initJitterCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "目標速度 0 を毎 tick 与え、留まる処理のジッター量を計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "ticks", type: CustomCommandParamType.Integer },
        ],
      },
      (origin, ticks?: number) => {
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

          const totalTicks = Math.min(
            MAX_TICKS,
            Math.max(WARMUP_TICKS + 1, ticks ?? DEFAULT_TICKS),
          );
          sessions.set(player.id, { totalTicks, elapsed: 0, samples: [] });
          player.sendMessage(
            `§a[Jitter] 計測開始: ${totalTicks} tick（フックは使わずに実行してください）`,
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
