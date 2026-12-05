import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
  world,
} from "@minecraft/server";
import {
  CHAT_BODY,
  CHAT_HEAD,
  DetailSample,
  fmt,
  fmtParam,
  sendSeriesDetail,
  sendVyDyDetail,
} from "./chat-format";
import { computeReadbackReport } from "./impulse-readback";
import { LAUNCH_SETTLE_TICKS, PairSample, selectPairs } from "./gravity-pairs";
import { FallFit, fitFall } from "./gravity-stats";

/**
 * 重力加速度と抗力の計測コマンド。結果はすべてチャットに出します。
 *
 *   /various_hookshot_addon:gravity [ticks] [launch] [detail] [nudge]
 *
 * - ticks: 計測 tick 数（省略時 40、最大 400）
 * - launch: 実行した瞬間に与える上向きの速度 (blocks/tick)。省略時 0（何もしない）。
 *   上昇中の重力を測るときは 1.0 など強めに与える
 * - detail: true で tick ごとの vy と実際の y 移動量もチャットに出す
 * - nudge: 計測中、毎 tick 加える上向きのインパルス (blocks/tick)。省略時 0（加えない）。
 *   |nudge| は MAX_NUDGE まで
 *
 * 計測中はインパルスを加えず、自由落下の速度を記録します（launch の 1 回だけ例外）。
 * nudge を付けると、重力を打ち消さないごく小さいインパルスを毎 tick 加えます。
 * インパルスを送るだけで重力が抜けるか（クライアントの速度がサーバーの古い速度で上書きされるか）を確かめるためのものです。
 * 重力が抜けなければ、当てはめの g は nudge の分（約 nudge）小さく出るだけです。
 * 連続する 2 tick の速度から v' = a·v + b を当てはめ、抗力 a と重力加速度を求めます。
 * 環境（空中・水中・低速落下など）と向き（上昇中・落下中）ごとに分けて当てはめます。
 * ペアの選び方（launch 直後や古い読み取りの除外）は gravity-pairs.ts を参照。
 * 計測中にもう一度実行すると、その時点で打ち切って結果を表示します。
 */

const COMMAND_NAME = "various_hookshot_addon:gravity";
const TAG = "Gravity";
const DEFAULT_TICKS = 40;
const MAX_TICKS = 400;
/** nudge の上限 (blocks/tick)。重力の打ち消し（約 0.08）より十分小さくする */
const MAX_NUDGE = 0.01;

interface GravitySample extends DetailSample {
  isInWater: boolean;
  isFlying: boolean;
  isGliding: boolean;
  /** 重力に効く効果（低速落下・浮遊）。なければ空文字 */
  effects: string;
  /** nudge の applyImpulse の直後に読み直した速度の y。加えなかった tick は null */
  vyAfter: number | null;
}

interface Session {
  totalTicks: number;
  launch: number;
  /** 毎 tick 加える上向きのインパルス。0 なら加えない */
  nudge: number;
  /** nudge の applyImpulse が失敗した tick 数 */
  nudgeFailures: number;
  detail: boolean;
  elapsed: number;
  startedOnGround: boolean;
  samples: GravitySample[];
}

const sessions = new Map<string, Session>();
let initialized = false;

/** 重力に効く効果を「slow_falling1」のような短い文字列にする（amplifier は 0 始まりなので +1） */
function describeGravityEffects(player: Player): string {
  const parts: string[] = [];
  for (const id of ["slow_falling", "levitation"]) {
    try {
      const effect = player.getEffect(id);
      if (effect) parts.push(`${id}${effect.amplifier + 1}`);
    } catch {
      // 効果を取得できない場合は無いものとして扱う
    }
  }
  return parts.join("+");
}

/** 当てはめを分ける環境のキー */
function envKey(s: GravitySample): string {
  const base = s.isInWater ? "water" : "air";
  return s.effects ? `${base}+${s.effects}` : base;
}

/** そのサンプルが自由運動として使えるか（接地・飛行・滑空中は使わない） */
function isFree(s: GravitySample): boolean {
  return !s.isOnGround && !s.isFlying && !s.isGliding;
}

function fitLine(label: string, fit: FallFit | null): string {
  if (!fit) return `${CHAT_BODY}  ${label}: no data`;
  if (fit.dragFixed) {
    return (
      `${CHAT_BODY}  ${label}: 速度の範囲が狭く求められません。launch を付けて再計測（range ${fmt(fit.velocityRange, 3)}, n ${fit.pairs}）`
    );
  }
  const terminal =
    fit.terminalVelocity === null ? "-" : fmt(fit.terminalVelocity, 3);
  return (
    `${CHAT_BODY}  ${label}: drag ${fmt(fit.drag)}, g(bedrock) ${fmt(fit.gravityBedrock)}, ` +
    `g(java) ${fmt(fit.gravityJava)}, term ${terminal}, rms ${fmt(fit.residualRms)}, ` +
    `n ${fit.pairs}, out ${fit.outliers}, range ${fmt(fit.velocityRange, 3)}`
  );
}

function toPairSample(s: GravitySample): PairSample {
  return { vy: s.velocity.y, y: s.location.y, free: isFree(s), env: envKey(s) };
}

