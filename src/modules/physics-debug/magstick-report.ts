import { Player, Vector3 } from "@minecraft/server";
import {
  MagnetStickEvent,
  MagnetStickMode,
  magnetStickProbe,
} from "../hookshot/hooks/magnet";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";
import { AxisStats, axisStats } from "./jitter-stats";

/**
 * マグネットの吸着中の誤差の計測（magstick の report）。
 * マグネットが magnetStickProbe で流す値を受け取るだけで、マグネットの動きには関わらない。
 *
 * 吸着が終わったときに、目標からの誤差を 1 行チャットに出す。誤差の基準は、今までの固定位置
 * （面に触れる位置。くっついた tick の接触面で計算）。目標に SETTLE_DISTANCE 以内に入ってから
 * SETTLE_MARGIN_TICKS 後からを統計に使う（入らなければ後半）。
 */

const TAG = "MagStick";
/** 目標に入ったとみなす距離 (blocks) */
const SETTLE_DISTANCE = 0.05;
/** 目標に入ってから統計に使い始めるまでの tick 数 */
const SETTLE_MARGIN_TICKS = 20;
/** 記録する最大 tick 数（約 5 分） */
const MAX_SAMPLES = 6000;
/** これより短い吸着は報告しない */
const MIN_REPORT_TICKS = 20;

interface StickSession {
  mode: MagnetStickMode;
  contactLabel: string;
  target: Vector3;
  /** 目標 − 位置（blocks） */
  errors: Vector3[];
  ticks: number;
  staleTicks: number;
  predictedTicks: number;
  guardedTicks: number;
  contactTicks: number;
  jumpLockedTicks: number;
  jumpButtonTicks: number;
  lastRawPosition: Vector3 | null;
}

const sessions = new Map<string, StickSession>();
let unsubscribe: (() => void) | null = null;

export function contactLabel(contactDir: Vector3): string {
  if (contactDir.x !== 0) return contactDir.x > 0 ? "wall+x" : "wall-x";
  if (contactDir.z !== 0) return contactDir.z > 0 ? "wall+z" : "wall-z";
  return contactDir.y > 0 ? "ceiling" : "floor";
}

/** 誤差の報告を出すか。出さないときは値を受け取らない */
export function isMagStickReportOn(): boolean {
  return unsubscribe !== null;
}

export function setMagStickReport(on: boolean): void {
  if (on && !unsubscribe) {
    unsubscribe = magnetStickProbe.subscribe(onEvent);
  } else if (!on && unsubscribe) {
    unsubscribe();
    unsubscribe = null;
    sessions.clear();
  }
}

function onEvent(event: MagnetStickEvent): void {
  const player = event.player;
  switch (event.kind) {
    case "start":
      sessions.set(player.id, {
        mode: event.mode,
        contactLabel: contactLabel(event.contactDir),
        target: event.fixedLocation,
        errors: [],
        ticks: 0,
        staleTicks: 0,
        predictedTicks: 0,
        guardedTicks: 0,
        contactTicks: 0,
        jumpLockedTicks: 0,
        jumpButtonTicks: 0,
        lastRawPosition: null,
      });
      return;
    case "sample": {
      const s = sessions.get(player.id);
      if (!s) return;
      const p = event.location;
      s.ticks++;
      const last = s.lastRawPosition;
      if (last && p.x === last.x && p.y === last.y && p.z === last.z) s.staleTicks++;
      s.lastRawPosition = p;
      if (s.errors.length < MAX_SAMPLES) {
        s.errors.push({ x: s.target.x - p.x, y: s.target.y - p.y, z: s.target.z - p.z });
      }
      if (event.hold) {
        if (event.hold.predicted) s.predictedTicks++;
        if (event.hold.guarded) s.guardedTicks++;
        if (event.hold.contact) s.contactTicks++;
      }
      return;
    }
    case "jumpLock": {
      const s = sessions.get(player.id);
      if (!s) return;
      s.jumpLockedTicks++;
      if (event.buttonPressed) s.jumpButtonTicks++;
      return;
    }
    case "end": {
      const s = sessions.get(player.id);
      sessions.delete(player.id);
      if (s) report(player, s, event.reason);
      return;
    }
    case "stuck":
      return;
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

function report(player: Player, s: StickSession, reason: string): void {
  try {
    if (reason === "release" && s.jumpLockedTicks > 0 && s.jumpButtonTicks === 0) {
      // ジャンプを止めると、ボタンも押していないと読めてしまい、吸引が切れて外れた可能性がある
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}]${CHAT_BODY} ジャンプを止めていた ${s.jumpLockedTicks} tick の間、ジャンプのボタンが一度も読めずに外れました`,
      );
    }
    if (s.ticks < MIN_REPORT_TICKS) return;
    player.sendMessage(formatReport(s, reason));
  } catch {
    // プレイヤーが退出した場合などは無視する
  }
}

function formatReport(s: StickSession, reason: string): string {
  const errs = s.errors;
  const dist = (e: Vector3) => Math.hypot(e.x, e.y, e.z);
  const settleIndex = errs.findIndex((e) => dist(e) < SETTLE_DISTANCE);
  const from =
    settleIndex >= 0 && settleIndex + SETTLE_MARGIN_TICKS < errs.length
      ? settleIndex + SETTLE_MARGIN_TICKS
      : Math.floor(errs.length / 2);
  const used = errs.slice(from);
  const maxAbs = (values: number[]) => values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const ex = used.map((e) => e.x);
  const ey = used.map((e) => e.y);
  const ez = used.map((e) => e.z);
  const all = errs.reduce((m, e) => Math.max(m, dist(e)), 0);
  const parts = [s.contactLabel, `${s.ticks}t`, `st${s.staleTicks}`];
  if (s.mode === "center") {
    parts.push(
      `pr${s.predictedTicks}`,
      `gd${s.guardedTicks}`,
      `ct${s.contactTicks}`,
      `jl${s.jumpButtonTicks}/${s.jumpLockedTicks}`,
    );
  }
  parts.push(
    settleIndex >= 0 ? `set t${settleIndex}` : "set -",
    axisPart("x", axisStats(ex), maxAbs(ex)),
    axisPart("y", axisStats(ey), maxAbs(ey)),
    axisPart("z", axisStats(ez), maxAbs(ez)),
    `all${cm(all)}`,
    reason,
  );
  return `${CHAT_HEAD}[${TAG}] ${s.mode === "center" ? "C" : "L"}${CHAT_BODY}, ${parts.join(", ")}`;
}
