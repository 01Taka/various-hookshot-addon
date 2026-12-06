import type { Player, Vector3 } from "@minecraft/server";

/**
 * 計測コマンド共通のチャット表示。
 * ゲーム内ではチャットしかコピーできないため、結果はすべてチャットに出します。
 * 読みやすさのため、本文は白（§f）、見出しは黄色（§e）だけを使います。
 */

export const CHAT_HEAD = "§e";
export const CHAT_BODY = "§f";

/** detail 出力で 1 行に並べる tick 数 */
const DETAIL_PER_LINE = 10;

export interface DetailSample {
  tick: number;
  location: Vector3;
  velocity: Vector3;
  isOnGround: boolean;
}

export function fmt(n: number, digits = 4): string {
  return n.toFixed(digits);
}

export function fmtVec(v: Vector3, digits = 3): string {
  return `(${fmt(v.x, digits)}, ${fmt(v.y, digits)}, ${fmt(v.z, digits)})`;
}

/** コマンドの Float 引数は単精度で渡ってくるので、表示用に丸める */
export function fmtParam(n: number): string {
  return String(Number(n.toFixed(4)));
}

/** 0.001 単位の整数にして短く表示する */
export function milli(n: number): string {
  return String(Math.round(n * 1000));
}

/**
 * tick ごとの vy と、実際の y 移動量 dy（前 tick の位置との差）を 0.001 単位でチャットに出します。
 * 接地していた tick には「g」を付けます。
 */
export function sendVyDyDetail(
  player: Player,
  tag: string,
  samples: DetailSample[],
): void {
  player.sendMessage(`${CHAT_HEAD}[${tag}] detail (x1000) vy / dy, g=ground`);
  for (let i = 0; i < samples.length; i += DETAIL_PER_LINE) {
    const chunk = samples.slice(i, i + DETAIL_PER_LINE);
    const vy = chunk
      .map((s) => milli(s.velocity.y) + (s.isOnGround ? "g" : ""))
      .join(", ");
    const dy = chunk
      .map((s, j) => {
        const prev = samples[i + j - 1];
        return prev ? milli(s.location.y - prev.location.y) : "-";
      })
      .join(", ");
    player.sendMessage(`${CHAT_BODY}t${chunk[0].tick} vy ${vy}`);
    player.sendMessage(`${CHAT_BODY}t${chunk[0].tick} dy ${dy}`);
  }
}

export interface DetailSeries {
  /** 行の見出し（ey, vy など） */
  label: string;
  /** tick ごとの値。数値は 0.001 単位の整数にして表示する。文字列はそのまま */
  values: Array<number | string>;
}

/**
 * 複数の系列を、10 tick ずつ系列ごとに 1 行でチャットに出します（値は 0.001 単位の整数）。
 */
export function sendSeriesDetail(
  player: Player,
  tag: string,
  title: string,
  series: DetailSeries[],
): void {
  player.sendMessage(`${CHAT_HEAD}[${tag}] detail (x1000) ${title}`);
  const length = Math.max(0, ...series.map((s) => s.values.length));
  for (let i = 0; i < length; i += DETAIL_PER_LINE) {
    for (const s of series) {
      const row = s.values
        .slice(i, i + DETAIL_PER_LINE)
        .map((v) => (typeof v === "number" ? milli(v) : v))
        .join(", ");
      player.sendMessage(`${CHAT_BODY}t${i} ${s.label} ${row}`);
    }
  }
}
