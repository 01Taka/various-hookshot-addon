import { Player, Vector3 } from "@minecraft/server";
import { MagnetStickEvent, magnetStickProbe } from "../hookshot/hooks/magnet";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";
import { contactLabel } from "./magstick-report";

/**
 * マグネットの吸着で、くっついてから固定されるまで（目標の近くに来てから止まるまでのブレ）の計測（magsettle の report）。
 * マグネットが magnetStickProbe で流す値を受け取るだけで、マグネットの動きには関わらない。
 * どの方式（center・legacy）でも、くっついた tick から同じ基準で測る。
 *
 * 基準の点は今までの固定位置（面に触れる位置。くっついた tick の接触面で計算）。
 * - set：基準から SETTLE_LOCK_DISTANCE（10 cm）以内に初めて入った tick
 * - lock：SETTLE_LOCK_TICKS（10）tick 続けて 10 cm 以内にいた区間の、最初の tick（固定された tick）
 *   （ラグによる縦の揺れ ±7 cm 前後があるので、5 cm・20 tick ではほとんど固定と判定できなかった）
 * lock が決まったとき（または吸着が終わったとき）に、1 行チャットに出す。
 *
 * くっついた直後の記録（MagTrace、center のみ）：最初の TRACE_TICKS tick の接地・読み取った速度・
 * 前の tick からの位置の変化・加えたインパルスを 1 行チャットに出す（地面で読み取った速度が実際の動きと
 * 合っているか、最初の tick の brake で弾かれていないかを見るため）。
 */

const TAG = "MagSettle";
const TRACE_TAG = "MagTrace";
/** 基準からこの距離以内を「入った」とする (blocks)。ラグの縦の揺れ（±7 cm 前後）より大きくする */
const SETTLE_LOCK_DISTANCE = 0.1;
/** SETTLE_LOCK_DISTANCE 以内にこの tick 数続けていたら、固定されたとみなす */
const SETTLE_LOCK_TICKS = 10;
/** くっついてからこの tick 数たっても固定されなければ、打ち切って出す */
const SETTLE_MAX_TICKS = 200;
/** くっついた直後に記録する tick 数 */
const TRACE_TICKS = 6;

/** 速度の向きの変化として数える、各軸の速さの下限 (blocks/tick) */
const FLIP_MIN_SPEED = 0.01;

interface SettleSession {
  modeLetter: string;
  label: string;
  contactDir: Vector3;
  target: Vector3;
  /** くっついた tick の目標との差（基準 − 位置） */
  e0: Vector3 | null;
  d0: number;
  v0: Vector3;
  tick: number;
  setTick: number | null;
  /** 10 cm 以内に続けている tick 数と、その始まりの tick */
  insideRun: number;
  insideStart: number;
  /** set の後、10 cm の外へ出た回数 */
  exits: number;
  wasInside: boolean;
  /** set の後の最大の距離 */
  overAfterSet: number;
  /** 軸ごとの行きすぎ（基準を最初の差と反対側へ越えた最大の量） */
  overshoot: Vector3;
  /** 軸ごとの、速度の向きが変わった回数 */
  flips: { x: number; y: number; z: number };
  lastSign: { x: number; y: number; z: number };
  path: number;
  lastPos: Vector3 | null;
  done: boolean;
}

const sessions = new Map<string, SettleSession>();

/** くっついた tick */
function startSettle(player: Player, modeLetter: string, fixedLocation: Vector3, contactDir: Vector3, v: Vector3): void {
  sessions.set(player.id, {
    modeLetter,
    label: contactLabel(contactDir),
    contactDir,
    target: fixedLocation,
    e0: null,
    d0: 0,
    v0: v,
    tick: 0,
    setTick: null,
    insideRun: 0,
    insideStart: 0,
    exits: 0,
    wasInside: false,
    overAfterSet: 0,
    overshoot: { x: 0, y: 0, z: 0 },
    flips: { x: 0, y: 0, z: 0 },
    lastSign: { x: 0, y: 0, z: 0 },
    path: 0,
    lastPos: null,
    done: false,
  });
}

/** 吸着中の毎 tick（くっついた tick を含む） */
function recordSettle(player: Player, p: Vector3, v: Vector3): void {
  const s = sessions.get(player.id);
  if (!s || s.done) return;
  const e = { x: s.target.x - p.x, y: s.target.y - p.y, z: s.target.z - p.z };
  const dist = Math.hypot(e.x, e.y, e.z);
  if (!s.e0) {
    s.e0 = e;
    s.d0 = dist;
  }
  const e0 = s.e0;
  for (const axis of ["x", "y", "z"] as const) {
    // 最初の差と反対の符号になった分が行きすぎ（最初から 1 cm 未満の軸は、離れた量）
    const over =
      Math.abs(e0[axis]) < 0.01 ? Math.abs(e[axis]) : -Math.sign(e0[axis]) * e[axis];
    if (over > s.overshoot[axis]) s.overshoot[axis] = over;
    if (Math.abs(v[axis]) > FLIP_MIN_SPEED) {
      const sign = Math.sign(v[axis]);
      if (s.lastSign[axis] !== 0 && sign !== s.lastSign[axis]) s.flips[axis]++;
      s.lastSign[axis] = sign;
    }
  }
  if (s.lastPos) {
    s.path += Math.hypot(p.x - s.lastPos.x, p.y - s.lastPos.y, p.z - s.lastPos.z);
  }
  s.lastPos = { x: p.x, y: p.y, z: p.z };

  const inside = dist < SETTLE_LOCK_DISTANCE;
  if (inside && s.setTick === null) s.setTick = s.tick;
  if (s.setTick !== null) {
    if (!inside && s.wasInside) s.exits++;
    if (dist > s.overAfterSet) s.overAfterSet = dist;
  }
  if (inside) {
    if (s.insideRun === 0) s.insideStart = s.tick;
    s.insideRun++;
  } else {
    s.insideRun = 0;
  }
  s.wasInside = inside;
  s.tick++;

  if (s.insideRun >= SETTLE_LOCK_TICKS) {
    report(player, s, `lock t${s.insideStart}`, "");
  } else if (s.tick >= SETTLE_MAX_TICKS) {
    report(player, s, "lock -", "timeout");
  }
}

