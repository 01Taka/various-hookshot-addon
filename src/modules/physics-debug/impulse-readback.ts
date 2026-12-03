/**
 * applyImpulse の直後に getVelocity を読み直した結果の集計（純粋関数）。
 *
 * サーバーが速度を 1 つだけ持ち、applyImpulse がそこに足しているなら、直後の読み取りは「前の値 + インパルス」になる。
 * getVelocity がクライアントの報告した値だけを返し、インパルスを別に持っているなら、直後の読み取りは前と同じ値になる。
 * さらに、次の tick が古い読み取り（位置が変わらない）だったとき、その速度が
 * 「インパルスを足す前の値」と「足した後の値」のどちらと一致するかも数える。
 */

export interface ReadbackSample {
  /** tick の最初に読んだ速度の y */
  vy: number;
  /** applyImpulse の直後に読んだ速度の y。インパルスを加えなかった・失敗した tick は null */
  vyAfter: number | null;
  /** tick の最初に読んだ位置の y */
  y: number;
}

export interface ReadbackReport {
  /** 直後の読み取りがあった tick 数 */
  ticks: number;
  /** 直後の読み取りが、前の値と同じだった tick 数 */
  unchanged: number;
  /** 直後の読み取りが、前の値 + インパルスだった tick 数 */
  plusImpulse: number;
  /** どちらでもなかった tick 数 */
  other: number;
  /** 直後の読み取り − 前の値 の平均 */
  meanDiff: number;
  /** 次の tick が古い読み取り（位置が同じ）だった数 */
  staleNext: number;
  /** そのうち、次の tick の速度が「足す前の値」と同じだった数 */
  staleKeptBefore: number;
  /** そのうち、次の tick の速度が「足した後の値」と同じだった数 */
  staleKeptAfter: number;
}

/** 同じ値とみなす差。速度は単精度で扱われるため、完全一致ではなく小さな幅を持たせる */
export const READBACK_TOLERANCE = 1e-5;

export function computeReadbackReport(
  samples: ReadbackSample[],
  impulse: number,
): ReadbackReport {
  const near = (a: number, b: number) => Math.abs(a - b) < READBACK_TOLERANCE;
  let ticks = 0;
  let unchanged = 0;
  let plusImpulse = 0;
  let diffSum = 0;
  let staleNext = 0;
  let staleKeptBefore = 0;
  let staleKeptAfter = 0;

  samples.forEach((s, k) => {
    if (s.vyAfter === null) return;
    ticks++;
    diffSum += s.vyAfter - s.vy;
    if (near(s.vyAfter, s.vy)) unchanged++;
    else if (near(s.vyAfter, s.vy + impulse)) plusImpulse++;

    const next = samples[k + 1];
    if (next && next.y === s.y) {
      staleNext++;
      if (near(next.vy, s.vy)) staleKeptBefore++;
      else if (near(next.vy, s.vyAfter)) staleKeptAfter++;
    }
  });

  return {
    ticks,
    unchanged,
    plusImpulse,
    other: ticks - unchanged - plusImpulse,
    meanDiff: ticks ? diffSum / ticks : 0,
    staleNext,
    staleKeptBefore,
    staleKeptAfter,
  };
}
