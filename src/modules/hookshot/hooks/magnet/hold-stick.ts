import { Player, Vector3 } from "@minecraft/server";
import { HoldController, PlayerMedium } from "../../../../lib/addon-utils";
import { AxisStats, axisStats } from "../../../physics-debug/jitter-stats";
import { PLAYER_CHEST_HEIGHT_OFFSET } from "../../constants";
import {
  MAGNET_CENTER_CONTACT_ERROR,
  MAGNET_HOLD_SETTLE_DISTANCE,
  MAGNET_HOLD_SETTLE_MARGIN_TICKS,
} from "./config";
import { calculateMagnetFixedStickLocation } from "./math";
import { magnetSettleSettings } from "./settle-report";

/**
 * マグネットの吸着を、点保持（HoldController）で行う処理と、吸着中の誤差の計測。
 *
 * - center（既定）：胸の高さ（足元 + PLAYER_CHEST_HEIGHT_OFFSET）をブロックの中心に合わせる点を目標にして、
 *   HoldController で保持する（最初の tick に brake）。目標がブロックの中にあるので、面に垂直な軸は
 *   位置の誤差に比例した速さで面へ押し続け、どの面でも自然に押し付けになる（床も含む）。
 *   面に当たって届かない軸は contactError（MAGNET_CENTER_CONTACT_ERROR）で見つけ、古い読み取りの判定と
 *   予測から外す。くっついた面の向きには減速しない（keepToward。床も含む）ので、面にぶつかった後に
 *   弾き返されない。どの面かは、この減速しない向きと計測の報告にだけ使う。
 * - legacy：今までの 3 段階（減速 → 面寄せ → 壁へ押し付け）。比べるために残す。
 *
 * 計測（report が true のとき）：吸着が終わったときに、目標からの誤差を 1 行チャットに出す。
 * 誤差の基準は、今までの固定位置（面に触れる位置。くっついた tick の接触面で計算）。
 *
 * くっついた直後の記録（magsettle の report が true のとき、center のみ）：最初の TRACE_TICKS tick の
 * 接地・読み取った速度・前の tick からの位置の変化・加えたインパルスを 1 行チャットに出す
 * （地面で読み取った速度が実際の動きと合っているか、最初の tick の brake で弾かれていないかを見るため）。
 *
 * 以前あった hold（目標を面の手前に置く点保持）と天井の押し付けは、center のほうが天井で揺れが小さく、
 * 横の壁では同じだったので削除した（note/docs/hold-control/README.md）。
 */

export type MagnetStickMode = "center" | "legacy";

export const magnetStickSettings: {
  mode: MagnetStickMode;
  report: boolean;
} = {
  mode: "center",
  report: false,
};

const REPORT_TAG = "MagStick";
/** 計測で記録する最大 tick 数（約 5 分） */
const MAX_SAMPLES = 6000;
/** これより短い吸着は報告しない */
const MIN_REPORT_TICKS = 20;
const TRACE_TAG = "MagTrace";
/** くっついた直後に記録する tick 数 */
const TRACE_TICKS = 6;

interface TraceTick {
  onGround: boolean;
  velocity: Vector3;
  /** 前の tick からの位置の変化（最初の tick は null） */
  moved: Vector3 | null;
  impulse: Vector3;
  predicted: boolean;
  contact: boolean;
}

interface MagnetStickSession {
  mode: MagnetStickMode;
  contactLabel: string;
  /** 誤差の基準（報告用） */
  target: Vector3;
  /** HoldController に渡す目標（center ではブロックの中） */
  controlTarget: Vector3;
  controller: HoldController | null;
  /** 次の update で brake を使うか（くっついた最初の tick） */
  brakeNext: boolean;
  /** 減速しない向き（くっついた面の向き） */
  keepToward: Vector3 | undefined;
  /** 目標 − 位置（blocks） */
  errors: Vector3[];
  ticks: number;
  staleTicks: number;
  predictedTicks: number;
  guardedTicks: number;
  /** center のとき、面に当たっている軸を見つけた tick の数 */
  contactTicks: number;
  /** ジャンプの入力を止めていた tick の数と、そのうちジャンプのボタンが押されていると読めた tick の数 */
  jumpLockedTicks: number;
  jumpButtonTicks: number;
  lastRawPosition: Vector3 | null;
  /** くっついた直後の記録（記録しないときは null） */
  trace: TraceTick[] | null;
  tracePosition: Vector3 | null;
}

const sessions = new Map<string, MagnetStickSession>();

function contactLabel(contactDir: Vector3): string {
  if (contactDir.x !== 0) return contactDir.x > 0 ? "wall+x" : "wall-x";
  if (contactDir.z !== 0) return contactDir.z > 0 ? "wall+z" : "wall-z";
  return contactDir.y > 0 ? "ceiling" : "floor";
}

