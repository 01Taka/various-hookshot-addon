import type { Vector3 } from "@minecraft/server";
import { isStaleVariant, STALE_VARIANTS, staleWeightOf, staleWeightVerdict } from "./tests-constraint";
import {
  HORIZONTAL_CONSECUTIVE_LOSS,
  VERTICAL_CONSECUTIVE_LOSS,
  WATER_CONSECUTIVE_GAIN,
} from "../../../lib/addon-utils/physics/correction.constants";
import {
  getPlayerAxisModels,
  predictAxisModelVelocity,
  proportional,
  rampVelocity,
} from "../../../lib/addon-utils";
import {
  addV,
  Axis,
  AXES,
  dotV,
  f,
  isZeroV,
  len,
  linearFit,
  m,
  norm,
  residuals,
  residualStats,
  scaleV,
  staleCount,
  stats,
  sub,
} from "./analysis";
import type { CaseRun, MotionTest, MotionTestCase, MotionTestRecord } from "./harness";
import {
  AIR_START,
  ceiling,
  ICE,
  platform,
  STONE,
  TANK_START,
  wall,
  WALL_DIRS,
  waterTank,
} from "./scenes";

/** 優先度 1（物理モデル・solver）と 2-6（古い読み取りの予測）の検証 */

const X: Vector3 = { x: 1, y: 0, z: 0 };
const Y: Vector3 = { x: 0, y: 1, z: 0 };
const Z: Vector3 = { x: 0, y: 0, z: 1 };
const ZERO: Vector3 = { x: 0, y: 0, z: 0 };

function meanOf(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN;
}

function withN(values: number[]): string {
  return `${m(meanOf(values))}(${values.length})`;
}

function hold(target: Vector3): MotionTestCase["contribute"] {
  return (_ctx, _snap, out) => out.target({ axes: "xyz", approach: proportional(target) });
}

// ---------------------------------------------------------------- 1-1

interface PulseMeta {
  medium: "air" | "water";
  axis: string;
  magnitude: number;
  cadence: number;
  alternate: boolean;
}

function pulseCase(
  medium: "air" | "water",
  axisLabel: string,
  dirs: Vector3[],
  magnitude: number,
  cadence: number,
  alternate: boolean,
): MotionTestCase {
  const meta: PulseMeta = { medium, axis: axisLabel, magnitude, cadence, alternate };
  return {
    label: `${medium === "air" ? "空" : "水"} ${axisLabel} ${magnitude} /${cadence}${alternate ? " 反転" : ""}`,
    meta: meta as unknown as Record<string, unknown>,
    ticks: 20,
    start: medium === "air" ? AIR_START : TANK_START,
    blocks: medium === "water" ? waterTank() : undefined,
    direct: (ctx) => {
      if (ctx.t % cadence !== 0) return null;
      const k = ctx.t / cadence;
      const dir = dirs[k % dirs.length];
      const sign = alternate && k % 2 === 1 ? -1 : 1;
      return scaleV(dir, magnitude * sign);
    },
  };
}

interface LossSamples {
  /** 加えた軸：初・続・他（インパルスの向きを正にそろえた損失） と、向きをそろえない値（期待 − 実測） */
  weak: Record<"f" | "c" | "o", number[]>;
  raw: Record<"f" | "c" | "o", number[]>;
  /** 加えていない軸の y（期待 − 実測）：前の tick に加えていた / いない */
  offY: Record<"c" | "f", number[]>;
  /** 続のうち、前の tick に同じ向き / 逆の向きに加えていたもの（向きをそろえた損失） */
  same: number[];
  rev: number[];
}

function emptyLoss(): LossSamples {
  return { weak: { f: [], c: [], o: [] }, raw: { f: [], c: [], o: [] }, offY: { c: [], f: [] }, same: [], rev: [] };
}

/**
 * 1 ケースの損失。i の実測と、i−1 の予測（バニラ + 効き × インパルス）の差。i−2 に加えたかで分ける。
 */
function lossOf(records: MotionTestRecord[], axes: Axis[] = AXES): LossSamples {
  const s = emptyLoss();
  for (let i = 2; i < records.length; i++) {
    const cur = records[i];
    const prev = records[i - 1];
    const pp = records[i - 2];
    // i−2 が古い読み取りだと、そこで加えたインパルスがまだ効いていない（クライアントが進めていない）ことがあり、初・続の分け方がずれる
    if (cur.stale || prev.stale || pp.stale || cur.onGround || prev.onGround) continue;
    const diff = sub(prev.next, cur.velocity);
    for (const a of axes) {
      const I = prev.impulse[a];
      if (I !== 0) {
        const cls = pp.impulse[a] !== 0 ? "c" : !isZeroV(pp.impulse) ? "o" : "f";
        s.weak[cls].push(diff[a] * Math.sign(I));
        s.raw[cls].push(diff[a]);
        if (cls === "c") (Math.sign(pp.impulse[a]) === Math.sign(I) ? s.same : s.rev).push(diff[a] * Math.sign(I));
      } else if (a === "y" && !isZeroV(prev.impulse)) {
        s.offY[!isZeroV(pp.impulse) ? "c" : "f"].push(diff.y);
      }
    }
  }
  return s;
}

function mergeLoss(list: LossSamples[]): LossSamples {
  const out = emptyLoss();
  for (const s of list) {
    for (const k of ["f", "c", "o"] as const) {
      out.weak[k].push(...s.weak[k]);
      out.raw[k].push(...s.raw[k]);
    }
    out.offY.c.push(...s.offY.c);
    out.same.push(...s.same);
    out.rev.push(...s.rev);
    out.offY.f.push(...s.offY.f);
  }
  return out;
}

/** 平均の標準誤差（2 個未満は Infinity） */
function stdErrOf(xs: number[]): number {
  if (xs.length < 2) return Infinity;
  const mu = meanOf(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - mu) ** 2, 0) / (xs.length - 1) / xs.length);
}

