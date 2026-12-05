/**
 * 重力計測のサンプル列から、当てはめに使う速度のペアを選びます（純粋関数）。
 *
 * - 環境（空中・水中・効果）と向き（上昇中・落下中）ごとに分けます。
 *   低速落下は落下中だけ効き、上昇中は通常の重力になるため、向きで物理が変わることがあります。
 *   向きは、そのペアの最初の tick の速度の符号で決めます（v > 0 なら上昇中）。
 * - launch の直後 LAUNCH_SETTLE_TICKS tick は、サーバーとクライアントが食い違いやすいので使いません。
 * - 古い読み取りを除きます。位置の更新が届かなかった tick は移動量 dy が 0 ちょうどになり、
 *   その前後の tick には 2 tick 分まとめた移動や、繰り返した速度が出ます。
 *   dy が 0 ちょうどの tick と、その前後の tick を含むペアは使いません。
 */

export interface PairSample {
  /** 読み取った速度の y */
  vy: number;
  /** 位置の y */
  y: number;
  /** 自由運動として使えるか（接地・飛行・滑空中でない） */
  free: boolean;
  /** 環境のキー（air / water / air+slow_falling1 など） */
  env: string;
}

export type Direction = "up" | "down";

export interface PairGroup {
  env: string;
  direction: Direction;
  /** 速度の読み取り値のペア [v_k, v_{k+1}] */
  velocity: Array<[number, number]>;
  /** 実際の移動量のペア [dy_k, dy_{k+1}] */
  displacement: Array<[number, number]>;
}

export interface PairSelection {
  groups: PairGroup[];
  /** 古い読み取り（dy が 0 ちょうど）とみなした tick の数 */
  staleTicks: number;
  /** 古い読み取りのために使わなかった速度のペアの数 */
  staleVelocityPairs: number;
}

/** launch の直後に使わない tick 数（tick 0, 1, 2） */
export const LAUNCH_SETTLE_TICKS = 3;

export function selectPairs(
  samples: PairSample[],
  launched: boolean,
): PairSelection {
  const n = samples.length;
  const firstUsable = launched ? LAUNCH_SETTLE_TICKS : 0;

  // 位置の更新が届かなかった tick（dy が 0 ちょうど）
  const stale: boolean[] = samples.map(
    (s, k) => k > 0 && s.y === samples[k - 1].y,
  );
  // その前後も、まとめた移動や繰り返した速度が出るので疑わしい
  const suspect = (k: number): boolean =>
    stale[k] || (k > 0 && stale[k - 1]) || (k + 1 < n && stale[k + 1]);

  const groups = new Map<string, PairGroup>();
  const group = (env: string, direction: Direction): PairGroup => {
    const key = `${env} ${direction}`;
    let g = groups.get(key);
    if (!g) {
      g = { env, direction, velocity: [], displacement: [] };
      groups.set(key, g);
    }
    return g;
  };
  const sameFreeEnv = (...ks: number[]): boolean =>
    ks.every((k) => samples[k].free && samples[k].env === samples[ks[0]].env);

  let staleVelocityPairs = 0;
  for (let k = firstUsable; k + 1 < n; k++) {
    if (!sameFreeEnv(k, k + 1)) continue;
    if (suspect(k) || suspect(k + 1)) {
      staleVelocityPairs++;
      continue;
    }
    const cur = samples[k];
    const next = samples[k + 1];
    group(cur.env, cur.vy > 0 ? "up" : "down").velocity.push([cur.vy, next.vy]);

    // dy_k = y_k − y_{k−1} なので、k − 1 も使える範囲にあること
    if (k - 1 < firstUsable || !sameFreeEnv(k - 1, k, k + 1)) continue;
    if (suspect(k - 1)) continue;
    const dyCur = cur.y - samples[k - 1].y;
    const dyNext = next.y - cur.y;
    group(cur.env, dyCur > 0 ? "up" : "down").displacement.push([dyCur, dyNext]);
  }

  return {
    groups: [...groups.values()],
    staleTicks: stale.filter(Boolean).length,
    staleVelocityPairs,
  };
}
