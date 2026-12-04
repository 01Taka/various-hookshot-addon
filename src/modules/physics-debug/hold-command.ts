import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import { PlayerMedium } from "../../lib/addon-utils";
import {
  calculateHoldImpulse,
  DEFAULT_HOLD_CONTROLLER_CONFIG,
  HoldController,
  HoldControllerConfig,
  DEFAULT_ROBUST_HOLD_CONFIG,
  RobustHoldController,
  RobustHoldEvent,
} from "../../lib/addon-utils/physics-legacy";
import {
  CHAT_BODY,
  CHAT_HEAD,
  fmt,
  fmtParam,
  sendSeriesDetail,
} from "./chat-format";
import { computeHoldReport, HoldSample, SETTLE_DISTANCE } from "./hold-stats";
import { AxisStats } from "./jitter-stats";

/**
 * 点保持（calculateHoldImpulse）の計測コマンド。結果はすべてチャットに出します。
 *
 *   /various_hookshot_addon:hold [ticks] [lift] [gain] [kp] [passes] [detail] [predict]
 *
 * - ticks: 計測 tick 数（省略時 100、最大 1200）
 * - lift: 目標を実行した位置の何ブロック上にするか（省略時 1.0）
 * - gain: 速度の差を 1 tick で詰める割合 velocityGain（省略時 0.5）
 * - kp: 位置の誤差 1 ブロックあたりの戻る速度 positionGain（省略時 0.2）
 * - passes: インパルスに抗力が何回かかるとみなすか（0・1・2、省略時 0。physscan では 0＝効き 1）
 * - detail: true で tick ごとの位置の誤差・速度・実際の移動もチャットに出す
 * - predict: true（省略時）で HoldController（古い読み取りを予測で置き換える）を使う。
 *   false で状態を持たない calculateHoldImpulse をそのまま使う
 *
 * ラグに強い点保持（RobustHoldController）は、別のコマンドで計測します。
 *
 *   /various_hookshot_addon:rhold [ticks] [lift] [gain] [kp] [detail]
 *
 * - gain: velocityGain（省略時 0.3）、kp: positionGain（省略時 0.12）。ほかの設定は既定値
 *
 * 目標の座標は実行した瞬間に決まります。計測中にもう一度実行すると（hold・rhold のどちらでも）、
 * その時点で打ち切って結果を表示します。
 */

const COMMAND_NAME = "various_hookshot_addon:hold";
const ROBUST_COMMAND_NAME = "various_hookshot_addon:rhold";
const TAG = "Hold";
const DEFAULT_TICKS = 100;
const MAX_TICKS = 1200;
const DEFAULT_LIFT = 1.0;

interface Session {
  totalTicks: number;
  lift: number;
  config: HoldControllerConfig;
  detail: boolean;
  /** predict が true のときの点保持（状態を持つ） */
  controller: HoldController | null;
  /** 予測を使った tick の数 */
  predictedTicks: number;
  /** 揺れのガードでゲインを下げた tick の数 */
  guardedTicks: number;
  /** rhold のときの点保持 */
  robust: RobustHoldController | null;
  /** rhold の、古い読み取り・ラグ判定・できごとの tick 数 */
  robustCounts: {
    stale: number;
    storm: number;
    events: Record<RobustHoldEvent, number>;
  };
  /** rhold の、最後の bias の y */
  robustBiasY: number;
  target: Vector3;
  elapsed: number;
  samples: HoldSample[];
  mediums: Set<string>;
}

const sessions = new Map<string, Session>();

function robustFields(
  robust: RobustHoldController | null,
): Pick<Session, "robust" | "robustCounts" | "robustBiasY"> {
  return {
    robust,
    robustCounts: {
      stale: 0,
      storm: 0,
      events: { none: 0, pending: 0, confirmed: 0, rejected: 0, reset: 0 },
    },
    robustBiasY: 0,
  };
}
let initialized = false;

function readMedium(player: Player): PlayerMedium {
  let slowFalling = false;
  try {
    slowFalling = player.getEffect("slow_falling") !== undefined;
  } catch {
    // 効果を取得できない場合は無いものとして扱う
  }
  return { inWater: player.isInWater, slowFalling };
}

function mediumLabel(m: PlayerMedium): string {
  const base = m.inWater ? "water" : "air";
  return m.slowFalling ? `${base}+slow_falling` : base;
}

