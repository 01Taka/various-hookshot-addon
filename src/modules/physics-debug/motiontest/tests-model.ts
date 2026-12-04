import type { Vector3 } from "@minecraft/server";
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
}

function emptyLoss(): LossSamples {
  return { weak: { f: [], c: [], o: [] }, raw: { f: [], c: [], o: [] }, offY: { c: [], f: [] } };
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
    if (cur.stale || prev.stale || cur.onGround || prev.onGround) continue;
    const diff = sub(prev.next, cur.velocity);
    for (const a of axes) {
      const I = prev.impulse[a];
      if (I !== 0) {
        const cls = pp.impulse[a] !== 0 ? "c" : !isZeroV(pp.impulse) ? "o" : "f";
        s.weak[cls].push(diff[a] * Math.sign(I));
        s.raw[cls].push(diff[a]);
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
    out.offY.f.push(...s.offY.f);
  }
  return out;
}

export const test1_1: MotionTest = {
  id: "t1_1",
  tag: "1-1",
  title: "続けて加えたときの損失",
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
    out.line(
      Math.abs(vc - 0.0032) < 0.001 || Math.abs(vRaw - 0.0032) < 0.001
        ? `空中の縦の続：予想どおり（約 3.2）。弱める向き ${m(vc)}、下向き ${m(vRaw)}（反転したケースで、大きいほうが損失の向き）`
        : `空中の縦の続：予想と違う（弱める向き ${m(vc)}、下向き ${m(vRaw)}）→ 補正の値を直す`,
    );
    const hc = meanOf(airH.weak.c);
    out.line(Math.abs(hc) < 0.0005 ? `空中の横：予想どおり（${m(hc)}）` : `空中の横にも損失（${m(hc)}）→ 軸ごとの補正にする`);
    const wv = meanOf(summary("water:縦").weak.c);
    const wh = meanOf(summary("water:横").weak.c);
    out.line(
      Math.abs(wv) < 0.0005 && Math.abs(wh) < 0.0005
        ? `水中：予想どおり（縦 ${m(wv)}、横 ${m(wh)}）`
        : `水中にも損失（縦 ${m(wv)}、横 ${m(wh)}）→ 媒質ごとの補正にする`,
    );
    const vf = meanOf([...airV.weak.f, ...airH.weak.f]);
    out.line(Math.abs(vf) < 0.0005 ? `初：予想どおり（${m(vf)}）` : `初めて加えた tick にも損失（${m(vf)}）→ 判定を直す`);
    const vo = meanOf(airV.weak.o);
    out.line(
      Number.isNaN(vo) || Math.abs(vo) < 0.001
        ? `他（前はほかの軸だけ）：損失なし（${m(vo)}）`
        : `他でも損失（${m(vo)}）→ 「前の tick にどれかの軸へ加えたか」で判定する`,
    );
    const offY = meanOf(summary("air:横").offY.c);
    if (Math.abs(offY) >= 0.001) out.line(`横だけ加えたときに縦がずれる（${m(offY)}）→ 判定を全体にする`);
    const byMag = mags.map((g) => meanOf(summary(`air:縦:${g}`).weak.c)).filter(Number.isFinite);
    if (byMag.length > 1 && Math.max(...byMag) - Math.min(...byMag) > 0.0015) {
      out.line("縦の損失が大きさで変わる → 割合の補正を考える");
    }
  },
};

// ---------------------------------------------------------------- 1-2