export const test1_1: MotionTest = {
  id: "t1_1",
  tag: "1-1",
  title: "続けて加えたときの損失",
  settled:
    "v1.0.485 で空中の縦の続（前の tick の向きに逆らう約 3.2）・空中の横の続・水中が予想どおり。v1.0.481〜483 も縦の向きの形は同じ。初・他の損失は古い読み取りが多い回の揺れ",
  cases: () => {
    const cases: MotionTestCase[] = [];
    const axes: [string, Vector3][] = [
      ["x", X],
      ["y", Y],
      ["z", Z],
    ];
    for (const [name, dir] of axes) {
      for (const magnitude of [0.01, 0.05, 0.2, 1.0]) {
        for (const cadence of [1, 2, 3]) {
          cases.push(pulseCase("air", name, [dir], magnitude, cadence, magnitude >= 0.2));
        }
      }
    }
    cases.push(pulseCase("air", "x-", [scaleV(X, -1)], 0.05, 1, false));
    cases.push(pulseCase("air", "y-", [scaleV(Y, -1)], 0.05, 1, false));
    cases.push(pulseCase("air", "x→y", [X, Y], 0.05, 1, false));
    for (const [name, dir] of axes.slice(0, 2)) {
      for (const magnitude of [0.05, 0.2]) cases.push(pulseCase("water", name, [dir], magnitude, 1, true));
    }
    cases.push(pulseCase("water", "x→y", [X, Y], 0.05, 1, false));
    return cases;
  },
  report: (out, runs) => {
    out.head("損失 ×1000（期待 − 実測。正 = 弱くなった）。初/続/他 = 前の tick に加えていない/同じ軸/ほかの軸だけ");
    const byGroup = new Map<string, LossSamples[]>();
    for (const run of runs) {
      const meta = run.testCase.meta as unknown as PulseMeta;
      const axisKeys: Axis[] = meta.axis.startsWith("x→") ? ["x", "y"] : [meta.axis[0] as Axis];
      const loss = lossOf(run.records, axisKeys);
      const offY = meta.axis.startsWith("y") || meta.axis.includes("→") ? "" : ` | y(加えていない) 続 ${withN(loss.offY.c)} 初 ${withN(loss.offY.f)}`;
      out.line(
        `${run.testCase.label}: 初 ${withN(loss.weak.f)} 続 ${withN(loss.weak.c)} 他 ${withN(loss.weak.o)}` +
          ` (向きそのまま 続 ${m(meanOf(loss.raw.c))})${offY}${run.note ? ` ${run.note}` : ""}`,
      );
      for (const a of axisKeys) {
        const key = `${meta.medium}:${a === "y" ? "縦" : "横"}`;
        const single = lossOf(run.records, [a]);
        byGroup.set(key, [...(byGroup.get(key) ?? []), single]);
        if (meta.medium === "air" && !meta.axis.includes("→") && !meta.axis.endsWith("-")) {
          const mk = `air:${a === "y" ? "縦" : "横"}:${meta.magnitude}`;
          byGroup.set(mk, [...(byGroup.get(mk) ?? []), single]);
        }
      }
    }

    out.head("まとめ（初/続/他、向きをそろえた値。縦は向きそのまま（下向きの片寄り）も）");
    const summary = (key: string) => mergeLoss(byGroup.get(key) ?? []);
    for (const key of ["air:縦", "air:横", "water:縦", "water:横"]) {
      const s = summary(key);
      const raw = key.endsWith("縦") ? ` 向きそのまま 続 ${withN(s.raw.c)}` : "";
      out.line(`${key}: 初 ${withN(s.weak.f)} 続 ${withN(s.weak.c)} 他 ${withN(s.weak.o)}${raw}`);
    }
    const mags = [0.01, 0.05, 0.2, 1.0];
    out.line(`空中 縦 続 大きさ別: ${mags.map((g) => `${g} ${m(meanOf(summary(`air:縦:${g}`).weak.c))}`).join(" ")}`);
    out.line(`空中 横 続 大きさ別: ${mags.map((g) => `${g} ${m(meanOf(summary(`air:横:${g}`).weak.c))}`).join(" ")}`);

    // 判定
    out.head("判定");
    const airV = summary("air:縦");
    const airH = summary("air:横");
    const vc = meanOf(airV.weak.c);
    const vRaw = meanOf(airV.raw.c);
    // 補正の値との差が 1 と標準誤差の 2 倍の両方を超えたときだけ「違う」（v1.0.480 で下向き +6.3 など、回ごとに揺れる）
    const nearValue = (xs: number[], value: number) => xs.length > 0 && Math.abs(meanOf(xs) - value) <= Math.max(0.001, 2 * stdErrOf(xs));
    const se = (xs: number[]) => `±${m(stdErrOf(xs)).replace("+", "")}(${xs.length})`;
    // 縦の続：前の tick に加えた向きに逆らって効く（同じ向きなら +3.2 弱く、逆の向きなら −3.2 強く。v1.0.477・v1.0.481）
    const sameV = nearValue(airV.same, VERTICAL_CONSECUTIVE_LOSS);
    const revV = nearValue(airV.rev, -VERTICAL_CONSECUTIVE_LOSS);
    const splitV = `同じ向き ${m(meanOf(airV.same))}${se(airV.same)}・逆の向き ${m(meanOf(airV.rev))}${se(airV.rev)}`;
    out.line(
      sameV && (revV || airV.rev.length === 0)
        ? `空中の縦の続：予想どおり（前の tick の向きに逆らう約 3.2。${splitV}）`
        : sameV && nearValue(airV.rev, VERTICAL_CONSECUTIVE_LOSS)
          ? `空中の縦の続：今の向きに逆らう（${splitV}）→ solver の縦の補正を今の向きに戻す`
          : `空中の縦の続：予想と違う（${splitV}。弱める向き 全体 ${m(vc)}、下向き ${m(vRaw)}）→ 補正の値を直す`,
    );
    const hc = meanOf(airH.weak.c);
    // 空中の横の損失 0.0023 は v1.0.471 からシステムで補正している（HORIZONTAL_CONSECUTIVE_LOSS）
    out.line(
      nearValue(airH.weak.c, HORIZONTAL_CONSECUTIVE_LOSS)
        ? `空中の横の続：予想どおり（約 2.3、${m(hc)}${se(airH.weak.c)}。同じ向き ${m(meanOf(airH.same))}・逆の向き ${m(meanOf(airH.rev))}。システムで補正している）`
        : `空中の横の続：予想と違う（${m(hc)}${se(airH.weak.c)}。補正は 2.3）→ HORIZONTAL_CONSECUTIVE_LOSS を直す`,
    );
    // 水中は回ごとに符号まで変わった（v1.0.470 縦 −1.1・横 −2.0、v1.0.475 縦 +7.8・横 −0.8）。
    // 0.5 と標準誤差の 2 倍の両方を超えたときだけ「損失」とする
    const wvs = summary("water:縦").weak.c;
    const whs = summary("water:横").weak.c;
    const wv = meanOf(wvs);
    const wh = meanOf(whs);
    const lossy = (xs: number[]) => xs.length > 0 && Math.abs(meanOf(xs)) > Math.max(0.0005, 2 * stdErrOf(xs));
    const withSe = (xs: number[]) => `${m(meanOf(xs))}±${m(stdErrOf(xs)).replace("+", "")}(${xs.length})`;
    // v1.0.476〜478 で 3 回続けて約 −3（強くなる）。v1.0.479 から solver が WATER_CONSECUTIVE_GAIN で補正している
    const nearGain = (xs: number[]) => xs.length > 0 && Math.abs(meanOf(xs) + WATER_CONSECUTIVE_GAIN) <= Math.max(0.001, 2 * stdErrOf(xs));
    out.line(
      nearGain(wvs) && nearGain(whs)
        ? `水中：予想どおり（約 −3 強くなる。縦 ${withSe(wvs)}、横 ${withSe(whs)}。システムで補正している）`
        : !lossy(wvs) && !lossy(whs)
          ? `水中：強くならない（縦 ${withSe(wvs)}、横 ${withSe(whs)}）→ WATER_CONSECUTIVE_GAIN を見直す`
          : `水中：予想と違う（縦 ${withSe(wvs)}、横 ${withSe(whs)}。補正は −3）→ WATER_CONSECUTIVE_GAIN を直す`,
    );
    void wv;
    void wh;
    // 初：回ごとに符号が変わった（v1.0.476 −0.6、v1.0.477 +1.2、v1.0.478 +1.6）。0.5 と標準誤差の 2 倍の両方を超えたときだけ「損失」
    const vfs = [...airV.weak.f, ...airH.weak.f];
    const vf = meanOf(vfs);
    out.line(
      Math.abs(vf) <= Math.max(0.0005, 2 * stdErrOf(vfs))
        ? `初：予想どおり（${m(vf)}±${m(stdErrOf(vfs)).replace("+", "")}(${vfs.length})）`
        : `初めて加えた tick にも損失（${m(vf)}±${m(stdErrOf(vfs)).replace("+", "")}(${vfs.length})）→ 判定を直す`,
    );
    const vo = meanOf(airV.weak.o);
    out.line(
      Number.isNaN(vo) || Math.abs(vo) < 0.001
        ? `他（前はほかの軸だけ）：予想どおり（損失なし ${m(vo)}）`
        : `他でも損失（${m(vo)}）→ 「前の tick にどれかの軸へ加えたか」で判定する`,
    );
    const offY = meanOf(summary("air:横").offY.c);
    if (Math.abs(offY) >= 0.001) out.line(`横だけ加えたときに縦がずれる（${m(offY)}）→ 判定を全体にする`);
    // 大きさ別：一番大きい区間と一番小さい区間の差が 1.5 と、両方の標準誤差を合わせた 2 倍の両方を超えたときだけ「変わる」
    // 0.2・1 のケースは向きを毎回反転する。損失が「下向きの片寄り」なら、反転するケースでは弱める向きの値が打ち消し合って 0 に近づき、
    // 向きそのまま（下向き）の値は大きさによらず同じになる。弱める向き・下向きの両方で大きさによる差を見る
    // （v1.0.470・v1.0.476 とも、弱める向きは 0.01・0.05 で +3〜+5、0.2 で −3〜−7）
    const magStatsOf = (pick: (s: LossSamples) => number[]) =>
      mags
        .map((g) => ({ g, xs: pick(summary(`air:縦:${g}`)) }))
        .filter((x) => x.xs.length >= 5)
        .map((x) => ({ g: x.g, mean: meanOf(x.xs), se: stdErrOf(x.xs), n: x.xs.length }));
    const varies = (st: { mean: number; se: number }[]) => {
      if (st.length < 2) return false;
      const hi = st.reduce((a, x) => (x.mean > a.mean ? x : a));
      const lo = st.reduce((a, x) => (x.mean < a.mean ? x : a));
      // 小さい区間（0.01）は 1 回のずれが大きく、標準誤差の 2 倍では外れやすかった（v1.0.478 で +24.1±11.8）。3 倍にする
      return hi.mean - lo.mean > Math.max(0.0015, 3 * Math.hypot(hi.se, lo.se));
    };
    const weakMag = magStatsOf((s) => s.weak.c);
    const rawMag = magStatsOf((s) => s.raw.c);
    if (weakMag.length > 1) {
      const text = weakMag
        .map((x, i) => `${x.g} 弱 ${m(x.mean)}±${m(x.se).replace("+", "")} 下 ${m(rawMag[i]?.mean ?? NaN)}±${m(rawMag[i]?.se ?? NaN).replace("+", "")}(${x.n})`)
        .join("・");
      const vw = varies(weakMag);
      const vr = varies(rawMag);
      // 大きい 0.2・1 のケースは毎回向きを反転するので、大きさより「前の向き」で値が変わる（上の判定）。参考として本文にだけ出す
      void vw;
      void vr;
      out.line(`参考 縦の損失の大きさ別（0.2・1 は毎回反転）：${text}`);
    }
  },
};