function sendReport(player: Player, session: Session): void {
  const { samples } = session;
  const launched = session.launch !== 0;
  const selection = selectPairs(samples.map(toPairSample), launched);
  const count = (pred: (s: GravitySample) => boolean) =>
    samples.filter(pred).length;

  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] ${samples.length}t, launch ${fmtParam(session.launch)}, ` +
      `nudge ${fmtParam(session.nudge)}${session.nudgeFailures ? ` (fail ${session.nudgeFailures}t)` : ""}, ` +
      `start ${session.startedOnGround ? "ground" : "air"}` +
      `${launched ? ` (skip t0-${LAUNCH_SETTLE_TICKS - 1})` : ""}`,
  );
  player.sendMessage(
    `${CHAT_BODY} ground ${count((s) => s.isOnGround)}t, water ${count((s) => s.isInWater)}t, ` +
      `fly ${count((s) => s.isFlying)}t, glide ${count((s) => s.isGliding)}t, ` +
      `stale ${selection.staleTicks}t, (skip ${selection.staleVelocityPairs} pairs)`,
  );
  if (session.nudge !== 0) sendReadback(player, session);
  if (selection.groups.length === 0) {
    player.sendMessage(
      `${CHAT_BODY} 自由落下のデータがありません（飛行・接地していないか確認してください）`,
    );
    return;
  }
  for (const g of selection.groups) {
    player.sendMessage(`${CHAT_HEAD} env ${g.env} ${g.direction}`);
    player.sendMessage(fitLine("v ", fitFall(g.velocity)));
    player.sendMessage(fitLine("dy", fitFall(g.displacement)));
  }
}

/** applyImpulse の直後に読み直した速度の集計を出す */
function sendReadback(player: Player, session: Session): void {
  const r = computeReadbackReport(
    session.samples.map((s) => ({
      vy: s.velocity.y,
      vyAfter: s.vyAfter,
      y: s.location.y,
    })),
    session.nudge,
  );
  player.sendMessage(
    `${CHAT_HEAD} readback ${r.ticks}t: same ${r.unchanged}t, +nudge ${r.plusImpulse}t, ` +
      `other ${r.other}t, diff mean ${fmt(r.meanDiff, 6)}`,
  );
  player.sendMessage(
    `${CHAT_BODY} next stale ${r.staleNext}t: = before ${r.staleKeptBefore}t, = after ${r.staleKeptAfter}t`,
  );
}

function sendDetail(player: Player, session: Session): void {
  const { samples, nudge } = session;
  if (nudge === 0) {
    sendVyDyDetail(player, TAG, samples);
    return;
  }
  // 直後の読み取りとの差を、nudge を 1 とした値で出す（0 = 変わらない、1 = インパルスの分だけ増えた）
  sendSeriesDetail(player, TAG, "vy / dy / ra=(after-vy)/nudge", [
    { label: "vy", values: samples.map((s) => s.velocity.y) },
    {
      label: "dy",
      values: samples.map((s, k) =>
        k === 0 ? "-" : s.location.y - samples[k - 1].location.y,
      ),
    },
    {
      label: "ra",
      values: samples.map((s) =>
        s.vyAfter === null ? "-" : fmtParam((s.vyAfter - s.velocity.y) / nudge),
      ),
    },
  ]);
}

function finish(player: Player, session: Session): void {
  sessions.delete(player.id);
  sendReport(player, session);
  if (session.detail) sendDetail(player, session);
}

function stepSession(player: Player, session: Session): void {
  const sample: GravitySample = {
    tick: session.elapsed,
    location: { ...player.location },
    velocity: player.getVelocity(),
    isOnGround: player.isOnGround,
    isInWater: player.isInWater,
    isFlying: player.isFlying,
    isGliding: player.isGliding,
    effects: describeGravityEffects(player),
    vyAfter: null,
  };
  session.samples.push(sample);

  // 記録した後に、次の tick に効くインパルスを加え、直後に速度を読み直す
  if (session.nudge !== 0) {
    try {
      player.applyImpulse({ x: 0, y: session.nudge, z: 0 });
      sample.vyAfter = player.getVelocity().y;
    } catch {
      session.nudgeFailures++;
    }
  }

  session.elapsed++;
  if (session.elapsed >= session.totalTicks) finish(player, session);
}

/**
 * 重力加速度の計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initGravityCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "自由落下の速度を記録し、重力加速度と抗力を求めます（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "launch", type: CustomCommandParamType.Float },
          { name: "detail", type: CustomCommandParamType.Boolean },
          { name: "nudge", type: CustomCommandParamType.Float },
        ],
      },
      (
        origin,
        ticks?: number,
        launch?: number,
        detail?: boolean,
        nudge?: number,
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
            player.sendMessage(`${CHAT_HEAD}[${TAG}] 計測を打ち切りました`);
            finish(player, running);
            return;
          }

          const session: Session = {
            totalTicks: Math.min(MAX_TICKS, Math.max(3, ticks ?? DEFAULT_TICKS)),
            launch: launch ?? 0,
            nudge: Math.min(MAX_NUDGE, Math.max(-MAX_NUDGE, nudge ?? 0)),
            nudgeFailures: 0,
            detail: detail ?? false,
            elapsed: 0,
            startedOnGround: player.isOnGround,
            samples: [],
          };
          // 実行した瞬間に、指定の上向き速度になるようにインパルスを加える
          if (session.launch !== 0) {
            try {
              const vy = player.getVelocity().y;
              player.applyImpulse({ x: 0, y: session.launch - vy, z: 0 });
            } catch {
              // 適用できなければ launch なしの計測になる
            }
          }
          sessions.set(player.id, session);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 計測開始: ${session.totalTicks}t, launch ${fmtParam(session.launch)}, ` +
              `nudge ${fmtParam(session.nudge)}` +
              `${session.detail ? " detail" : ""}（飛行は解除して）`,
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