export const test1_2: MotionTest = {
  id: "t1_2",
  tag: "1-2",
  title: "システム外の applyImpulse が混ざる",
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
        if (cur.stale || prev.stale) continue;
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
    out.line(`前の前にシステムが加えた（補正あり）: ${withN(known)}`);
    out.line(`前の前は外だけ（システムは知らない）: ${withN(unknown)}`);
    out.line(`前の前は何も加えていない: ${withN(none)}`);
    const u = meanOf(unknown);
    out.line(
      Math.abs(u + 0.0032) < 0.0012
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
  cases: () => {
    const e = wall(WALL_DIRS[0], 0);
    return [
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
  },
  report: (out, runs) => {
    out.head("古 = 古い読み取り、予 = 予測を使った tick。位置の差 = 次の新しい読み取りと（予測した位置 + 狙った速度）の差 ×1000");
    const verdicts: string[] = [];
    for (const run of runs) {
      const recs = run.records;
      const predErr: number[] = [];
      const predErrY: number[] = [];
      const baseErr: number[] = [];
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
        }
      }
      const p = stats(predErr);
      out.line(
        `${run.testCase.label}: 古 ${staleCount(recs)}/${recs.length} 予 ${recs.filter((r) => r.predicted).length}` +
          ` 位置の差 平均 ${m(p.mean)} 最大 ${m(p.max)}・縦 ${m(meanOf(predErrY))}（予測なし ${m(meanOf(baseErr))}） 誤判定 ${falsePositive}${run.note ? ` ${run.note}` : ""}`,
      );
      const ok = !(p.mean > 0.05) && falsePositive === 0;
      // 1 tick 分の重力（バニラで約 −78）だけ下にずれるなら、古い読み取りの tick に加えたインパルスが効いていない
      const y = meanOf(predErrY);
      const gravityTick = y < -0.05 && y > -0.11 && Math.abs(y) > p.mean * 0.7;
      verdicts.push(
        `${run.testCase.label}: ${ok ? "予想どおり" : gravityTick ? "予想と違う → 下へ 1 tick 分の重力だけずれる（古い読み取りの tick のインパルスが効いていない）" : "予想と違う → 判定の決まり・予測を続ける tick 数を直す"}（予測 ${predErr.length} 回、位置の差 平均 ${m(p.mean)}・縦 ${m(y)}、誤判定 ${falsePositive}）`,
      );
    }
    out.head("判定（位置の差が 50 以下・誤判定 0 なら予想どおり）");
    for (const v of verdicts) out.line(v);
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
    const ratio: Record<"h" | "v", number[][]> = { h: bins.slice(1).map(() => []), v: bins.slice(1).map(() => []) };
    let clamped = 0;
    let stale = 0;
    let total = 0;
    for (const run of runs) {
      const recs = run.records;
      const caseRatios: number[] = [];
      for (let i = 1; i < recs.length; i++) {
        const prev = recs[i - 1];
        const cur = recs[i];
        if (cur.stale || prev.stale || prev.clamped || cur.onGround) continue;
        const models = getPlayerAxisModels(prev.medium, prev.velocity.y, prev.onGround);
        const r = sub(cur.velocity, prev.next);
        for (const a of AXES) {
          const I = prev.impulse[a];
          if (Math.abs(I) < 0.02) continue;
          const k = 1 + r[a] / (models[a].efficiency * I);
          const b = bins.findIndex((edge, idx) => Math.abs(I) >= edge && Math.abs(I) < bins[idx + 1]);
          if (b >= 0) ratio[a === "y" ? "v" : "h"][b].push(k);
          caseRatios.push(k);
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
    out.head("インパルスの大きさ別の効きの比（横 / 縦）");
    for (let b = 0; b < bins.length - 1; b++) {
      const label = `${bins[b]}〜${bins[b + 1] === Infinity ? "" : bins[b + 1]}`;
      out.line(`${label}: 横 ${f(meanOf(ratio.h[b]))}(${ratio.h[b].length}) 縦 ${f(meanOf(ratio.v[b]))}(${ratio.v[b].length})`);
    }
    out.line(`上限で切った tick ${clamped}、古い読み取り ${stale}/${total}`);
    out.head("判定");
    const all = [...ratio.h.flat(), ...ratio.v.flat()];
    const byBin = [...ratio.h, ...ratio.v].map(meanOf).filter(Number.isFinite);
    const binText = bins
      .slice(0, -1)
      .map((edge, b) => `${edge}〜：横 ${f(meanOf(ratio.h[b]))}・縦 ${f(meanOf(ratio.v[b]))}`)
      .join("、");
    if (byBin.length && Math.max(...byBin) - Math.min(...byBin) > 0.05) out.line(`効きが大きさで変わる（${binText}）→ モデルに大きさの項を足す`);
    else if (Math.abs(meanOf(all) - 1) > 0.03) out.line(`効きが一定でずれている（${f(meanOf(all))}）→ 効きの定数を直す`);
    else out.line(`予想どおり（効きの比 ${f(meanOf(all))}）`);
  },
};

// ---------------------------------------------------------------- 1-5

export const test1_5: MotionTest = {
  id: "t1_5",
  tag: "1-5",
  title: "接地・着地・離陸・水面の境目",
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