// ---------------------------------------------------------------- 1-2

export const test1_2: MotionTest = {
  id: "t1_2",
  tag: "1-2",
  title: "システム外の applyImpulse が混ざる",
  settled:
    "v1.0.485 でシステム −0.7・外だけ −3.3・何もない +1.9、2 回に分けても同じ。損失はプレイヤー全体で決まる（外のインパルスの後でも起きる）。残る片寄りは回ごとに符号が変わる小さいもの",
  cases: () => {
    const up = (k: number): Vector3 => ({ x: 0, y: k, z: 0 });
    const base = (label: string, partial: Partial<MotionTestCase>): MotionTestCase => ({
      label,
      ticks: 60,
      start: AIR_START,
      ...partial,
    });
    const sys = (even: boolean): MotionTestCase["contribute"] => (ctx, snap, out) => {
      if (even && ctx.t % 2 !== 0) return;
      hold(ctx.start)!(ctx, snap, out);
    };
    return [
      base("a 外を毎 tick", { contribute: sys(false), direct: () => up(0.05) }),
      base("b 外を 2 tick に 1 回", { contribute: sys(false), direct: (ctx) => (ctx.t % 2 === 0 ? up(0.05) : null) }),
      base("c システム偶数・外奇数", { contribute: sys(true), direct: (ctx) => (ctx.t % 2 === 1 ? up(0.05) : null) }),
      base("c0 システム偶数だけ", { contribute: sys(true) }),
      base("d 外を 0.025×2 回", { contribute: sys(false), direct: () => [up(0.025), up(0.025)] }),
      base("e 外なし", { contribute: sys(false) }),
    ];
  },
  report: (out, runs) => {
    out.head("縦の予測と実測の差 ×1000（外の分は予測に入れてある）。組 = 前の tick/前の前の tick に加えたもの（S システム、E 外）");
    const all = new Map<string, number[]>();
    const caseMeans = new Map<string, number>();
    for (const run of runs) {
      const groups = new Map<string, number[]>();
      const recs = run.records;
      for (let i = 2; i < recs.length; i++) {
        const cur = recs[i];
        const prev = recs[i - 1];
        const pp = recs[i - 2];
        if (cur.stale || prev.stale || pp.stale) continue;
        const tag = (r: MotionTestRecord) =>
          `${isZeroV(r.systemImpulse) ? "-" : "S"}${r.externalCalls > 0 ? "E" : "-"}`;
        const key = `${tag(prev)}/${tag(pp)}`;
        const r = cur.velocity.y - prev.next.y;
        groups.set(key, [...(groups.get(key) ?? []), r]);
        all.set(key, [...(all.get(key) ?? []), r]);
      }
      const keys = [...groups.keys()].sort();
      out.line(`${run.testCase.label}: ${keys.map((k) => `${k} ${withN(groups.get(k)!)}`).join(" ")}${run.note ? ` ${run.note}` : ""}`);
      caseMeans.set(run.testCase.label.split(" ")[0], meanOf(residuals(recs).map((r) => r.r.y)));
    }
    out.head("判定");
    // 前の前の tick にシステムが加えていない（補正なし）が、何かは加えていた組
    const unknown: number[] = [];
    const known: number[] = [];
    const none: number[] = [];
    for (const [key, values] of all) {
      const before = key.split("/")[1];
      if (before[0] === "S") known.push(...values);
      else if (before[1] === "E") unknown.push(...values);
      else none.push(...values);
    }
    out.line(`前の前：システム（補正あり）${withN(known)}・外だけ ${withN(unknown)}・何もない ${withN(none)}`);
    const u = meanOf(unknown);
    out.line(
      Math.abs(u + VERTICAL_CONSECUTIVE_LOSS) < 0.0012
        ? "外だけの後でも損失が起きる → 損失はプレイヤー全体で決まる。外のインパルスをシステムに知らせる口を足すか、全部を一度に移す"
        : Math.abs(u) < 0.0012
          ? "外だけの後は損失なし → システムの判定（自分の分だけ）のままでよい"
          : `外だけの後の差が予想のどちらとも違う（${m(u)}）`,
    );
    const a = caseMeans.get("a");
    const d = caseMeans.get("d");
    if (a !== undefined && d !== undefined) {
      out.line(
        Math.abs(a - d) < 0.0012
          ? `2 回に分けても同じ（a ${m(a)}、d ${m(d)}）`
          : `2 回に分けると違う（a ${m(a)}、d ${m(d)}）→ 1 tick に加える回数で損失が変わる`,
      );
    }
  },
};

// ---------------------------------------------------------------- 1-3

interface WallMeta {
  dir: Vector3 | null;
  push: boolean;
  open: boolean;
}

function wallCase(label: string, start: Vector3, blocks: MotionTestCase["blocks"], dir: Vector3 | null, push: boolean, ticks = 80): MotionTestCase {
  const meta: WallMeta = { dir, push, open: dir === null };
  return {
    label,
    meta: meta as unknown as Record<string, unknown>,
    ticks,
    start,
    blocks,
    contribute: (ctx, _snap, out) => {
      const target = push && dir ? addV(ctx.start, scaleV(dir, 0.25)) : ctx.start;
      out.target({ axes: "xyz", approach: proportional(target) });
    },
  };
}

