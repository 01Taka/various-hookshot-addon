/**
 * 自由落下の記録から、モデルどおりに進まなかった tick（めぼしいデータ）を探します（純粋関数）。
 *
 * 新しい読み取り（位置が前と変わった tick）ごとに、前の新しい読み取りから
 * v' = drag·v + offset を、間の tick 数だけ進めた予想と比べます。
 * - steps: 前の新しい読み取りからの tick 数（2 以上 = 間に古い読み取りがあった）
 * - jump: 読めた速度 − 予想の速度（+0.08 前後なら重力 1 回分が抜けた）
 * - dyError: 実際の移動 − 予想の移動
 * steps が 2 以上か、jump・dyError が threshold を超えた tick を返します。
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

export interface FallEvent {
  /** 新しい読み取りが来た tick（サンプルの添字） */
  tick: number;
  steps: number;
  expectedVy: number;
  jump: number;
  dyError: number;
}

/** 乱れとみなす差。乱れのない自由落下の当てはめの残差は 0.0005 前後 */
export const FALL_EVENT_THRESHOLD = 0.005;

export function findFallEvents(
  samples: FallSample[],
  step: FallStep,
  threshold = FALL_EVENT_THRESHOLD,
): FallEvent[] {
  const events: FallEvent[] = [];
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
    let v = p.vy;
    let move = 0;
    for (let i = 0; i < steps; i++) {
      v = step.drag * v + step.offset;
      move += v;
    }
    const jump = s.vy - v;
    const dyError = s.y - p.y - move;
    if (steps > 1 || Math.abs(jump) > threshold || Math.abs(dyError) > threshold) {
      events.push({ tick: j, steps, expectedVy: v, jump, dyError });
    }
    prev = j;
  });
  return events;
}

/** 重力 1 回分（約 0.08）の飛びとみなす |jump| の下限 */
export const BIG_JUMP = 0.04;

export interface FallEventSummary {
  events: number;
  /** 間に古い読み取りがあった（steps ≥ 2）件数 */
  staleEvents: number;
  /** そのうち |jump| が BIG_JUMP 以上だった件数 */
  staleBigJumps: number;
  /** steps ≥ 2 の jump の平均。なければ null */
  staleJumpMean: number | null;
  /** steps が 1 なのに |jump| が BIG_JUMP 以上だった件数 */
  freshBigJumps: number;
}

export function summarizeFallEvents(events: FallEvent[]): FallEventSummary {
  const stale = events.filter((e) => e.steps > 1);
  return {
    events: events.length,
    staleEvents: stale.length,
    staleBigJumps: stale.filter((e) => Math.abs(e.jump) >= BIG_JUMP).length,
    staleJumpMean: stale.length
      ? stale.reduce((a, e) => a + e.jump, 0) / stale.length
      : null,
    freshBigJumps: events.filter(
      (e) => e.steps === 1 && Math.abs(e.jump) >= BIG_JUMP,
    ).length,
  };
}
