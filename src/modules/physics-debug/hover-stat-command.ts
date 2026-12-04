import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
  Vector3,
} from "@minecraft/server";
import { PlayerMedium, readPlayerMedium } from "../../lib/addon-utils";
import { antiGravityHookshotConfig } from "../hookshot/hooks/anti-gravity/config";
import {
  AntiGravityHoverSample,
  antiGravityHoverProbe,
} from "../hookshot/hooks/anti-gravity/hover-probe";
import {
  AntiGravitySlowVariant,
  antiGravityHoverSettings,
} from "../hookshot/hooks/anti-gravity/hover-precise";
import { CHAT_BODY, CHAT_HEAD, sendSeriesDetail } from "./chat-format";

/**
 * 反重力の体の重力で、床の面から一定の高さに浮いているときの誤差を計測するコマンド。
 *
 *   /various_hookshot_addon:hoverstat [window] [detail]
 *
 * - window: 何 tick ごとに 1 行出すか（省略時 100、20〜1200）
 * 1 行の y v・p は、縦の速さ（cm/tick）を、読んだ速度の平均（v）と位置の変化（p）で出したもの。
 * - detail: true で、1 行ごとに tick ごとの誤差 e・床へ向かう速度 vn・床の向きのインパルス iN も出す（省略時 false）
 * もう一度実行すると止める（たまっている分があれば出す）。
 *
 * 反重力の側（anti-gravity/hover-probe.ts の antiGravityHoverProbe）が毎 tick 流す値を受け取るだけなので、
 * このコマンドを外しても反重力の動きは変わらない（依存は「計測 → 反重力」の向きだけ）。
 *
 * 数える tick（浮いて落ち着いている tick）：
 * - 体の重力の強さが 1、反発の tick でない、接地していない
 * - 床の面が見つかっていて、距離が h + probeExtra 以内
 * - 浮かせる高さ・重力の向き・媒質が変わってから、また数えない tick の後から SETTLE_TICKS tick たった
 * 重力の向き・媒質・高さが変わったら、たまっている分（MIN_REPORT_TICKS 以上なら）を出して数え直す。
 */

const COMMAND_NAME = "various_hookshot_addon:hoverstat";
const TAG = "HoverStat";
const DEFAULT_WINDOW = 100;
const MIN_WINDOW = 20;
const MAX_WINDOW = 1200;
/** 数え始めるまで待つ tick 数（高さを変えた直後・浮き始めの動きを除く） */
const SETTLE_TICKS = 20;
/** 区切りで出す最小の tick 数 */
const MIN_REPORT_TICKS = 20;
/** 速度の向きの変化として数える速さの下限 (blocks/tick) */
const FLIP_MIN_SPEED = 0.005;

interface Tick {
  /** 誤差 e = d − h（正で目標より高い＝床から遠い） */
  error: number;
  /** 床の面へ向かう速度 */
  normalSpeed: number;
  /** 床の面に沿った速さ */
  tangentSpeed: number;
  /** 床の向き（N）のインパルス（正で床へ向かう） */
  impulseN: number;
  /** 読んだ縦の速度 */
  vy: number;
  /** 位置（縦） */
  y: number;
  stale: boolean;
  predicted: boolean;
  braking: boolean;
  additive: boolean;
  staleRatio: number;
  hoverMode: string;
  bobPhase: "up" | "down" | null;
  stepOut: boolean;
}

export interface HoverCycleConfig {
  variants: AntiGravitySlowVariant[];
  index: number;
  perVariant: number;
  count: number;
}

interface HoverSession {
  window: number;
  detail: boolean;
  key: string | null;
  label: string;
  settle: number;
  lastLocation: Vector3 | null;
  ticks: Tick[];
  cycle?: HoverCycleConfig;
}

const sessions = new Map<string, HoverSession>();
let initialized = false;
let unsubscribe: (() => void) | null = null;

function dirLabel(n: Vector3): string {
  if (n.y < -0.5) return "down";
  if (n.y > 0.5) return "up";
  if (n.x > 0.5) return "+x";
  if (n.x < -0.5) return "-x";
  return n.z > 0 ? "+z" : "-z";
}

function mediumLabel(m: PlayerMedium): string {
  const parts = [m.surrounding ?? (m.inWater ? "water" : "air")];
  if (m.surrounding && m.inWater) parts.push("water");
  if (m.floor) parts.push(m.floor);
  if (m.slowFalling) parts.push("slow");
  if (m.levitation) parts.push(`lev${m.levitation}`);
  return parts.join("+");
}

function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, v) => a + v, 0) / values.length;
}

function std(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / (values.length - 1));
}