function wallCases(ticks = 80): MotionTestCase[] {
  const cases: MotionTestCase[] = [];
  for (const d of WALL_DIRS) {
    for (const gap of [0, 0.05, 0.3]) {
      for (const push of [false, true]) {
        const w = wall(d, gap);
        cases.push(wallCase(`${d.name} ${gap}${push ? " 押" : ""}`, w.start, w.blocks, d.dir, push, ticks));
      }
    }
  }
  for (const push of [false, true]) {
    const c = ceiling(0);
    cases.push(wallCase(`天井 0${push ? " 押" : ""}`, c.start, c.blocks, Y, push, ticks));
  }
  cases.push(wallCase("空中", AIR_START, undefined, null, false, ticks));
  return cases;
}

interface WallResult {
  slope: number;
  dy: number;
  resY: number;
  velN: number;
  dposN: number;
  stale: number;
}

function analyzeWall(run: CaseRun): WallResult {
  const recs = run.records;
  const meta = run.testCase.meta as unknown as WallMeta;
  const late = recs.filter((r) => r.t >= 20);
  const fit = linearFit(
    late.map((r) => r.t),
    late.map((r) => r.location.y),
  );
  const n = meta.dir ?? X;
  const velN: number[] = [];
  const dposN: number[] = [];
  for (let i = 1; i < recs.length; i++) {
    if (recs[i].stale || recs[i - 1].stale) continue;
    velN.push(dotV(recs[i].velocity, n));
    dposN.push(dotV(sub(recs[i].location, recs[i - 1].location), n));
  }
  return {
    slope: fit.slope,
    dy: recs.length ? recs[recs.length - 1].location.y - addV(run.base, run.testCase.start).y : NaN,
    resY: residualStats(recs).y.mean,
    velN: meanOf(velN),
    dposN: meanOf(dposN),
    stale: staleCount(recs),
  };
}

export const test1_3: MotionTest = {
  id: "t1_3",
  tag: "1-3",
  title: "壁で上昇する問題",
  settled: "v1.0.470 で壁（押す・押さない）の傾きの平均が −0.03。上がり続ける片寄りなし（上がったケースはばらばらで、下がったケースと同じくらい）",
  cases: () => wallCases(),
  report: (out, runs) => {
    out.head("×1000。傾き = 20 tick 以降の縦の位置の傾き（/tick）、Δy = 最後の縦の位置 − 目標（ブロック）、差y = 縦の予測と実測の差、壁向き = 壁に垂直な向きの読んだ速度/位置の変化");
    const rising: string[] = [];
    const biased: string[] = [];
    const slopes = { open: NaN, wall: [] as number[], push: [] as number[] };
    for (const run of runs) {
      const meta = run.testCase.meta as unknown as WallMeta;
      const r = analyzeWall(run);
      out.line(
        `${run.testCase.label}: 傾き ${m(r.slope, 2)} Δy ${f(r.dy)} 差y ${m(r.resY)} 壁向き ${m(r.velN)}/${m(r.dposN)} 古 ${r.stale}${run.note ? ` ${run.note}` : ""}`,
      );
      if (meta.open) slopes.open = r.slope;
      else (meta.push ? slopes.push : slopes.wall).push(r.slope);
      if (!meta.open && r.slope > 0.0003) rising.push(run.testCase.label);
      if (!meta.open && Math.abs(r.velN - r.dposN) > 0.001) biased.push(run.testCase.label);
    }
    out.head("判定");
    out.line(`傾きの平均：空中 ${m(slopes.open, 2)}、壁（押さない）${m(meanOf(slopes.wall), 2)}、壁（押す）${m(meanOf(slopes.push), 2)}`);
    out.line(rising.length ? `上昇したケース：${rising.join("、")}` : "上昇したケースなし");
    out.line(
      biased.length
        ? `壁の向きの速度が位置の変化と合わない：${biased.join("、")} → 押しても動かない軸は位置の変化から速度を取る`
        : "壁の向きの速度の片寄りなし",
    );
    if (rising.length && rising.every((l) => l.includes("押"))) out.line("押したときだけ上昇 → 段差を登る動き。壁の向きの目標を 0 にする");
  },
};

// ---------------------------------------------------------------- 2-6

