import type { Vector3 } from "@minecraft/server";
import type { MotionTestRecord } from "./harness";

/** motiontest の集計の道具 */

export type Axis = "x" | "y" | "z";
export const AXES: Axis[] = ["x", "y", "z"];

export function sub(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
export function addV(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}
export function scaleV(a: Vector3, k: number): Vector3 {
  return { x: a.x * k, y: a.y * k, z: a.z * k };
}
export function dotV(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
export function len(a: Vector3): number {
  return Math.hypot(a.x, a.y, a.z);
}
export function norm(a: Vector3): Vector3 {
  const l = len(a);
  return l > 0 ? scaleV(a, 1 / l) : { x: 0, y: 0, z: 0 };
}
export function isZeroV(a: Vector3, eps = 0): boolean {
  return Math.abs(a.x) <= eps && Math.abs(a.y) <= eps && Math.abs(a.z) <= eps;
}

export interface Stats {
  n: number;
  mean: number;
  sd: number;
  /** 絶対値の最大 */
  maxAbs: number;
  max: number;
  min: number;
}

export function stats(values: number[]): Stats {
  const n = values.length;
  if (n === 0) return { n: 0, mean: NaN, sd: NaN, maxAbs: NaN, max: NaN, min: NaN };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n);
  return {
    n,
    mean,
    sd,
    maxAbs: Math.max(...values.map(Math.abs)),
    max: Math.max(...values),
    min: Math.min(...values),
  };
}

/** ×1000、小数 1 桁、符号付き（NaN は "-"） */
export function m(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return "-";
  const v = n * 1000;
  return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}`;
}

/** そのまま、小数 digits 桁 */
export function f(n: number, digits = 3): string {
  return Number.isFinite(n) ? n.toFixed(digits) : "-";
}

export function pct(a: number, b: number): string {
  return b > 0 ? `${Math.round((a / b) * 100)}%` : "-";
}

export interface Residual {
  /** 実測した tick の番号 */
  i: number;
  /** 実測 − 予測（予測は前の tick の next） */
  r: Vector3;
}

/**
 * 予測と実測の差。i の読み取りと i−1 の読み取りがどちらも古くない tick だけ。
 */
export function residuals(records: MotionTestRecord[]): Residual[] {
  const out: Residual[] = [];
  for (let i = 1; i < records.length; i++) {
    const prev = records[i - 1];
    const cur = records[i];
    if (cur.stale || prev.stale) continue;
    out.push({ i, r: sub(cur.velocity, prev.next) });
  }
  return out;
}

/** 予測と実測の差を軸ごとに集計 */
export function residualStats(records: MotionTestRecord[], filter?: (i: number) => boolean): Record<Axis, Stats> {
  const list = residuals(records).filter((r) => !filter || filter(r.i));
  return {
    x: stats(list.map((r) => r.r.x)),
    y: stats(list.map((r) => r.r.y)),
    z: stats(list.map((r) => r.r.z)),
  };
}

export function staleCount(records: MotionTestRecord[]): number {
  return records.filter((r) => r.stale).length;
}

/** 予測と実測の差を 1 行に（平均 ±標準偏差、最大） */
export function residualLine(s: Record<Axis, Stats>): string {
  return AXES.map((a) => `${a} ${m(s[a].mean)}±${m(s[a].sd).replace("+", "")}`).join(" ") +
    ` 最大 ${m(Math.max(s.x.maxAbs, s.y.maxAbs, s.z.maxAbs)).replace("+", "")}`;
}

/** 最小二乗の傾き（y = a + b·x） */
export function linearFit(xs: number[], ys: number[]): { slope: number; intercept: number } {
  const n = xs.length;
  if (n < 2) return { slope: NaN, intercept: NaN };
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) * (xs[i] - mx);
  }
  const slope = den > 0 ? num / den : NaN;
  return { slope, intercept: my - slope * mx };
}

/** 符号が続けて反転した回数（|値| が eps 以下は数えない） */
export function signFlips(values: number[], eps: number): number {
  let flips = 0;
  let lastSign = 0;
  for (const v of values) {
    if (Math.abs(v) <= eps) continue;
    const s = Math.sign(v);
    if (lastSign !== 0 && s !== lastSign) flips++;
    lastSign = s;
  }
  return flips;
}

/** 二乗平均 */
export function rms(values: number[]): number {
  if (values.length === 0) return NaN;
  return Math.sqrt(values.reduce((a, b) => a + b * b, 0) / values.length);
}

export function mediumLabel(r: MotionTestRecord): string {
  const md = r.medium;
  const parts = [md.surrounding ?? (md.inWater ? "water" : "air")];
  if (r.onGround) parts.push("ground");
  return parts.join("+");
}