function readMedium(player: Player): PlayerMedium {
  let slowFalling = false;
  try {
    slowFalling = player.getEffect("slow_falling") !== undefined;
  } catch {
    // 効果を取得できない場合は無いものとして扱う
  }
  return { inWater: player.isInWater, slowFalling };
}

/**
 * center の目標：胸の高さをブロックの中心に合わせる点（ブロックの中にあり、届かない）。
 */
export function calculateMagnetCenterTarget(anchor: Vector3): Vector3 {
  return {
    x: anchor.x,
    y: anchor.y - PLAYER_CHEST_HEIGHT_OFFSET,
    z: anchor.z,
  };
}

/**
 * 吸着を始めます（くっついた tick に呼ぶ）。誤差の基準の点を返します（吸着をやめる判定に使う）。
 */
export function startMagnetStick(
  player: Player,
  mode: MagnetStickMode,
  anchor: Vector3,
  contactDir: Vector3,
): Vector3 {
  const target = calculateMagnetFixedStickLocation(anchor, contactDir);
  sessions.set(player.id, {
    mode,
    contactLabel: contactLabel(contactDir),
    target,
    controlTarget: calculateMagnetCenterTarget(anchor),
    controller: mode === "center" ? new HoldController() : null,
    brakeNext: true,
    // 床も含めて、面へ向かう速度は打ち消さない（地面が止める）。床で打ち消すと、着地の tick に読めた
    // 下向きの速度（−0.42 など）の分だけ浮き上がり、空中の摩擦になって横の速度も残った
    keepToward: { ...contactDir },
    errors: [],
    ticks: 0,
    staleTicks: 0,
    predictedTicks: 0,
    guardedTicks: 0,
    contactTicks: 0,
    jumpLockedTicks: 0,
    jumpButtonTicks: 0,
    lastRawPosition: null,
    trace: mode === "center" && magnetSettleSettings.report ? [] : null,
    tracePosition: null,
  });
  return target;
}

function recordSample(session: MagnetStickSession, player: Player): void {
  const p = player.location;
  session.ticks++;
  if (
    session.lastRawPosition &&
    p.x === session.lastRawPosition.x &&
    p.y === session.lastRawPosition.y &&
    p.z === session.lastRawPosition.z
  ) {
    session.staleTicks++;
  }
  session.lastRawPosition = { x: p.x, y: p.y, z: p.z };
  if (session.errors.length < MAX_SAMPLES) {
    session.errors.push({
      x: session.target.x - p.x,
      y: session.target.y - p.y,
      z: session.target.z - p.z,
    });
  }
}

/**
 * legacy の吸着中に毎 tick 呼び、誤差を記録します（インパルスは今までどおり別に計算する）。
 */
export function recordLegacyMagnetStick(player: Player): void {
  const session = sessions.get(player.id);
  if (!session || session.mode !== "legacy") return;
  recordSample(session, player);
}

/**
 * center の吸着中に毎 tick 呼び、加えるインパルスを返します。
 */
export function updateMagnetHold(player: Player): Vector3 {
  const session = sessions.get(player.id);
  if (!session?.controller) return { x: 0, y: 0, z: 0 };
  recordSample(session, player);
  const result = session.controller.update({
    position: player.location,
    velocity: player.getVelocity(),
    target: session.controlTarget,
    medium: readMedium(player),
    onGround: player.isOnGround,
    brake: session.brakeNext,
    keepToward: session.keepToward,
    contactError: MAGNET_CENTER_CONTACT_ERROR,
  });
  if (result.contact) session.contactTicks++;
  session.brakeNext = false;
  if (result.predicted) session.predictedTicks++;
  if (result.guarded) session.guardedTicks++;
  recordTrace(session, player, result.impulse, result.predicted, result.contact);
  return result.impulse;
}

function recordTrace(
  session: MagnetStickSession,
  player: Player,
  impulse: Vector3,
  predicted: boolean,
  contact: boolean,
): void {
  if (!session.trace) return;
  const p = player.location;
  const v = player.getVelocity();
  const last = session.tracePosition;
  session.trace.push({
    onGround: player.isOnGround,
    velocity: { x: v.x, y: v.y, z: v.z },
    moved: last ? { x: p.x - last.x, y: p.y - last.y, z: p.z - last.z } : null,
    impulse: { x: impulse.x, y: impulse.y, z: impulse.z },
    predicted,
    contact,
  });
  session.tracePosition = { x: p.x, y: p.y, z: p.z };
  if (session.trace.length >= TRACE_TICKS) sendTrace(session, player, "");
}