export const test2_6: MotionTest = {
  id: "t2_6",
  tag: "2-6",
  title: "古い読み取りの予測",
  settled:
    "v1.0.478 で show・skip を並べ、3 つの見方とも skip（クライアントが進めていない）。v1.0.480 で既定を skip にして、4 ケースと比べの行がすべて予想どおり",
  cases: () => {
    const e = wall(WALL_DIRS[0], 0);
    const show: MotionTestCase[] = [
      {
        label: "速い水平の移動 1.0",
        ticks: 40,
        start: AIR_START,
        contribute: (_ctx, _snap, out) => out.target({ axes: "xyz", approach: rampVelocity({ x: 1, y: 0, z: 0 }) }),
      },
      {
        label: "振り子",
        ticks: 100,
        start: AIR_START,
        kick: { x: 0.5, y: 0, z: 0 },
        contribute: (ctx, _snap, out) =>
          out.constraint({
            shape: { kind: "sphereSurface", center: addV(ctx.start, { x: 0, y: 4, z: 0 }), radius: 4 },
            strength: 0.15,
          }),
      },
      wallCase("壁に押しつけた点保持", e.start, e.blocks, WALL_DIRS[0].dir, true),
      wallCase("空中の点保持", AIR_START, undefined, null, false),
    ];
    // 同じケースを、古い読み取りを「クライアントが進めていない」と見るシステムでも回して比べる
    return [
      ...show,
      ...STALE_VARIANTS.flatMap((v) => show.map((c) => ({ ...c, label: `${c.label} ${v.name}`, solveOptions: { ...c.solveOptions, staleSkipWeight: v.weight } }))),
    ];
  },
  report: (out, runs) => {
    out.head("古 = 古い読み取り、予 = 予測を使った tick。位置の差 = 次の新しい読み取りと（予測した位置 + 狙った速度）の差 ×1000");
    const verdicts: string[] = [];
    const showSkip: { show: number; skip: number; n: number }[] = [];
    const stepAfter: Vector3[] = [];
    const stepBefore: Vector3[] = [];
    // 古い読み取り 1 tick の後のずれ（i 新・k 古・j 新）と、それを説明する見方の候補
    const afterStale: { e: Vector3; dv: Vector3; gk: Vector3; gi: Vector3; g: Vector3; skip: Vector3; label: string }[] = [];
    const abErr: { weight: number; err: number[] }[] = [];
    for (const run of runs) {
      const recs = run.records;
      // 下の「表示だけ・飛ばした」「古い読み取りの後のずれ」は show の予測（前の tick に狙った速度で進めた位置）を前提にするので、show のケースだけで数える
      const skipCase = staleWeightOf(run.testCase) > 0;
      const altCase = isStaleVariant(run.testCase);
      const predErr: number[] = [];
      const predErrY: number[] = [];
      const baseErr: number[] = [];
      const baseErrY: number[] = [];
      let falsePositive = 0;
      for (let k = 0; k + 1 < recs.length; k++) {
        const j = recs[k + 1];
        if (j.stale) continue;
        const errV = sub(j.location, addV(recs[k].position, recs[k].next));
        const err = len(errV);
        if (recs[k].predicted) {
          predErr.push(err);
          predErrY.push(errV.y);
          if (len(sub(j.location, recs[k].location)) < 0.001 && len(recs[k].next) > 0.02) falsePositive++;
        } else if (!recs[k].stale) {
          baseErr.push(err);
          baseErrY.push(errV.y);
        }
      }
      // 位置の進み方：新しい読み取りが 2 つ続く組で、1 tick の移動を 2 つの見方と比べる
      //   後：読んだ次の速度で進む（移動 = v_{t+1}。予測・制約はこの見方）
      //   前：抗力・重力をかける前の速度で進む（移動 = v_t + 効き·I_t。Java 版の順）
      for (let t = 0; t + 1 < recs.length; t++) {
        const a = recs[t];
        const b = recs[t + 1];
        if (a.stale || b.stale || a.onGround || b.onGround || a.medium.inWater) continue;
        if (t > 0 && recs[t - 1].stale) continue;
        const d = sub(b.location, a.location);
        const models = getPlayerAxisModels(a.medium, a.velocity.y, a.onGround, { holdGravityBias: 0 });
        const before = {
          x: a.velocity.x + models.x.efficiency * a.impulse.x,
          y: a.velocity.y + models.y.efficiency * a.impulse.y,
          z: a.velocity.z + models.z.efficiency * a.impulse.z,
        };
        stepAfter.push(sub(d, b.velocity));
        stepBefore.push(sub(d, before));
      }
      // 古い読み取り 1 tick だけ（i 新・k 古・j 新）の組で、次の新しい速度の読み取りを 2 つの見方と比べる
      //   表示だけ：クライアントは tick k も進めていて、サーバーに届かなかっただけ → v_j = 狙った速度 next_k
      //   飛ばした：クライアントは tick k を進めず、I_i と I_k が次の 1 tick にまとめて効く → v_j = 抗力·v_i + 重力 + 効き·(I_i + I_k)
      const errShow: number[] = [];
      const errSkip: number[] = [];
      for (let j = 2; j < recs.length; j++) {
        const i = recs[j - 2];
        const k = recs[j - 1];
        const r = recs[j];
        if (i.stale || !k.stale || r.stale || skipCase) continue;
        errShow.push(len(sub(r.velocity, k.next)));
        {
          const mk = getPlayerAxisModels(i.medium, i.velocity.y, i.onGround, { holdGravityBias: 0 });
          const eff = (I: Vector3) => ({ x: mk.x.efficiency * I.x, y: mk.y.efficiency * I.y, z: mk.z.efficiency * I.z });
          // 古い tick に進まない：位置は i のまま、j で I_i + I_k がまとめて効いた 1 tick だけ進む
          const vSkip = predictAxisModelVelocity(mk, i.velocity, addV(i.impulse, k.impulse));
          afterStale.push({
            label: run.testCase.label,
            skip: sub(addV(i.location, vSkip), addV(k.position, k.next)),
            e: sub(r.location, addV(k.position, k.next)),
            dv: sub(r.velocity, k.next),
            gk: eff(k.impulse),
            gi: eff(i.impulse),
            g: { x: 0, y: -mk.y.offset, z: 0 },
          });
        }
        const models = getPlayerAxisModels(i.medium, i.velocity.y, i.onGround, { holdGravityBias: 0 });
        errSkip.push(len(sub(r.velocity, predictAxisModelVelocity(models, i.velocity, addV(i.impulse, k.impulse)))));
      }
      showSkip.push({ show: meanOf(errShow), skip: meanOf(errSkip), n: errShow.length });
      abErr.push({ weight: staleWeightOf(run.testCase), err: predErr });
      const p = stats(predErr);
      out.line(
        `${run.testCase.label}: 古 ${staleCount(recs)}/${recs.length} 予 ${recs.filter((r) => r.predicted).length}` +
          ` 位置の差 平均 ${m(p.mean)} 最大 ${m(p.max)}・縦 ${m(meanOf(predErrY))}（予測なし ${m(meanOf(baseErr))}） 誤判定 ${falsePositive}` +
          ` 次の速度の差 表示だけ ${m(meanOf(errShow)).replace("+", "")}・飛ばした ${m(meanOf(errSkip)).replace("+", "")}（${errShow.length} 組）${run.note ? ` ${run.note}` : ""}`,
      );
      const ok = !(p.mean > 0.05) && falsePositive === 0;
      // 上へ約 1 tick 分の重力（+80〜+115）ずれる：v1.0.10054・v1.0.470・v1.0.474 で毎回出た。古い読み取りの tick に
      // クライアントが物理を進めず、重力 1 回分が抜けて、インパルスだけが次の tick にまとめて効いている見方と合う
      const y = meanOf(predErrY);
      const gravityTick = y > 0.05 && y < 0.13 && Math.abs(y) > p.mean * 0.7;
      // 予測なしの tick も同じだけ上へずれるなら、予測ではなく位置の進み方の問題（下の「位置の進み方」の行）
      const baseY = meanOf(baseErrY);
      const everyTick = gravityTick && baseY > y * 0.6;
      // 半分を超える tick が古い読み取りなら、クライアントから位置がほとんど届いていない（重い・止まっていた）。結果は使わない
      const frozen = staleCount(recs) > recs.length / 2;
      // 既定と違う見方のケースは本文と「古い読み取りの予測の比べ」の行にだけ出す（まとめを短く）
      if (!altCase) verdicts.push(
        `${run.testCase.label}: ${frozen ? `やり直す → 読み取りが止まっていた（古 ${staleCount(recs)}/${recs.length}。ゲームが重かった可能性。単独で走らせる）` : run.note ? `やり直す（${run.note}）` : ok ? "予想どおり" : everyTick ? "予想と違う → 予測なしの tick も上へずれる（位置の進み方。下の行）" : gravityTick ? "予想と違う → 予測した tick だけ上へ約 1 tick 分の重力ずれる" : "予想と違う → 判定の決まり・予測を続ける tick 数を直す"}（予測 ${predErr.length} 回、位置の差 平均 ${m(p.mean)}・縦 ${m(y)}（予測なし ${m(baseY)}）、誤判定 ${falsePositive}）`,
      );
    }
    out.head("判定（位置の差が 50 以下・誤判定 0 なら予想どおり）");
    for (const v of verdicts) out.line(v);
    // 古い読み取りの扱いを決める比べ：次の速度の差が小さいほうの見方が合っている
    const show = meanOf(showSkip.filter((x) => x.n > 0).map((x) => x.show));
    const skip = meanOf(showSkip.filter((x) => x.n > 0).map((x) => x.skip));
    const pairs = showSkip.reduce((a, x) => a + x.n, 0);
    out.line(
      pairs < 3
        ? `古い読み取りの見方：組が足りない（${pairs} 組）`
        : skip < show * 0.7
          ? `古い読み取りの見方：飛ばした（クライアントが物理を進めていない）が合う（次の速度の差 表示だけ ${m(show).replace("+", "")}・飛ばした ${m(skip).replace("+", "")}、${pairs} 組）`
          : show < skip * 0.7
            ? `古い読み取りの見方：表示だけ（サーバーに届かなかっただけ）が合う（表示だけ ${m(show).replace("+", "")}・飛ばした ${m(skip).replace("+", "")}、${pairs} 組）`
            : `古い読み取りの見方：どちらとも言えない（表示だけ ${m(show).replace("+", "")}・飛ばした ${m(skip).replace("+", "")}、${pairs} 組）`,
    );
    // 古い読み取りの後のずれを、どの見方がいちばん小さくするか（v1.0.476：速度は合うのに、予測した tick の位置が上へ +84〜+100）
    //   重力 1 回分：古い読み取りの tick に、位置は進んだが重力の分だけ上にいる → e ≈ (0, 重力, 0)
    //   古い tick のインパルス 2 回分：I_k が位置に 2 回効いた → e ≈ 効き·I_k
    //   前の tick のインパルス 2 回分：I_i が位置に 2 回効いた → e ≈ 効き·I_i
    if (afterStale.length >= 3) {
      const mv = (pick: (x: (typeof afterStale)[number]) => Vector3) => {
        const xs = afterStale.map(pick);
        return { x: meanOf(xs.map((v) => v.x)), y: meanOf(xs.map((v) => v.y)), z: meanOf(xs.map((v) => v.z)) };
      };
      const vt = (v: Vector3) => `(${m(v.x)},${m(v.y)},${m(v.z)})`;
      const cands: [string, (x: (typeof afterStale)[number]) => Vector3][] = [
        ["見方なし", () => ({ x: 0, y: 0, z: 0 })],
        ["重力 1 回分", (x) => x.g],
        ["古い tick のインパルス 2 回分", (x) => x.gk],
        ["前の tick のインパルス 2 回分", (x) => x.gi],
        ["古い tick に進まない", (x) => x.skip],
      ];
      const scored = cands.map(([name, h]) => ({ name, err: meanOf(afterStale.map((x) => len(sub(x.e, h(x))))) }));
      const best = scored.slice(1).reduce((a, x) => (x.err < a.err ? x : a));
      const text = `${scored.map((x) => `${x.name} ${m(x.err).replace("+", "")}`).join("・")}。ずれ ${vt(mv((x) => x.e))}、次の速度のずれ ${vt(mv((x) => x.dv))}、効き·I_k ${vt(mv((x) => x.gk))}、効き·I_i ${vt(mv((x) => x.gi))}、${afterStale.length} 組`;
      // ケースごとに、どの見方が合うか（混ざっているかを見る）
      const byCase = [...new Set(afterStale.map((x) => x.label))].map((label) => {
        const xs = afterStale.filter((x) => x.label === label);
        const errs = cands.map(([name, h]) => ({ name, err: meanOf(xs.map((x) => len(sub(x.e, h(x))))) }));
        const b = errs.reduce((a, x) => (x.err < a.err ? x : a));
        return `${label} ${b.name}(${m(b.err).replace("+", "")}/${m(errs[0].err).replace("+", "")}, ${xs.length})`;
      });
      // ケースごとの行は本文だけに出す（判定の見出しの前に出すとまとめに入らないので、ここでは console 向けに「参考」とする）
      out.line(`参考 古い読み取りの後のずれ（ケースごと。合う見方(差/見方なし, 組)）：${byCase.join("・")}`);
      out.line(
        scored[0].err < 0.05
          ? `古い読み取りの後のずれ：予想どおり（${text}）`
          : best.err < scored[0].err * 0.5
            ? best.name === "古い tick に進まない"
              ? `古い読み取りの後のずれ：古い tick に進まないが合う（show の予測で数える。${text}）`
              : `古い読み取りの後のずれ：${best.name}が合う（${text}）→ 予測の位置にこの分を足す`
            : `古い読み取りの後のずれ：どの見方とも合わない（${text}）`,
      );
    }
    // 古い読み取りの見方の比べ：予測した tick の後の位置の差（show = 今の予測、skip = クライアントが進めていない見方）
    const abWeights = [...new Set(abErr.map((x) => x.weight))].sort((a, b) => a - b);
    if (abWeights.length > 1) {
      out.line(
        staleWeightVerdict(
          "古い読み取りの予測の比べ（予測した tick の後の位置の差）",
          abWeights.map((w) => ({ weight: w, value: meanOf(abErr.filter((x) => x.weight === w).flatMap((x) => x.err)) })),
        ),
      );
    }
    // 位置の進み方：1 tick の移動との差が小さいほうの見方が合っている
    const meanVec = (xs: Vector3[]) => ({ x: meanOf(xs.map((v) => v.x)), y: meanOf(xs.map((v) => v.y)), z: meanOf(xs.map((v) => v.z)) });
    const after = meanOf(stepAfter.map(len));
    const before = meanOf(stepBefore.map(len));
    const ay = meanVec(stepAfter).y;
    const by = meanVec(stepBefore).y;
    const stepText = `移動との差 後 ${m(after).replace("+", "")}（縦 ${m(ay)}）・前 ${m(before).replace("+", "")}（縦 ${m(by)}）、${stepAfter.length} 組`;
    out.line(
      stepAfter.length < 10
        ? `位置の進み方：組が足りない（${stepText}）`
        : before < after * 0.7
          ? `位置の進み方：抗力・重力の前の速度で進む（${stepText}）→ 予測・制約の次の位置を「位置 + 前の速度 + 効き·インパルス」に直す`
          : after < before * 0.7
            ? `位置の進み方：予想どおり、読んだ次の速度で進む（${stepText}）`
            : `位置の進み方：どちらとも言えない（${stepText}）`,
    );
  },
};

