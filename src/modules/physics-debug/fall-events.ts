/**
 * 自由落下の記録から、モデルどおりに進まなかった tick（めぼしいデータ）を探します（純粋関数）。
 *
 * 新しい読み取り（位置が前と変わった tick）ごとに、前の新しい読み取りから
 * v' = drag·v + offset を、間の tick 数だけ進めた予想と比べます（FallStepCheck）。
 * - steps: 前の新しい読み取りからの tick 数（2 以上 = 間に古い読み取りがあった）
 * - jump: 読めた速度 − 予想の速度（+0.08 前後なら重力 1 回分が抜けた）
 * - dyError: 実際の移動 − 予想の移動
 *
 * 1 回の落下の中で、乱れのない tick の jump の平均（bias）が 0 でないことがあるので、
 * bias をモデルの offset に足してから乱れを探します。近い乱れはまとめ（FallCluster）、
 * 乱れの前と後の、乱れのない読み取りどうしを比べて、ずれが残ったか（重力の抜け）・
 * 戻ったか（読み取りのずれ）を判定します。
 */

export interface FallSample {
  y: number;
  vy: number;
  /** 自由落下として使えるか（接地・飛行・水中などでない） */
  free: boolean;
}

export interface FallStep {
  drag: number;
  offset: number;
}

export interface FallStepCheck {
  /** 新しい読み取りが来た tick（サンプルの添字） */
  tick: number;
  /** 比べた前の新しい読み取りの tick */
  from: number;
  steps: number;
  expectedVy: number;
  jump: number;
  dyError: number;
}

/** 乱れとみなす差。乱れのない自由落下の当てはめの残差は 0.0005 前後 */
export const FALL_EVENT_THRESHOLD = 0.005;
/** bias の計算から外す |jump|（明らかな乱れ） */
const BIAS_OUTLIER = 0.02;
/** これ以下の間隔の乱れは 1 つにまとめる (tick) */
const CLUSTER_GAP = 3;
/** 重力 1 回分（約 0.08）の飛びとみなす |ずれ| の下限 */
export const BIG_JUMP = 0.04;

/** v' = drag·v + offset を steps 回進めた速度と、その間の移動 */
function advance(v: number, steps: number, step: FallStep): { v: number; move: number } {
  let move = 0;
  for (let i = 0; i < steps; i++) {
    v = step.drag * v + step.offset;
    move += v;
  }
  return { v, move };
}

/** 新しい読み取りごとに、前の新しい読み取りからの予想と比べます。 */
export function checkFallSteps(samples: FallSample[], step: FallStep): FallStepCheck[] {
  const checks: FallStepCheck[] = [];
  let prev = -1;
  samples.forEach((s, j) => {
    if (!s.free) {
      prev = -1;
      return;
    }
    if (prev < 0) {
      prev = j;
      return;
    }
    const p = samples[prev];
    if (s.y === p.y) return; // 古い読み取り：次の新しい読み取りでまとめて比べる
    const steps = j - prev;
    const { v, move } = advance(p.vy, steps, step);
    checks.push({
      tick: j,
      from: prev,
      steps,
      expectedVy: v,
      jump: s.vy - v,
      dyError: s.y - p.y - move,
    });
    prev = j;
  });
  return checks;
}

export function isFallEvent(c: FallStepCheck, threshold = FALL_EVENT_THRESHOLD): boolean {
  return (
    c.steps > 1 || Math.abs(c.jump) > threshold || Math.abs(c.dyError) > threshold
  );
}

/** 乱れのない（steps 1・|jump| が小さい）tick の jump の平均。なければ 0 */
export function estimateFallBias(checks: FallStepCheck[]): number {
  const clean = checks.filter(
    (c) => c.steps === 1 && Math.abs(c.jump) < BIAS_OUTLIER,
  );
  return clean.length ? clean.reduce((a, c) => a + c.jump, 0) / clean.length : 0;
}

/** window tick ごとの、乱れのない tick の jump の平均。その区間に乱れのない tick がなければ null */
export function windowFallBias(
  checks: FallStepCheck[],
  length: number,
  window: number,
): Array<number | null> {
  const out: Array<number | null> = [];
  for (let start = 0; start < length; start += window) {
    out.push(
      (() => {
        const w = checks.filter(
          (c) =>
            c.tick >= start &&
            c.tick < start + window &&
            c.steps === 1 &&
            Math.abs(c.jump) < BIAS_OUTLIER,
        );
        return w.length ? w.reduce((a, c) => a + c.jump, 0) / w.length : null;
      })(),
    );
  }
  return out;
}

