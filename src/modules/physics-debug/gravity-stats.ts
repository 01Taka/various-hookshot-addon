/**
 * 自由落下の 1 tick の更新 v' = a·v + b を、連続する速度のペアから最小二乗法で求めます（純粋関数）。
 *
 * a は抗力（速度の維持率）、b は 1 tick あたりの重力による速度変化です。
 * 重力加速度 g は、物理演算の順番の想定によって次のように読み替えます。
 * - bedrock: v' = v·drag − g        → drag = a, g = −b
 * - java:    v' = (v − g)·drag      → drag = a, g = −b / a
 * どちらの想定でも終端速度は b / (1 − a) で同じです。
 *
 * サーバーとクライアントの食い違いで、ときどき物理に乗らない tick が混ざります
 * （大きなインパルスの直後など）。一度当てはめてから残差が極端に大きいペアを外れ値として除き、
 * 当てはめ直します。
 */
export interface FallFit {
  /** 当てはめに使ったペアの数（外れ値を除いた後） */
  pairs: number;
  /** 外れ値として除いたペアの数 */
  outliers: number;
  /** 抗力（速度の維持率） a */
  drag: number;
  /** 定数項 b（1 tick あたりの速度変化。下向きが負） */
  offset: number;
  /** bedrock 順で読んだ重力加速度 −b */
  gravityBedrock: number;
  /** java 順で読んだ重力加速度 −b / a */
  gravityJava: number;
  /** 終端速度 b / (1 − a)。a ≥ 1 なら null */
  terminalVelocity: number | null;
  /** 当てはめの残差の RMS（小さいほど v' = a·v + b に乗っている） */
  residualRms: number;
  /** 使った速度の範囲（最大 − 最小）。小さいと a の精度が落ちる */
  velocityRange: number;
  /**
   * 速度の範囲が狭すぎて a を求められず、1 に固定したか。
   * true のときは終端速度付近にいて、重力と抗力を分けられない（launch を付けて再計測する）
   */
  dragFixed: boolean;
}

type Pair = [number, number];

/** a の推定に必要な速度の最小の範囲。これ未満なら a を 1 に固定して b だけ求める */
const MIN_VELOCITY_RANGE = 0.05;
/** 外れ値とみなす残差の下限。これより小さい残差は除かない（数値の丸め誤差など） */
const MIN_OUTLIER_RESIDUAL = 0.01;
/** 残差の中央値の何倍を超えたら外れ値とみなすか */
const OUTLIER_MEDIAN_FACTOR = 5;
/** 外れ値を除いて当てはめ直す最大回数 */
const MAX_REFITS = 3;

interface Line {
  a: number;
  b: number;
  range: number;
  dragFixed: boolean;
}

function leastSquares(pairs: Pair[]): Line {
  const n = pairs.length;
  let sumX = 0;
  let sumY = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const [x, y] of pairs) {
    sumX += x;
    sumY += y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  const range = maxX - minX;

  let a = 1;
  const dragFixed = !(n >= 2 && range >= MIN_VELOCITY_RANGE);
  if (!dragFixed) {
    let sxx = 0;
    let sxy = 0;
    for (const [x, y] of pairs) {
      sxx += (x - meanX) ** 2;
      sxy += (x - meanX) * (y - meanY);
    }
    a = sxy / sxx;
  }
  return { a, b: meanY - a * meanX, range, dragFixed };
}

function residual(line: Line, [x, y]: Pair): number {
  return Math.abs(y - (line.a * x + line.b));
}

function median(values: number[]): number {
  const sorted = [...values].sort((p, q) => p - q);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 速度のペア [v_k, v_{k+1}] の列から FallFit を求めます。ペアがなければ null を返します。
 */
export function fitFall(pairs: Pair[]): FallFit | null {
  if (pairs.length === 0) return null;

  let kept = pairs;
  let line = leastSquares(kept);
  for (let i = 0; i < MAX_REFITS && kept.length > 2; i++) {
    const residuals = kept.map((p) => residual(line, p));
    const threshold = Math.max(
      MIN_OUTLIER_RESIDUAL,
      OUTLIER_MEDIAN_FACTOR * median(residuals),
    );
    const next = kept.filter((_, j) => residuals[j] <= threshold);
    // 何も除かない、または半分以上を除いてしまう場合はやめる
    if (next.length === kept.length || next.length < kept.length / 2) break;
    kept = next;
    line = leastSquares(kept);
  }

  let sse = 0;
  for (const p of kept) sse += residual(line, p) ** 2;

  return {
    pairs: kept.length,
    outliers: pairs.length - kept.length,
    drag: line.a,
    offset: line.b,
    gravityBedrock: -line.b,
    gravityJava: line.a !== 0 ? -line.b / line.a : NaN,
    terminalVelocity: line.a < 1 ? line.b / (1 - line.a) : null,
    residualRms: Math.sqrt(sse / kept.length),
    velocityRange: line.range,
    dragFixed: line.dragFixed,
  };
}