// ---------------------------------------------------------------- 1-4

interface SpeedMeta {
  reversal: boolean;
}

export const test1_4: MotionTest = {
  id: "t1_4",
  tag: "1-4",
  title: "速い速度の目標",
  settled:
    "v1.0.485 で効きの比 0.984、一定のずれ 横 −1.0・縦 +7.5。縦の一定のずれ（落ち着いた回は +4〜+10）は害のない小さい片寄りとして残す",
  cases: () => {
    const dirs: [string, Vector3][] = [
      ["x+", X],
      ["x-", scaleV(X, -1)],
      ["y+", Y],
      ["y-", scaleV(Y, -1)],
      ["z+", Z],
      ["z-", scaleV(Z, -1)],
      ["斜め", norm({ x: 1, y: 1, z: 1 })],
    ];
    const cases: MotionTestCase[] = [];
    for (const speed of [0.1, 0.5, 1, 2, 3]) {
      for (const [name, dir] of dirs) {
        const v = scaleV(dir, speed);
        cases.push({
          label: `${name} ${speed}`,
          meta: { reversal: false },
          ticks: 10,
          start: AIR_START,
          contribute: (_ctx, _snap, out) => out.target({ axes: "xyz", approach: rampVelocity(v) }),
        });
      }
    }
    for (const [name, dir] of dirs.filter(([n]) => n === "x+" || n === "y+")) {
      cases.push({
        label: `反転 ${name[0]} ±2`,
        meta: { reversal: true },
        ticks: 10,
        start: AIR_START,
        contribute: (ctx, _snap, out) =>
          out.target({ axes: "xyz", approach: rampVelocity(scaleV(dir, ctx.t < 5 ? 2 : -2)) }),
      });
    }
    return cases;
  },
  report: (out, runs) => {
    out.head("効きの比 = （実測 − 損失込みのバニラ）÷（モデルの効き × インパルス）。1 で合っている");
    const bins = [0.02, 0.2, 1, 3, Infinity];
    // 小さいインパルスの比は、インパルスと関係ない一定のずれ（読み取りの片寄りなど）を小さい値で割るので大きく外れる。
    // 残差 r = a + b·（効き × インパルス）を横・縦ごとに当てはめ、一定のずれ a を引いてから大きさ別の比を出す
    const samples: Record<"h" | "v", { r: number; e: number; b: number }[]> = { h: [], v: [] };
    let clamped = 0;
    let stale = 0;
    let total = 0;
    for (const run of runs) {
      const recs = run.records;
      const caseRatios: number[] = [];
      for (let i = 1; i < recs.length; i++) {
        const prev = recs[i - 1];
        const cur = recs[i];
        // i−2 が古い読み取りだと、まだ効いていないインパルスが i−1 にまとめて効くことがある
        if (cur.stale || prev.stale || (i >= 2 && recs[i - 2].stale) || prev.clamped || cur.onGround) continue;
        const models = getPlayerAxisModels(prev.medium, prev.velocity.y, prev.onGround);
        const r = sub(cur.velocity, prev.next);
        for (const a of AXES) {
          const I = prev.impulse[a];
          if (Math.abs(I) < 0.02) continue;
          const e = models[a].efficiency * I;
          const b = bins.findIndex((edge, idx) => Math.abs(I) >= edge && Math.abs(I) < bins[idx + 1]);
          if (b >= 0) samples[a === "y" ? "v" : "h"].push({ r: r[a], e, b });
          caseRatios.push(1 + r[a] / e);
        }
      }
      clamped += recs.filter((r) => r.clamped).length;
      stale += staleCount(recs);
      total += recs.length;
      const res = residualStats(recs);
      out.line(
        `${run.testCase.label}: 差 最大 ${m(Math.max(res.x.maxAbs, res.y.maxAbs, res.z.maxAbs)).replace("+", "")} 効きの比 ${f(meanOf(caseRatios))} 古 ${staleCount(recs)}${run.note ? ` ${run.note}` : ""}`,
      );
    }
    const offset = { h: 0, v: 0 };
    const ratio: Record<"h" | "v", number[][]> = { h: bins.slice(1).map(() => []), v: bins.slice(1).map(() => []) };
    for (const g of ["h", "v"] as const) {
      const fit = linearFit(samples[g].map((x) => x.e), samples[g].map((x) => x.r));
      offset[g] = Number.isFinite(fit.intercept) ? fit.intercept : 0;
      for (const x of samples[g]) ratio[g][x.b].push(1 + (x.r - offset[g]) / x.e);
    }
    out.head("インパルスの大きさ別の効きの比（横 / 縦。一定のずれを引いた後）");
    out.line(`一定のずれ ×1000：横 ${m(offset.h)}・縦 ${m(offset.v)}`);
    for (let b = 0; b < bins.length - 1; b++) {
      const label = `${bins[b]}〜${bins[b + 1] === Infinity ? "" : bins[b + 1]}`;
      out.line(`${label}: 横 ${f(meanOf(ratio.h[b]))}(${ratio.h[b].length}) 縦 ${f(meanOf(ratio.v[b]))}(${ratio.v[b].length})`);
    }
    out.line(`上限で切った tick ${clamped}、古い読み取り ${stale}/${total}`);
    out.head("判定");
    const all = [...ratio.h.flat(), ...ratio.v.flat()];
    // 標準誤差：小さいインパルスの区間は少しの読み取りのずれで大きく動く。1 から 0.05 と標準誤差の 2 倍の両方を超えた区間だけ数える
    const se = (xs: number[]) => {
      if (xs.length < 2) return Infinity;
      const mu = meanOf(xs);
      return Math.sqrt(xs.reduce((a, x) => a + (x - mu) ** 2, 0) / (xs.length - 1) / xs.length);
    };
    const off = (xs: number[]) => xs.length > 0 && Math.abs(meanOf(xs) - 1) > Math.max(0.05, 2 * se(xs));
    const offBins = [...ratio.h, ...ratio.v].filter(off).length;
    const binText = bins
      .slice(0, -1)
      .map((edge, b) => {
        const one = (xs: number[]) => `${f(meanOf(xs))}±${f(se(xs), 2)}(${xs.length})${off(xs) ? "*" : ""}`;
        return `${edge}〜：横 ${one(ratio.h[b])}・縦 ${one(ratio.v[b])}`;
      })
      .join("、");
    const offsetText = `一定のずれ 横 ${m(offset.h)}・縦 ${m(offset.v)}`;
    if (offBins > 0) out.line(`効きが大きさで変わる（* が外れた区間。${binText}、${offsetText}）→ モデルに大きさの項を足す`);
    else if (Math.abs(offset.h) > 0.003 || Math.abs(offset.v) > 0.003) out.line(`効きは一定（${f(meanOf(all))}）。インパルスと関係ない一定のずれがある（${offsetText}）→ 抗力・重力・読み取りの片寄りを見る`);
    else if (Math.abs(meanOf(all) - 1) > 0.03) out.line(`効きが一定でずれている（${f(meanOf(all))}）→ 効きの定数を直す`);
    else out.line(`予想どおり（効きの比 ${f(meanOf(all))}）`);
  },
};

