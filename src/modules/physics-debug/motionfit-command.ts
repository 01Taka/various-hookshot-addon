import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
  Vector3,
} from "@minecraft/server";
import { motionSystem, predictPlayerFreeVelocity } from "../../core";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";
import { FitStats, fitKey, formatFitGroup } from "./motionfit-stats";

/**
 * MotionSystem の見込みと実際の速度のずれを、状態ごとに測るコマンド（手で動きながら測る）。
 *
 *   /various_hookshot_addon:motionfit [ticks]
 *
 * - 実行すると ticks（省略時 200）tick の間、毎 tick「次の tick はこの速度になる」という見込み
 *   （介入した tick は solver の目標、しなかった tick はバニラのモデル）と、次の tick に読めた速度を比べる。
 *   終わったら、状態（状況・効果・水中の入力・介入したか）ごとに 1 行ずつチャットに出す。もう一度実行すると途中で打ち切って出す。
 * - 古い読み取り（予測で置き換えた tick）と、tick が飛んだ組は使わない。
 * - 例：反重力で水中に入って落ちる・止まる → バニラのまま水中で沈む、を同じ計測の中で行うと、同じ状況の 2 行（I と -）で比べられる。
 * 読み方は note/docs/hold-control/commands.md の「見込みと実際のずれの計測（motionfit）」。
 */

const COMMAND_NAME = "various_hookshot_addon:motionfit";
const TAG = "MFit";
const DEFAULT_TICKS = 200;
const MAX_TICKS = 6000;
let initialized = false;
let probeSubscribed = false;

interface Pending {
  tick: number;
  expected: Vector3;
  impulse: Vector3;
  velocity: Vector3;
  key: string;
}

interface Session {
  remaining: number;
  stats: FitStats;
  prev: Pending | null;
  skipped: number;
}

const sessions = new Map<string, Session>();

function report(player: Player, session: Session, reason: string): void {
  try {
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${reason}：${session.stats.size} 組（使わなかった ${session.skipped}）。値は x1000`,
    );
    for (const g of session.stats.summarize()) {
      player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${formatFitGroup(g)}`);
    }
  } catch {}
}

function ensureProbe(): void {
  if (probeSubscribed) return;
  probeSubscribed = true;
  motionSystem.probe.subscribe(({ player, tick, result }) => {
    const session = sessions.get(player.id);
    if (!session) return;
    const snap = result.snapshot;
    const prev = session.prev;
    if (prev) {
      if (!snap.predicted && tick === prev.tick + 1) {
        session.stats.add({
          expected: prev.expected,
          actual: snap.velocity,
          impulse: prev.impulse,
          velocity: prev.velocity,
          key: prev.key,
        });
      } else {
        session.skipped++;
      }
    }
    // この tick の見込み（介入した tick は solver の目標。しなかった tick はバニラのモデル）
    const intervened = result.intervened;
    const expected =
      intervened && result.solve
        ? result.solve.nextVelocity
        : predictPlayerFreeVelocity(snap.velocity, snap.medium, snap.onGround);
    session.prev = snap.predicted
      ? null
      : {
          tick,
          expected: { ...expected },
          impulse: intervened ? { ...result.impulse } : { x: 0, y: 0, z: 0 },
          velocity: { ...snap.velocity },
          key: fitKey(snap.situation, snap.medium, intervened),
        };
    session.remaining--;
    if (session.remaining <= 0) {
      sessions.delete(player.id);
      report(player, session, "終わり");
    }
  });
}

export function initMotionFitCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description: "MotionSystem の見込みと実際の速度のずれを、状態ごとに測ります（もう一度実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [{ name: "ticks", type: CustomCommandParamType.Integer }],
      },
      (origin, ticks?: number) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          if (!player.isValid) return;
          ensureProbe();
          const running = sessions.get(player.id);
          if (running) {
            sessions.delete(player.id);
            report(player, running, "打ち切り");
            return;
          }
          const n = Math.max(1, Math.min(MAX_TICKS, Math.floor(ticks ?? DEFAULT_TICKS)));
          sessions.set(player.id, { remaining: n, stats: new FitStats(), prev: null, skipped: 0 });
          player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${n} tick 測ります（もう一度実行で打ち切り）`);
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