function axisLine(name: string, a: AxisStats): string {
  return (
    `${CHAT_BODY} ${name} mean ${fmt(a.mean)}, std ${fmt(a.std)}, p-p ${fmt(a.peakToPeak)}, ` +
    `flips ${a.signFlips}, period ${a.periodTicks === null ? "-" : a.periodTicks.toFixed(1)}`
  );
}

function sendReport(player: Player, session: Session): void {
  const r = computeHoldReport(session.samples, session.target);
  const c = session.config;
  if (session.robust) {
    const rc = session.robustCounts;
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}] robust ${session.samples.length}t, lift ${fmtParam(session.lift)}, ` +
        `gain ${fmtParam(c.velocityGain)}, kp ${fmtParam(c.positionGain)}, medium ${[...session.mediums].join("/")}`,
    );
    player.sendMessage(
      `${CHAT_BODY} stale ${rc.stale}t, storm ${rc.storm}t, pending ${rc.events.pending}, ` +
        `confirmed ${rc.events.confirmed}, rejected ${rc.events.rejected}, ` +
        `reset ${rc.events.reset}, bias y ${fmt(session.robustBiasY)}`,
    );
  } else {
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}] ${session.samples.length}t, lift ${fmtParam(session.lift)}, ` +
        `gain ${fmtParam(c.velocityGain)}, kp ${fmtParam(c.positionGain)}, passes ${c.impulseDragPasses}, ` +
        `predict ${session.controller ? `on (${session.predictedTicks}t), guard ${session.guardedTicks}t` : "off"}, ` +
        `medium ${[...session.mediums].join("/")}`,
    );
  }
  player.sendMessage(
    `${CHAT_BODY} settle ${r.settleTick === null ? `none (<${SETTLE_DISTANCE} 未到達、後半で集計)` : `t${r.settleTick}`}, ` +
      `stats from t${r.statsFromTick} / ${r.sampleCount}t`,
  );
  player.sendMessage(axisLine("ey", r.error.y));
  player.sendMessage(
    `${CHAT_BODY} ey max ${fmt(r.maxAbsErrorY)} / ex p-p ${fmt(r.error.x.peakToPeak)}, ez p-p ${fmt(r.error.z.peakToPeak)}`,
  );
  player.sendMessage(axisLine("vy", r.velocityY));
  player.sendMessage(
    `${CHAT_BODY} imp y mean ${fmt(r.impulseYMean)}, mismatch ${r.mismatchTicks}t, ` +
      `ground ${r.groundTicks}t, water ${r.waterTicks}t`,
  );
}

function sendDetail(player: Player, session: Session): void {
  const { samples, target } = session;
  sendSeriesDetail(player, TAG, "ey=target-y / vy / dy", [
    { label: "ey", values: samples.map((s) => target.y - s.location.y) },
    { label: "vy", values: samples.map((s) => s.velocity.y) },
    {
      label: "dy",
      values: samples.map((s, k) =>
        k === 0 ? "-" : s.location.y - samples[k - 1].location.y,
      ),
    },
  ]);
}

function finish(player: Player, session: Session): void {
  sessions.delete(player.id);
  if (session.samples.length === 0) {
    player.sendMessage(`${CHAT_HEAD}[${TAG}] 計測サンプルがありません`);
    return;
  }
  sendReport(player, session);
  if (session.detail) sendDetail(player, session);
}

function stepSession(player: Player, session: Session): void {
  const velocity = player.getVelocity();
  const location = { ...player.location };
  const medium = readMedium(player);
  session.mediums.add(mediumLabel(medium));

  let impulse;
  if (session.robust) {
    const result = session.robust.update({
      position: location,
      velocity,
      target: session.target,
      medium,
      onGround: player.isOnGround,
    });
    impulse = result.impulse;
    const rc = session.robustCounts;
    if (result.stale) rc.stale++;
    if (result.storm) rc.storm++;
    rc.events[result.event]++;
    session.robustBiasY = result.bias.y;
  } else if (session.controller) {
    const result = session.controller.update({
      position: location,
      velocity,
      target: session.target,
      medium,
      onGround: player.isOnGround,
    });
    impulse = result.impulse;
    if (result.predicted) session.predictedTicks++;
    if (result.guarded) session.guardedTicks++;
  } else {
    impulse = calculateHoldImpulse({
      position: location,
      velocity,
      target: session.target,
      medium,
      config: session.config,
    });
  }
  try {
    player.applyImpulse(impulse);
  } catch {
    // 適用できない tick もそのまま記録する
  }

  session.samples.push({
    tick: session.elapsed,
    location,
    velocity,
    impulse,
    isOnGround: player.isOnGround,
    isInWater: player.isInWater,
  });
  session.elapsed++;
  if (session.elapsed >= session.totalTicks) finish(player, session);
}