// ---------------------------------------------------------------- 1-5

export const test1_5: MotionTest = {
  id: "t1_5",
  tag: "1-5",
  title: "接地・着地・離陸・水面の境目",
  settled: "v1.0.10054・v1.0.470 で今・前・次の差が 7% 以内（87/83/89・68/70/69）。モデルを選ぶ時点は今のままでよい",
  cases: () => {
    const vel = (v: Vector3, axes: "xyz" | "xz" | "y" = "xyz"): MotionTestCase["contribute"] => (_ctx, _snap, out) =>
      out.target({ axes, approach: rampVelocity(v) });
    return [
      {
        label: "着地",
        ticks: 40,
        start: { x: 0.5, y: 3, z: 0.5 },
        blocks: platform(STONE),
        kick: { x: 0, y: -0.3, z: 0 },
        contribute: vel({ x: 0.3, y: 0, z: 0 }, "xz"),
      },
      {
        label: "離陸",
        ticks: 40,
        start: AIR_START,
        blocks: platform(STONE),
        contribute: (ctx, snap, out) => {
          if (ctx.t >= 10 && ctx.t <= 12) vel({ x: 0, y: 0.5, z: 0 }, "y")!(ctx, snap, out);
        },
      },
      { label: "床を滑る", ticks: 30, start: AIR_START, blocks: platform(STONE), contribute: vel({ x: 0.3, y: 0, z: 0 }, "xz") },
      { label: "氷を滑る", ticks: 30, start: AIR_START, blocks: platform(ICE), contribute: vel({ x: 0.3, y: 0, z: 0 }, "xz") },
      { label: "水面を上へ", ticks: 30, start: TANK_START, blocks: waterTank(), contribute: vel({ x: 0, y: 0.2, z: 0 }) },
      { label: "水面を下へ", ticks: 45, start: { x: 0.5, y: 7, z: 0.5 }, blocks: waterTank(), contribute: vel({ x: 0, y: -0.2, z: 0 }) },
    ];
  },
  report: (out, runs) => {
    out.head("境目の前後 3 tick の、予測と実測の差の大きさ ×1000。モデルを選ぶ状態：今（インパルスを決めた tick）/前/次");
    const totals = { cur: [] as number[], prev: [] as number[], next: [] as number[] };
    for (const run of runs) {
      const recs = run.records;
      const boundaries: number[] = [];
      for (let i = 1; i < recs.length; i++) {
        if (recs[i].onGround !== recs[i - 1].onGround || recs[i].medium.inWater !== recs[i - 1].medium.inWater) boundaries.push(i);
      }
      const window = new Set<number>();
      for (const b of boundaries) for (let j = b - 3; j <= b + 3; j++) if (j >= 2 && j < recs.length) window.add(j);
      const errs = { cur: [] as number[], prev: [] as number[], next: [] as number[] };
      const outside: number[] = [];
      for (let j = 2; j < recs.length; j++) {
        const a = recs[j];
        const p = recs[j - 1];
        const pp = recs[j - 2];
        if (a.stale || p.stale) continue;
        const consecutive = Math.abs(pp.impulse.y) > 1e-9;
        const predict = (state: MotionTestRecord) =>
          predictAxisModelVelocity(
            getPlayerAxisModels(state.medium, p.velocity.y, state.onGround, consecutive ? {} : { holdGravityBias: 0 }),
            p.velocity,
            p.impulse,
          );
        const e = (state: MotionTestRecord) => len(sub(a.velocity, predict(state)));
        if (window.has(j)) {
          errs.cur.push(e(p));
          errs.prev.push(e(pp));
          errs.next.push(e(a));
        } else {
          outside.push(e(p));
        }
      }
      totals.cur.push(...errs.cur);
      totals.prev.push(...errs.prev);
      totals.next.push(...errs.next);
      out.line(
        `${run.testCase.label}: 境目 ${boundaries.length} 回、今 ${m(meanOf(errs.cur)).replace("+", "")} 前 ${m(meanOf(errs.prev)).replace("+", "")} 次 ${m(meanOf(errs.next)).replace("+", "")}（${errs.cur.length} tick）、境目の外 ${m(meanOf(outside)).replace("+", "")}${run.note ? ` ${run.note}` : ""}`,
      );
    }
    out.head("判定");
    const c = meanOf(totals.cur);
    const p = meanOf(totals.prev);
    const n = meanOf(totals.next);
    out.line(`全体：今 ${m(c).replace("+", "")} 前 ${m(p).replace("+", "")} 次 ${m(n).replace("+", "")}`);
    if (c <= p && c <= n) out.line("予想どおり（今の作りがいちばん小さい）");
    else out.line(`${p < n ? "前" : "次"}の状態のほうが合う → solver でモデルを選ぶ時点を変える`);
  },
};