export interface FallCluster {
  /** 最初の乱れの tick */
  start: number;
  /** 最後の乱れの tick */
  end: number;
  /** 古い読み取り（steps ≥ 2）を含むか */
  stale: boolean;
  /**
   * 乱れの前と後の、乱れのない読み取りどうしを比べた速度のずれ。
   * +0.08 前後なら重力 1 回分が抜けたまま。0 付近なら読み取りがずれただけで戻った。
   * 乱れの後に乱れのない読み取りがなければ null
   */
  persistent: number | null;
}

/**
 * bias を足したモデルで乱れを探し、近いものをまとめて、ずれが残ったかを調べます。
 */
export function findFallClusters(
  samples: FallSample[],
  step: FallStep,
  bias: number,
  threshold = FALL_EVENT_THRESHOLD,
): FallCluster[] {
  const corrected: FallStep = { drag: step.drag, offset: step.offset + bias };
  const checks = checkFallSteps(samples, corrected);
  const clusters: Array<{ first: number; last: number; stale: boolean }> = [];
  checks.forEach((c, i) => {
    if (!isFallEvent(c, threshold)) return;
    const current = clusters[clusters.length - 1];
    if (current && c.tick - checks[current.last].tick <= CLUSTER_GAP) {
      current.last = i;
      current.stale ||= c.steps > 1;
    } else {
      clusters.push({ first: i, last: i, stale: c.steps > 1 });
    }
  });

  return clusters.map(({ first, last, stale }) => {
    const before = checks[first].from;
    // 乱れの後の、最初の乱れのない読み取り
    const after = checks
      .slice(last + 1)
      .find((c) => !isFallEvent(c, threshold));
    let persistent: number | null = null;
    if (after) {
      const { v } = advance(samples[before].vy, after.tick - before, corrected);
      persistent = samples[after.tick].vy - v;
    }
    return { start: checks[first].tick, end: checks[last].tick, stale, persistent };
  });
}

export interface FallClusterSummary {
  clusters: number;
  /** 古い読み取りを含むまとまりの数 */
  staleClusters: number;
  /** ずれが +BIG_JUMP 以上残った数（重力が抜けた） */
  lostUp: number;
  /** ずれが −BIG_JUMP 以下残った数 */
  lostDown: number;
  /** ずれが戻った（|persistent| < BIG_JUMP）数 */
  recovered: number;
  /** 判定できなかった（乱れの後に乱れのない読み取りがない）数 */
  unknown: number;
}

export function summarizeFallClusters(clusters: FallCluster[]): FallClusterSummary {
  const known = clusters.filter((c) => c.persistent !== null);
  return {
    clusters: clusters.length,
    staleClusters: clusters.filter((c) => c.stale).length,
    lostUp: known.filter((c) => (c.persistent as number) >= BIG_JUMP).length,
    lostDown: known.filter((c) => (c.persistent as number) <= -BIG_JUMP).length,
    recovered: known.filter((c) => Math.abs(c.persistent as number) < BIG_JUMP).length,
    unknown: clusters.length - known.length,
  };
}

/** 残ったずれを、インパルス何回分・重力 1 回分のどれに近いかで数えます。 */
export interface FallJumpSizes {
  /** インパルス 1 回分（unit）に近い数 */
  nearOne: number;
  /** インパルス 2 回分に近い数 */
  nearTwo: number;
  /** 重力 1 回分（gravity）に近い数 */
  nearGravity: number;
}

/**
 * unit が 0 のとき（インパルスなし）は nearOne・nearTwo を数えません。
 * 2 つの候補が tolerance 以内に重なるときは、両方に数えます（nudge は重ならない値を選ぶ）。
 */
export function countFallJumpSizes(
  clusters: FallCluster[],
  unit: number,
  gravity: number,
  tolerance: number,
): FallJumpSizes {
  const near = (p: number | null, target: number) =>
    p !== null && Math.abs(p - target) < tolerance;
  return {
    nearOne: unit === 0 ? 0 : clusters.filter((c) => near(c.persistent, unit)).length,
    nearTwo: unit === 0 ? 0 : clusters.filter((c) => near(c.persistent, 2 * unit)).length,
    nearGravity: clusters.filter((c) => near(c.persistent, gravity)).length,
  };
}
