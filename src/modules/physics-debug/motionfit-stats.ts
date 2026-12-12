import type { Vector3 } from "@minecraft/server";
import type { MotionSituation, PlayerMedium } from "../../core";

/**
 * motionfit の集計（純粋関数）：MotionSystem が「次の tick はこの速度になる」と見込んだ値と、実際に読めた速度のずれを、
 * 状態（状況・効果・水中の入力・介入したか）ごとにまとめる。
 * ずれ r = 実際 − 見込み を r = a + bI·I + bV·v（縦）で近似すると、どこがずれているかが分かる：
 * - r が一定（a ≠ 0、傾き 0）：縦の offset（重力・浮遊・入力の量）がずれている
 * - r が I に比例：インパルスの効きがずれている（効き = 1 + bI）
 * - r が v に比例：抗力がずれている（抗力 = モデル + bV）
 * solver が介入していると、I は v でほぼ決まる（I ≈ 定数 + 係数·v）ので、bI と bV は分けられない。
 * そのときは傾きを出さず「区別できない」とする（2026-12-12 の初めの計測で、別々の 1 次近似の傾きが見かけだけ大きく出た）。
 */

export interface FitSample {
  /** 見込んだ次の速度 */
  expected: Vector3;
  /** 実際に読めた次の速度 */
  actual: Vector3;
  /** その tick に加えたインパルス（介入しなければ 0） */
  impulse: Vector3;
  /** その tick の初めの速度 */
  velocity: Vector3;
  key: string;
}

/** 状態の名前（グループ分けに使う） */
export function fitKey(
  situation: MotionSituation,
  medium: PlayerMedium,
  intervened: boolean,
): string {
  const parts: string[] = [situation];
  const lev = medium.levitation ?? 0;
  if (lev > 0) parts.push(`lev${lev}${medium.effectSource?.levitation === "system" ? "s" : "e"}`);
  if (medium.slowFalling) parts.push(`slow${medium.effectSource?.slowFalling === "system" ? "s" : "e"}`);
  if (medium.verticalInput) parts.push(medium.verticalInput === "up" ? "jump" : "sneak");
  parts.push(intervened ? "I" : "-");
  return parts.join(" ");
}

interface Sums {
  n: number;
  r: Vector3;
  r2: Vector3;
  i: number;
  i2: number;
  ir: number;
  v: number;
  v2: number;
  vr: number;
  iv: number;
}

function zeroSums(): Sums {
  return {
    n: 0,
    r: { x: 0, y: 0, z: 0 },
    r2: { x: 0, y: 0, z: 0 },
    i: 0,
    i2: 0,
    ir: 0,
    v: 0,
    v2: 0,
    vr: 0,
    iv: 0,
  };
}

export class FitStats {
  private readonly groups = new Map<string, Sums>();

  add(s: FitSample): void {
    let g = this.groups.get(s.key);
    if (!g) {
      g = zeroSums();
      this.groups.set(s.key, g);
    }
    const r = {
      x: s.actual.x - s.expected.x,
      y: s.actual.y - s.expected.y,
      z: s.actual.z - s.expected.z,
    };
    if (![r.x, r.y, r.z, s.impulse.y, s.velocity.y].every(Number.isFinite)) return;
    g.n++;
    for (const k of ["x", "y", "z"] as const) {
      g.r[k] += r[k];
      g.r2[k] += r[k] * r[k];
    }
    g.i += s.impulse.y;
    g.i2 += s.impulse.y * s.impulse.y;
    g.ir += s.impulse.y * r.y;
    g.v += s.velocity.y;
    g.v2 += s.velocity.y * s.velocity.y;
    g.vr += s.velocity.y * r.y;
    g.iv += s.impulse.y * s.velocity.y;
  }

  get size(): number {
    let n = 0;
    for (const g of this.groups.values()) n += g.n;
    return n;
  }

  /** グループごとの結果（サンプルの多い順） */
  summarize(): FitGroupSummary[] {
    const out: FitGroupSummary[] = [];
    for (const [key, g] of this.groups) {
      if (g.n === 0) continue;
      const mean = (k: "x" | "y" | "z") => g.r[k] / g.n;
      const sd = (k: "x" | "y" | "z") => Math.sqrt(Math.max(0, g.r2[k] / g.n - mean(k) ** 2));
      out.push({
        key,
        n: g.n,
        mean: { x: mean("x"), y: mean("y"), z: mean("z") },
        sd: { x: sd("x"), y: sd("y"), z: sd("z") },
        meanVy: g.v / g.n,
        meanIy: g.i / g.n,
        ...slopes(g),
      });
    }
    return out.sort((a, b) => b.n - a.n);
  }
}

/** I と v の相関の絶対値がこれ以上なら、傾きを分けられないとする */
export const FIT_COLLINEAR_CORRELATION = 0.95;
const MIN_VARIANCE = 1e-8;

/** r.y = a + bI·I + bV·v の傾き。I・v がほぼ一定なら、その傾きは 0 とみなして（入れずに）求める */
function slopes(g: Sums): Pick<FitGroupSummary, "slopeI" | "slopeV" | "collinear"> {
  const n = g.n;
  const mi = g.i / n;
  const mv = g.v / n;
  const mr = g.r.y / n;
  const vi = g.i2 / n - mi * mi;
  const vv = g.v2 / n - mv * mv;
  const civ = g.iv / n - mi * mv;
  const cir = g.ir / n - mi * mr;
  const cvr = g.vr / n - mv * mr;
  const hasI = vi > MIN_VARIANCE;
  const hasV = vv > MIN_VARIANCE;
  if (hasI && hasV) {
    const corr = civ / Math.sqrt(vi * vv);
    if (Math.abs(corr) >= FIT_COLLINEAR_CORRELATION) return { slopeI: null, slopeV: null, collinear: true };
    const det = vi * vv - civ * civ;
    return { slopeI: (cir * vv - cvr * civ) / det, slopeV: (cvr * vi - cir * civ) / det, collinear: false };
  }
  return { slopeI: hasI ? cir / vi : null, slopeV: hasV ? cvr / vv : null, collinear: false };
}

export interface FitGroupSummary {
  key: string;
  n: number;
  /** 実際 − 見込み の平均 */
  mean: Vector3;
  sd: Vector3;
  /** その tick の初めの縦の速度の平均（実際の落ち方の目安） */
  meanVy: number;
  /** 縦のインパルスの平均 */
  meanIy: number;
  /** 縦のずれの、縦のインパルスに対する傾き（null は I がほぼ一定で求められない） */
  slopeI: number | null;
  /** 縦のずれの、縦の速度に対する傾き */
  slopeV: number | null;
  /** I と v がほぼ 1 次の関係にあり、2 つの傾きを分けられない */
  collinear: boolean;
}

const k = (x: number) => (x * 1000).toFixed(1);
const signed = (x: number) => (x >= 0 ? "+" : "") + k(x);

/** 1 グループ 1 行（値は x1000。傾きはそのまま） */
export function formatFitGroup(s: FitGroupSummary): string {
  const sl = (x: number | null) => (x === null ? "-" : (x >= 0 ? "+" : "") + x.toFixed(3));
  return (
    `${s.key} n${s.n} | ry ${signed(s.mean.y)} sd${k(s.sd.y)} rx ${signed(s.mean.x)} rz ${signed(s.mean.z)}` +
    ` | vy ${signed(s.meanVy)} Iy ${signed(s.meanIy)} | ` +
    (s.collinear ? "ry~I・ry~v 区別できない" : `ry~I ${sl(s.slopeI)} ry~v ${sl(s.slopeV)}`)
  );
}