/** cm、小数 1 桁 */
function cm(n: number): string {
  return (n * 100).toFixed(1);
}

function signedCm(n: number): string {
  return `${n >= 0 ? "+" : ""}${cm(n)}`;
}

/** x1000、小数 1 桁 */
function milli(n: number): string {
  const v = Math.round(n * 10000) / 10;
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
}

function countFlips(vn: number[]): number {
  let flips = 0;
  let lastSign = 0;
  for (const v of vn) {
    if (Math.abs(v) < FLIP_MIN_SPEED) continue;
    const sign = Math.sign(v);
    if (lastSign !== 0 && sign !== lastSign) flips++;
    lastSign = sign;
  }
  return flips;
}

function summarizePhase(label: string, subset: Tick[]): string {
  if (subset.length === 0) return `${label}(0t)`;
  const vn = subset.map((t) => t.normalSpeed);
  const imp = subset.map((t) => t.impulseN);
  return `${label}(${subset.length}t): vn s${cm(std(vn))} fl${countFlips(vn)} iN s${milli(std(imp))}`;
}

function report(player: Player, session: HoverSession, partial: boolean): void {
  const ticks = session.ticks;
  session.ticks = [];
  if (ticks.length < MIN_REPORT_TICKS || !player.isValid) return;
  const e = ticks.map((t) => t.error);
  const vn = ticks.map((t) => t.normalSpeed);
  const flips = countFlips(vn);
  const count = (f: (t: Tick) => boolean) => ticks.filter(f).length;
  const parts = [
    `${ticks.length}t${partial ? "（途中）" : ""}`,
    `e m${signedCm(mean(e))} s${cm(std(e))} pp${cm(Math.max(...e) - Math.min(...e))} mx${cm(Math.max(...e.map(Math.abs)))}`,
    `vn s${cm(std(vn))} fl${flips}`,
    `iN m${milli(mean(ticks.map((t) => t.impulseN)))}`,
    `vt m${cm(mean(ticks.map((t) => t.tangentSpeed)))}`,
    `st${count((t) => t.stale)}`,
    `pr${count((t) => t.predicted)}`,
    `lag${Math.round(mean(ticks.map((t) => t.staleRatio)) * 100)}%`,
    `mode:${ticks[ticks.length - 1].hoverMode}`,
    `so${count((t) => t.stepOut)}`,
    `br${count((t) => t.braking)}`,
  ];
  // 縦：読んだ速度の平均と、位置の変化から求めた速さ（壁で上っていくときに、読みと実際が合っているか）
  const dy = (ticks[ticks.length - 1].y - ticks[0].y) / (ticks.length - 1);
  parts.push(`y v${cm(mean(ticks.map((t) => t.vy)))} p${cm(dy)}`);
  const additive = count((t) => t.additive);
  if (additive > 0) parts.push(`add${additive}`);
  player.sendMessage(`${CHAT_HEAD}[${TAG}] ${session.label}${CHAT_BODY}, ${parts.join(", ")}`);
  const upTicks = ticks.filter((t) => t.bobPhase === "up");
  const dnTicks = ticks.filter((t) => t.bobPhase === "down");
  if (upTicks.length > 0 || dnTicks.length > 0) {
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${summarizePhase("up", upTicks)} | ${summarizePhase("dn", dnTicks)}`,
    );
  }
  const afterPrImp: number[] = [];
  const afterPrDvn: number[] = [];
  const normImp: number[] = [];
  const normDvn: number[] = [];
  for (let i = 1; i < ticks.length; i++) {
    const dvn = ticks[i].normalSpeed - ticks[i - 1].normalSpeed;
    if (ticks[i - 1].predicted || ticks[i - 1].stale) {
      afterPrImp.push(ticks[i].impulseN);
      afterPrDvn.push(dvn);
    } else {
      normImp.push(ticks[i].impulseN);
      normDvn.push(dvn);
    }
  }
  if (afterPrImp.length > 0) {
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}]${CHAT_BODY} afterPr(${afterPrImp.length}t): iN s${milli(std(afterPrImp))} dvn s${cm(std(afterPrDvn))} | norm(${normImp.length}t): iN s${milli(std(normImp))} dvn s${cm(std(normDvn))}`,
    );
  }
  if (session.detail) {
    sendSeriesDetail(player, TAG, "e = d − h・vn・iN", [
      { label: "e", values: e },
      { label: "vn", values: vn },
      { label: "iN", values: ticks.map((t) => t.impulseN) },
    ]);
  }
}