/**
 * 点保持の計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initHoldCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "実行した位置の上に点保持で留まり、位置のずれと揺れを計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "lift", type: CustomCommandParamType.Float },
          { name: "gain", type: CustomCommandParamType.Float },
          { name: "kp", type: CustomCommandParamType.Float },
          { name: "passes", type: CustomCommandParamType.Integer },
          { name: "detail", type: CustomCommandParamType.Boolean },
          { name: "predict", type: CustomCommandParamType.Boolean },
        ],
      },
      (
        origin,
        ticks?: number,
        lift?: number,
        gain?: number,
        kp?: number,
        passes?: number,
        detail?: boolean,
        predict?: boolean,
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

          const config: HoldControllerConfig = {
            ...DEFAULT_HOLD_CONTROLLER_CONFIG,
            velocityGain: Math.min(1, Math.max(0.01, gain ?? DEFAULT_HOLD_CONTROLLER_CONFIG.velocityGain)),
            positionGain: Math.min(1, Math.max(0, kp ?? DEFAULT_HOLD_CONTROLLER_CONFIG.positionGain)),
            impulseDragPasses: passes === 1 ? 1 : passes === 2 ? 2 : 0,
          };
          const liftValue = lift ?? DEFAULT_LIFT;
          const at = player.location;
          const session: Session = {
            totalTicks: Math.min(MAX_TICKS, Math.max(1, ticks ?? DEFAULT_TICKS)),
            lift: liftValue,
            config,
            detail: detail ?? false,
            controller: (predict ?? true) ? new HoldController(config) : null,
            predictedTicks: 0,
            guardedTicks: 0,
            ...robustFields(null),
            target: { x: at.x, y: at.y + liftValue, z: at.z },
            elapsed: 0,
            samples: [],
            mediums: new Set(),
          };
          sessions.set(player.id, session);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 計測開始: ${session.totalTicks}t, lift ${fmtParam(liftValue)}, ` +
              `gain ${fmtParam(config.velocityGain)}, kp ${fmtParam(config.positionGain)}, ` +
              `passes ${config.impulseDragPasses}, predict ${session.controller ? "on" : "off"}${session.detail ? " detail" : ""}（フックは使わずに）`,
          );
        });

        return { status: CustomCommandStatus.Success };
      },
    );

    event.customCommandRegistry.registerCommand(
      {
        name: ROBUST_COMMAND_NAME,
        description:
          "実行した位置の上に、ラグに強い点保持で留まり、位置のずれと揺れを計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "lift", type: CustomCommandParamType.Float },
          { name: "gain", type: CustomCommandParamType.Float },
          { name: "kp", type: CustomCommandParamType.Float },
          { name: "detail", type: CustomCommandParamType.Boolean },
        ],
      },
      (
        origin,
        ticks?: number,
        lift?: number,
        gain?: number,
        kp?: number,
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
            player.sendMessage(`${CHAT_HEAD}[${TAG}] 計測を打ち切りました`);
            finish(player, running);
            return;
          }

          const robustConfig = {
            velocityGain: Math.min(1, Math.max(0.01, gain ?? DEFAULT_ROBUST_HOLD_CONFIG.velocityGain)),
            positionGain: Math.min(1, Math.max(0, kp ?? DEFAULT_ROBUST_HOLD_CONFIG.positionGain)),
          };
          // レポートの見出し用。passes などは rhold では使わない
          const config: HoldControllerConfig = {
            ...DEFAULT_HOLD_CONTROLLER_CONFIG,
            ...robustConfig,
          };
          const liftValue = lift ?? DEFAULT_LIFT;
          const at = player.location;
          const session: Session = {
            totalTicks: Math.min(MAX_TICKS, Math.max(1, ticks ?? DEFAULT_TICKS)),
            lift: liftValue,
            config,
            detail: detail ?? false,
            controller: null,
            predictedTicks: 0,
            guardedTicks: 0,
            ...robustFields(new RobustHoldController(robustConfig)),
            target: { x: at.x, y: at.y + liftValue, z: at.z },
            elapsed: 0,
            samples: [],
            mediums: new Set(),
          };
          sessions.set(player.id, session);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 計測開始 (robust): ${session.totalTicks}t, lift ${fmtParam(liftValue)}, ` +
              `gain ${fmtParam(config.velocityGain)}, kp ${fmtParam(config.positionGain)}` +
              `${session.detail ? " detail" : ""}（フックは使わずに）`,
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