/** 吸着が終わったとき（固定される前に終わったら、その時点までを出す） */
function endSettle(player: Player, reason: string): void {
  const s = sessions.get(player.id);
  sessions.delete(player.id);
  if (!s || s.done || s.tick === 0) return;
  report(player, s, "lock -", reason);
}

function cm(n: number): string {
  return (n * 100).toFixed(1);
}

function report(player: Player, s: SettleSession, lock: string, reason: string): void {
  s.done = true;
  const n = s.contactDir;
  const vn = s.v0.x * n.x + s.v0.y * n.y + s.v0.z * n.z;
  const vt = Math.hypot(s.v0.x - vn * n.x, s.v0.y - vn * n.y, s.v0.z - vn * n.z);
  const parts = [
    s.label,
    `d0 ${cm(s.d0)}`,
    `vn ${vn.toFixed(2)}`,
    `vt ${vt.toFixed(2)}`,
    s.setTick === null ? "set -" : `set t${s.setTick}`,
    lock,
    `rx${s.exits}`,
    `ov ${cm(s.overAfterSet)}`,
    `os x${cm(s.overshoot.x)} y${cm(s.overshoot.y)} z${cm(s.overshoot.z)}`,
    `fl x${s.flips.x} y${s.flips.y} z${s.flips.z}`,
    `path ${cm(s.path)}`,
  ];
  if (reason) parts.push(reason);
  try {
    player.sendMessage(`${CHAT_HEAD}[${TAG}] ${s.modeLetter}${CHAT_BODY}, ${parts.join(", ")}`);
  } catch {
    // プレイヤーが退出した場合などは無視する
  }
}

// ---- MagTrace ----

interface TraceTick {
  onGround: boolean;
  velocity: Vector3;
  /** 前の tick からの位置の変化（最初の tick は null） */
  moved: Vector3 | null;
  impulse: Vector3;
  predicted: boolean;
  contact: boolean;
}

interface TraceSession {
  label: string;
  ticks: TraceTick[];
  lastPosition: Vector3 | null;
}

const traces = new Map<string, TraceSession>();

/** cm（ブロック/tick なら cm/tick）の整数で、x/y/z を / でつなぐ */
function traceVector(v: Vector3 | null): string {
  if (!v) return "-";
  const f = (n: number) => {
    const r = Math.round(n * 100);
    return `${r >= 0 ? "+" : ""}${r}`;
  };
  return `${f(v.x)}/${f(v.y)}/${f(v.z)}`;
}

function sendTrace(player: Player, reason: string): void {
  const trace = traces.get(player.id);
  traces.delete(player.id);
  if (!trace || trace.ticks.length === 0) return;
  const parts = [
    trace.label,
    ...trace.ticks.map((t, i) => {
      const flags = `${t.onGround ? "g" : "a"}${t.predicted ? "p" : ""}${t.contact ? "c" : ""}`;
      return `t${i} ${flags} v${traceVector(t.velocity)} d${traceVector(t.moved)} i${traceVector(t.impulse)}`;
    }),
  ];
  if (reason) parts.push(reason);
  try {
    player.sendMessage(`${CHAT_HEAD}[${TRACE_TAG}] C${CHAT_BODY}, ${parts.join(", ")}`);
  } catch {
    // プレイヤーが退出した場合などは無視する
  }
}

// ---- 受け取り ----

let unsubscribe: (() => void) | null = null;

/** 報告を出すか。出さないときは値を受け取らない */
export function isMagSettleReportOn(): boolean {
  return unsubscribe !== null;
}

export function setMagSettleReport(on: boolean): void {
  if (on && !unsubscribe) {
    unsubscribe = magnetStickProbe.subscribe(onEvent);
  } else if (!on && unsubscribe) {
    unsubscribe();
    unsubscribe = null;
    sessions.clear();
    traces.clear();
  }
}

function onEvent(event: MagnetStickEvent): void {
  const player = event.player;
  switch (event.kind) {
    case "start":
      startSettle(player, event.mode === "center" ? "C" : "L", event.fixedLocation, event.contactDir, event.velocity);
      if (event.mode === "center") {
        traces.set(player.id, { label: contactLabel(event.contactDir), ticks: [], lastPosition: null });
      } else {
        traces.delete(player.id);
      }
      return;
    case "stuck":
      recordSettle(player, event.location, event.velocity);
      return;
    case "sample": {
      const trace = traces.get(player.id);
      if (!trace || !event.hold) return;
      const p = event.location;
      const last = trace.lastPosition;
      trace.ticks.push({
        onGround: event.onGround,
        velocity: event.velocity,
        moved: last ? { x: p.x - last.x, y: p.y - last.y, z: p.z - last.z } : null,
        impulse: event.hold.impulse,
        predicted: event.hold.predicted,
        contact: event.hold.contact,
      });
      trace.lastPosition = p;
      if (trace.ticks.length >= TRACE_TICKS) sendTrace(player, "");
      return;
    }
    case "end":
      sendTrace(player, event.reason);
      endSettle(player, event.reason);
      return;
    case "jumpLock":
      return;
  }
}