/** cm（ブロック/tick なら cm/tick）の整数で、x/y/z を / でつなぐ */
function traceVector(v: Vector3 | null): string {
  if (!v) return "-";
  const f = (n: number) => {
    const r = Math.round(n * 100);
    return `${r >= 0 ? "+" : ""}${r}`;
  };
  return `${f(v.x)}/${f(v.y)}/${f(v.z)}`;
}

function sendTrace(session: MagnetStickSession, player: Player, reason: string): void {
  const trace = session.trace;
  session.trace = null;
  if (!trace || trace.length === 0) return;
  const parts = [
    session.contactLabel,
    ...trace.map((t, i) => {
      const flags = `${t.onGround ? "g" : "a"}${t.predicted ? "p" : ""}${t.contact ? "c" : ""}`;
      return `t${i} ${flags} v${traceVector(t.velocity)} d${traceVector(t.moved)} i${traceVector(t.impulse)}`;
    }),
  ];
  if (reason) parts.push(reason);
  try {
    player.sendMessage(`§e[${TRACE_TAG}] C§f, ${parts.join(", ")}`);
  } catch {
    // プレイヤーが退出した場合などは無視する
  }
}

function cm(n: number): string {
  return (n * 100).toFixed(1);
}

function signedCm(n: number): string {
  const v = n * 100;
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
}

function axisPart(name: string, a: AxisStats, maxAbs: number): string {
  return `${name} m${signedCm(a.mean)} s${cm(a.std)} pp${cm(a.peakToPeak)} mx${cm(maxAbs)}`;
}

function formatReport(session: MagnetStickSession, reason: string): string {
  const errs = session.errors;
  const dist = (e: Vector3) => Math.hypot(e.x, e.y, e.z);
  const settleIndex = errs.findIndex(
    (e) => dist(e) < MAGNET_HOLD_SETTLE_DISTANCE,
  );
  const from =
    settleIndex >= 0 && settleIndex + MAGNET_HOLD_SETTLE_MARGIN_TICKS < errs.length
      ? settleIndex + MAGNET_HOLD_SETTLE_MARGIN_TICKS
      : Math.floor(errs.length / 2);
  const used = errs.slice(from);
  const maxAbs = (values: number[]) =>
    values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const ex = used.map((e) => e.x);
  const ey = used.map((e) => e.y);
  const ez = used.map((e) => e.z);
  const all = errs.reduce((m, e) => Math.max(m, dist(e)), 0);
  const head = [
    `[${REPORT_TAG}] ${session.mode === "center" ? "C" : "L"}`,
    session.contactLabel,
    `${session.ticks}t`,
    `st${session.staleTicks}`,
  ];
  if (session.mode === "center") {
    head.push(
      `pr${session.predictedTicks}`,
      `gd${session.guardedTicks}`,
      `ct${session.contactTicks}`,
      `jl${session.jumpButtonTicks}/${session.jumpLockedTicks}`,
    );
  }
  head.push(
    settleIndex >= 0 ? `set t${settleIndex}` : "set -",
    axisPart("x", axisStats(ex), maxAbs(ex)),
    axisPart("y", axisStats(ey), maxAbs(ey)),
    axisPart("z", axisStats(ez), maxAbs(ez)),
    `all${cm(all)}`,
    reason,
  );
  return `§e${head[0]}§f, ${head.slice(1).join(", ")}`;
}

/**
 * 吸着を終えます。report が true で十分長く吸着していたら、誤差をチャットに 1 行出します。
 */
export function endMagnetStick(player: Player, reason: string): void {
  const session = sessions.get(player.id);
  if (!session) return;
  sessions.delete(player.id);
  sendTrace(session, player, reason);
  if (
    magnetStickSettings.report &&
    reason === "release" &&
    session.jumpLockedTicks > 0 &&
    session.jumpButtonTicks === 0
  ) {
    // ジャンプを止めると、ボタンも押していないと読めてしまい、吸引が切れて外れた可能性がある
    try {
      player.sendMessage(
        `§e[${REPORT_TAG}]§f ジャンプを止めていた ${session.jumpLockedTicks} tick の間、ジャンプのボタンが一度も読めずに外れました`,
      );
    } catch {}
  }
  if (!magnetStickSettings.report || session.ticks < MIN_REPORT_TICKS) return;
  try {
    player.sendMessage(formatReport(session, reason));
  } catch {
    // プレイヤーが退出した場合などは無視する
  }
}

/**
 * 吸着中、ジャンプの入力を止めている tick に呼び、ジャンプのボタンが押されていると読めたかを記録します。
 */
export function recordMagnetJumpLock(player: Player, buttonPressed: boolean): void {
  const session = sessions.get(player.id);
  if (!session) return;
  session.jumpLockedTicks++;
  if (buttonPressed) session.jumpButtonTicks++;
}

export function hasMagnetStickSession(player: Player): boolean {
  return sessions.has(player.id);
}