// ---------------------------------------------------------------- P-1

const P1_PHASES = ["何もしない", "W", "S", "A", "D", "ジャンプ", "スニーク", "ダッシュ + W"];
const P1_PHASE_TICKS = 60;

export const testP1: MotionTest = {
  id: "p1",
  tag: "P-1",
  title: "入力中の点保持・速度の目標",
  input: true,
  cases: () => {
    const messages = P1_PHASES.map((p, i) => ({ at: i * P1_PHASE_TICKS, text: `次：${p}（3 秒）` }));
    const ticks = P1_PHASES.length * P1_PHASE_TICKS;
    return [
      {
        label: "点保持",
        ticks,
        start: AIR_START,
        prompt: "合図に合わせて押してください",
        messages,
        settleTicks: 40,
        contribute: (ctx, snap, out) => hold(ctx.start)!(ctx, snap, out),
      },
      {
        label: "速度の目標 0",
        ticks,
        start: AIR_START,
        prompt: "合図に合わせて押してください",
        messages,
        settleTicks: 40,
        contribute: (_ctx, _snap, out) => out.target({ axes: "xyz", approach: rampVelocity(ZERO) }),
      },
    ];
  },
  report: (out, runs) => {
    out.head("各段の後半 2 秒。差 = 予測と実測の差 ×1000（前・右は視線の向き）、誤差 = 点保持の位置の誤差");
    for (const run of runs) {
      out.line(`${run.testCase.label}${run.note ? ` ${run.note}` : ""}`);
      const recs = run.records;
      const res = residuals(recs);
      for (let p = 0; p < P1_PHASES.length; p++) {
        const from = p * P1_PHASE_TICKS + 20;
        const to = (p + 1) * P1_PHASE_TICKS;
        const fwd: number[] = [];
        const right: number[] = [];
        const vert: number[] = [];
        for (const r of res) {
          if (r.i < from || r.i >= to) continue;
          const view = recs[r.i].view;
          const fw = norm({ x: view.x, y: 0, z: view.z });
          const rt = { x: -fw.z, y: 0, z: fw.x };
          fwd.push(dotV(r.r, fw));
          right.push(dotV(r.r, rt));
          vert.push(r.r.y);
        }
        const win = recs.filter((r) => r.t >= from && r.t < to);
        const target = addV(run.base, run.testCase.start);
        const errors = win.map((r) => len(sub(r.location, target)));
        const inputs = win.map((r) => r.input).filter((v): v is { x: number; y: number } => v !== null);
        const ix = meanOf(inputs.map((v) => v.x));
        const iy = meanOf(inputs.map((v) => v.y));
        const err = stats(errors);
        out.line(
          `${P1_PHASES[p]}: 差 前 ${m(meanOf(fwd))} 右 ${m(meanOf(right))} 縦 ${m(meanOf(vert))}` +
            (run.testCase.label === "点保持" ? `、誤差 ${f(err.mean)}（最大 ${f(err.max)}）` : "") +
            `、入力 (${f(ix, 2)}, ${f(iy, 2)})`,
        );
      }
    }
    out.head("判定：点保持の誤差が 0.1 以内、差が入力の向きに約 20 以下なら予想どおり");
  },
};

// ---------------------------------------------------------------- 3-1

interface BridgeMeta {
  pattern: string;
  raw: boolean;
}

const BRIDGE_PATTERNS: { name: string; impulse: (t: number) => Vector3 }[] = [
  { name: "縦 毎 tick 0.05", impulse: () => ({ x: 0, y: 0.05, z: 0 }) },
  { name: "横と縦を交互 0.1", impulse: (t) => (t % 2 === 0 ? { x: 0.1, y: 0, z: 0 } : { x: 0, y: 0.1, z: 0 }) },
  { name: "2 tick に 1 回 縦 0.1", impulse: (t) => (t % 2 === 0 ? { x: 0, y: 0.1, z: 0 } : { x: 0, y: 0, z: 0 }) },
];

/**
 * 橋渡し（移す計画の段階 1）：今の計算のインパルスを、直接加えるのと、システムの生のインパルス（addImpulseRaw）で
 * 加えるのとで、同じ動きになるか。システムが加えたインパルスがそのままか（損失の補正を足していないか）も見る。
 */
export const test3_1: MotionTest = {
  id: "t3_1",
  tag: "3-1",
  title: "橋渡し（生のインパルスをそのまま通す）",
  cases: () =>
    BRIDGE_PATTERNS.flatMap((p) =>
      [false, true].map(
        (raw): MotionTestCase => ({
          label: `${p.name} ${raw ? "システム経由" : "直接"}`,
          meta: { pattern: p.name, raw } as unknown as Record<string, unknown>,
          ticks: 40,
          start: AIR_START,
          ...(raw
            ? { contribute: (ctx, _snap, out) => out.addImpulseRaw(p.impulse(ctx.t)) }
            : { direct: (ctx) => p.impulse(ctx.t) }),
        }),
      ),
    ),
  report: (out, runs) => {
    out.head("×1000。差 = 予測と実測の差の平均（縦・横）、ずれ = システムが加えたインパルスと、渡したインパルスの差の最大");
    const verdicts: string[] = [];
    for (const p of BRIDGE_PATTERNS) {
      const pick = (raw: boolean) => runs.find((r) => {
        const meta = r.testCase.meta as unknown as BridgeMeta;
        return meta.pattern === p.name && meta.raw === raw;
      });
      const direct = pick(false);
      const viaSystem = pick(true);
      if (!direct || !viaSystem) continue;
      const line = (run: CaseRun) => {
        const s = residualStats(run.records);
        return { y: s.y.mean, h: (s.x.mean + s.z.mean) / 2 };
      };
      const d = line(direct);
      const v = line(viaSystem);
      const gap = Math.max(
        ...viaSystem.records.map((r) => len(sub(r.impulse, p.impulse(r.t)))),
      );
      out.line(`${p.name}: 直接 縦 ${m(d.y)} 横 ${m(d.h)}、システム経由 縦 ${m(v.y)} 横 ${m(v.h)}、ずれ ${m(gap).replace("+", "")}`);
      const ok = gap < 1e-6 && Math.abs(d.y - v.y) <= 0.0005 && Math.abs(d.h - v.h) <= 0.0005;
      verdicts.push(
        `${p.name}: ${ok ? "予想どおり" : "予想と違う → solver の生のインパルスの扱い（段階 0-1）を見直す"}（縦の差 ${m(v.y - d.y)}、ずれ ${m(gap).replace("+", "")}）`,
      );
    }
    out.head("判定（ずれ 0、直接とシステム経由の差の平均が 0.5 以内なら予想どおり）");
    for (const v of verdicts) out.line(v);
  },
};

export const MODEL_TESTS: MotionTest[] = [test1_1, test1_2, test1_3, test1_4, test1_5, testP1, test2_6, test3_1];
