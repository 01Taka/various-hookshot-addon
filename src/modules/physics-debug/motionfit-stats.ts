import type { Vector3 } from "@minecraft/server";
import type { MotionSituation, PlayerMedium } from "../../core";

/**
 * motionfit の集計（純粋関数）：MotionSystem が「次の tick はこの速度になる」と見込んだ値と、実際に読めた速度のずれを、
 * 状態（状況・効果・水中の入力・介入したか）ごとにまとめる。
 * ずれ r = 実際 − 見込み を、縦のインパルス I と縦の速度 v に対して 1 次で近似すると、どこがずれているかが分かる：
 * - r が一定（a ≠ 0、傾き 0）：縦の offset（重力・浮遊・入力の量）がずれている
 * - r が I に比例：インパルスの効きがずれている（効き = 1 + 傾き）
 * - r が v に比例：抗力がずれている（抗力 = モデル + 傾き）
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
        slopeI: slope(g.n, g.i, g.i2, g.ir, g.r.y),
        slopeV: slope(g.n, g.v, g.v2, g.vr, g.r.y),
      });
    }
    return out.sort((a, b) => b.n - a.n);
  }
}

/** r.y を x（I または v）で 1 次近似した傾き。x がほぼ一定なら null */
function slope(n: number, sx: number, sxx: number, sxr: number, sr: number): number | null {
  const varX = sxx / n - (sx / n) ** 2;
  if (!(varX > 1e-8)) return null;
  return (sxr / n - (sx / n) * (sr / n)) / varX;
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
}

const k = (x: number) => (x * 1000).toFixed(1);
const signed = (x: number) => (x >= 0 ? "+" : "") + k(x);

/** 1 グループ 1 行（値は x1000。傾きはそのまま） */
export function formatFitGroup(s: FitGroupSummary): string {
  const sl = (x: number | null) => (x === null ? "-" : (x >= 0 ? "+" : "") + x.toFixed(3));
  return (
    `${s.key} n${s.n} | ry ${signed(s.mean.y)} sd${k(s.sd.y)} rx ${signed(s.mean.x)} rz ${signed(s.mean.z)}` +
    ` | vy ${signed(s.meanVy)} Iy ${signed(s.meanIy)} | ry~I ${sl(s.slopeI)} ry~v ${sl(s.slopeV)}`
  );
}
