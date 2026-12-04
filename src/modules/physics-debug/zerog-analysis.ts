import type { Vector3 } from "@minecraft/server";

/**
 * zerog の計測の集計（純粋関数。@minecraft/server を読み込まないので、計測なしで試せる）。
 *
 * 各パターンは、最初の tick に速度を v0 にし、その後は「v0 のまま進む」と予測したインパルス
 * （無重力部分 + 抗力で減る分）を毎 tick 同じだけ加える（読んだ速度で補正しない＝開ループ）。
 * モデルが合っていれば速度は v0 のまま。1 tick に ε ずれると、軸の抗力 d で
 *   v_k − v0 = d^k·(v_1 − v0) + ε·(1 − d^k) / (1 − d)
 * になり、v0 + ε / (1 − d) に落ち着く。最初と最後の区間の速さからこの式で ε を求める。
 * 読んだ速度（v）と、位置の変化（p：その tick に動いた量）のそれぞれで出す。
 */

export type Axis = "x" | "y" | "z";
export const AXES: Axis[] = ["x", "y", "z"];

export interface ZeroGRecord {
  location: Vector3;
  velocity: Vector3;
  onGround: boolean;
  stale: boolean;
}

export interface AxisResult {
  /** 読んだ速度から求めた 1 tick の残り（正で + 向きに多い） */
  epsV: number;
  /** 位置の変化から求めた 1 tick の残り */
  epsP: number;
  /** 最後の区間の、読んだ速度 − v0 */
  devV: number;
  /** 最後の区間の、位置の変化 − v0 */
  devP: number;
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, v) => a + v, 0) / values.length;
}

/**
 * 最初の区間のずれ a と、n tick 後の区間のずれ b から、1 tick の残り ε を求めます（抗力 d）。
 */
export function estimateResidual(a: number, b: number, n: number, drag: number): number {
  if (drag <= 0) return b;
  const dn = drag ** n;
  if (Math.abs(1 - dn) < 1e-9) return (b - a) / n;
  return ((b - dn * a) * (1 - drag)) / (1 - dn);
}

/**
 * パターン 1 回分の記録から、軸ごとの残りを求めます。
 * records[0] は速度を v0 にした tick（その tick の読みは前の状態）。records[1] から数える。
 * 区間の長さ span に足りなければ null。
 */
export function analyzeZeroG(
  records: ZeroGRecord[],
  v0: Vector3,
  drag: Vector3,
  span: number,
): Record<Axis, AxisResult> | null {
  const r = records.slice(1);
  if (r.length < span * 2 + 1) return null;
  const n = r.length - span;
  const result = {} as Record<Axis, AxisResult>;
  for (const axis of AXES) {
    const dv = r.map((rec) => rec.velocity[axis] - v0[axis]);
    // 位置の変化 = その tick の新しい速度で動いた量
    const dp = r.map((rec, i) => rec.location[axis] - (i === 0 ? records[0] : r[i - 1]).location[axis] - v0[axis]);
    const a = (values: number[]) => mean(values.slice(0, span));
    const b = (values: number[]) => mean(values.slice(n, n + span));
    result[axis] = {
      epsV: estimateResidual(a(dv), b(dv), n, drag[axis]),
      epsP: estimateResidual(a(dp), b(dp), n, drag[axis]),
      devV: b(dv),
      devP: b(dp),
    };
  }
  return result;
}