function onSample(sample: AntiGravityHoverSample): void {
  const player = sample.player;
  const session = sessions.get(player.id);
  if (!session) return;

  const n = sample.gravityDir;
  const location = sample.location;
  const stale =
    session.lastLocation !== null &&
    session.lastLocation.x === location.x &&
    session.lastLocation.y === location.y &&
    session.lastLocation.z === location.z;
  session.lastLocation = { x: location.x, y: location.y, z: location.z };

  const hovering =
    sample.strength >= 1 &&
    !sample.redirect &&
    !sample.onGround &&
    Number.isFinite(sample.distance) &&
    sample.distance <= sample.hoverHeight + antiGravityHookshotConfig.hover.probeExtra;
  if (!hovering) {
    session.settle = 0;
    return;
  }

  const medium = readPlayerMedium(player);
  const label = `${sample.method}, ${dirLabel(n)}, ${mediumLabel(medium)}, h${sample.hoverHeight.toFixed(1)}`;
  if (label !== session.key) {
    report(player, session, true);
    session.key = label;
    session.label = label;
    session.settle = 0;
  }
  session.settle++;
  if (session.settle <= SETTLE_TICKS) return;

  const vN = dot(sample.velocity, n);
  const tangent = {
    x: sample.velocity.x - n.x * vN,
    y: sample.velocity.y - n.y * vN,
    z: sample.velocity.z - n.z * vN,
  };
  session.ticks.push({
    error: sample.distance - sample.hoverHeight,
    normalSpeed: sample.normalSpeed,
    tangentSpeed: Math.hypot(tangent.x, tangent.y, tangent.z),
    impulseN: dot(sample.impulse, n),
    vy: sample.velocity.y,
    y: location.y,
    stale,
    predicted: sample.predicted,
    braking: sample.braking,
    additive: sample.additive,
    staleRatio: sample.staleRatio,
    hoverMode: sample.hoverMode,
    bobPhase: sample.bobPhase,
    stepOut: sample.stepOut,
  });
  if (session.ticks.length >= session.window) {
    report(player, session, false);
    if (session.cycle) {
      session.cycle.count += 1;
      if (session.cycle.count >= session.cycle.perVariant) {
        session.cycle.count = 0;
        session.cycle.index = (session.cycle.index + 1) % session.cycle.variants.length;
        const nextVariant = session.cycle.variants[session.cycle.index];
        antiGravityHoverSettings.slowVariant = nextVariant;
        session.settle = 0;
        if (player.isValid) {
          player.sendMessage(`${CHAT_HEAD}[HoverCycle]${CHAT_BODY} -> ${nextVariant}`);
        }
      }
    }
  }
}

function updateSubscription(): void {
  if (sessions.size > 0 && !unsubscribe) {
    unsubscribe = antiGravityHoverProbe.subscribe(onSample);
  } else if (sessions.size === 0 && unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
}

export function isHoverStatRunning(playerId: string): boolean {
  return sessions.has(playerId);
}

export function startHoverCycle(
  player: Player,
  window: number,
  perVariant: number,
  variants: AntiGravitySlowVariant[],
): void {
  const existing = sessions.get(player.id);
  if (existing) {
    report(player, existing, true);
    sessions.delete(player.id);
  }
  antiGravityHoverSettings.slowVariant = variants[0];
  sessions.set(player.id, {
    window,
    detail: false,
    key: null,
    label: "",
    settle: 0,
    lastLocation: null,
    ticks: [],
    cycle: {
      variants,
      index: 0,
      perVariant,
      count: 0,
    },
  });
  updateSubscription();
}

export function stopHoverStat(player: Player): boolean {
  const running = sessions.get(player.id);
  if (!running) return false;
  report(player, running, true);
  sessions.delete(player.id);
  updateSubscription();
  return true;
}

/**
 * 反重力の浮く高さの誤差を計測するコマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initHoverStatCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "反重力で床から一定の高さに浮いているときの、高さの誤差をチャットに出します（再実行で止める）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "window", type: CustomCommandParamType.Integer },
          { name: "detail", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, window?: number, detail?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          if (!player.isValid) return;
          const running = sessions.get(player.id);
          if (running) {
            report(player, running, true);
            sessions.delete(player.id);
            updateSubscription();
            player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} 停止`);
            return;
          }
          const size = Math.min(MAX_WINDOW, Math.max(MIN_WINDOW, Math.floor(window ?? DEFAULT_WINDOW)));
          sessions.set(player.id, {
            window: size,
            detail: detail ?? false,
            key: null,
            label: "",
            settle: 0,
            lastLocation: null,
            ticks: [],
          });
          updateSubscription();
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} 開始、${size} tick ごと（反重力で浮くと数える。もう一度実行で停止）`,
          );
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });
}
