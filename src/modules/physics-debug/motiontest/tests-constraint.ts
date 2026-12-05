import { STALE_SKIP_WEIGHT } from "../../../lib/addon-utils/physics/correction.constants";
import type { Vector3 } from "@minecraft/server";
import {
  keepToward,
  proportional,
  readPlayerMedium,
} from "../../../lib/addon-utils";
import { HoldController } from "../../../lib/addon-utils/physics-legacy";
import { calculateRigidHookshot } from "../../hookshot/hooks/rigid/math";
import { rigidHookshotConfig } from "../../hookshot/hooks/rigid/config";
import { calculateRodHookshot } from "../../hookshot/hooks/rod/math";
import { getAirDrag } from "../../hookshot/math/physics-utils";
import type { MotionOutput, MotionSnapshot } from "../../../lib/addon-utils";
import {
  addV,
  dotV,
  f,
  len,
  linearFit,
  m,
  norm,
  residuals,
  rms,
  scaleV,
  signFlips,
  staleCount,
  stats,
  sub,
} from "./analysis";
import type { CaseContext, CaseRun, MotionTest, MotionTestCase, MotionTestRecord } from "./harness";
import { AIR_START, platform, STONE } from "./scenes";

/** 優先度 2（制約）と P-2・P-3 の検証。今のフックショットの計算（ロッド・剛体・HoldController）と比べる */

const X: Vector3 = { x: 1, y: 0, z: 0 };
const UP: Vector3 = { x: 0, y: 1, z: 0 };
const ROD_BAUMGARTE = 0.15;
const RIGID_BAUMGARTE = rigidHookshotConfig.baumgarteFactor ?? 0.15;
const RIGID_GAIN = rigidHookshotConfig.physics.radialCorrectionGain;

function meanOf(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN;
}

function reject(v: Vector3, n: Vector3): Vector3 {
  return sub(v, scaleV(n, dotV(v, n)));
}

function anchorOf(ctx: CaseContext): Vector3 {
  return ctx.data.anchor as Vector3;
}

function legacyRod(length: number): MotionTestCase["direct"] {
  return (ctx) => calculateRodHookshot(ctx.player, anchorOf(ctx), length, ROD_BAUMGARTE);
}

function legacyRigid(length: number): MotionTestCase["direct"] {
  return (ctx) =>
    calculateRigidHookshot(ctx.player, anchorOf(ctx), length, {
      isReelingIn: false,
      enableSteering: false,
      hasAeroVest: false,
      aboveAnchorTicks: 0,
      baumgarteFactor: RIGID_BAUMGARTE,
      physics: rigidHookshotConfig.physics,
      steering: rigidHookshotConfig.steering,
      swingPumpAccel: 0,
    });
}

/**
 * フックショットの抗力（横は getAirDrag：0.99、速いと強くなる。縦はバニラの 0.98）。今のロッド・剛体はこの抗力で
 * 目標速度を決めているので、システムの側も同じ抗力を指定して比べる（移すときも同じ指定になる）
 */
function hookDrag(snap: MotionSnapshot, out: MotionOutput): void {
  const v = snap.velocity;
  out.drag({ value: { y: 0.98, xz: getAirDrag(Math.hypot(v.x, v.y, v.z)) }, method: "override" }, "active");
}

function surface(length: number, strength = ROD_BAUMGARTE, velocityGain?: number): MotionTestCase["contribute"] {
  return (ctx, snap, out) => {
    hookDrag(snap, out);
    out.constraint({
      shape: { kind: "sphereSurface", center: anchorOf(ctx), radius: length },
      strength,
      velocityGain,
    });
  };
}

function inside(length: number, strength = RIGID_BAUMGARTE, velocityGain = RIGID_GAIN): MotionTestCase["contribute"] {
  return (ctx, snap, out) => {
    hookDrag(snap, out);
    out.constraint({
      shape: { kind: "sphereInside", center: anchorOf(ctx), radius: length },
      strength,
      velocityGain,
    });
  };
}

/** アンカーを始めた位置からのずれで決める */
function anchorAt(offset: Vector3): (ctx: CaseContext) => void {
  return (ctx) => {
    ctx.data.anchor = addV(ctx.start, offset);
  };
}

interface RopeResult {
  errors: number[];
  meanAbs: number;
  max: number;
  min: number;
  flips: number;
  amps: number[];
  shadowDiff: number;
}

function ropeOf(
  recs: { location: Vector3; velocity: Vector3; shadowImpulse?: Vector3 | null; impulse?: Vector3 }[],
  anchor: Vector3,
  length: number,
): RopeResult {
  const errors = recs.map((r) => len(sub(r.location, anchor)) - length);
  const amps: number[] = [];
  for (let i = 1; i < recs.length; i++) {
    const a = recs[i - 1].velocity.x;
    const b = recs[i].velocity.x;
    if (a !== 0 && Math.sign(a) !== Math.sign(b)) amps.push(Math.abs(recs[i].location.x - anchor.x));
  }
  const s = stats(errors);
  const shadow = recs.filter((r) => r.shadowImpulse && r.impulse).map((r) => len(sub(r.shadowImpulse!, r.impulse!)));
  return {
    errors,
    meanAbs: meanOf(errors.map(Math.abs)),
    max: s.max,
    min: s.min,
    flips: signFlips(errors, 0.005),
    amps,
    shadowDiff: meanOf(shadow),
  };
}

function rope(run: CaseRun, length: number): RopeResult {
  return ropeOf(run.records, run.data.anchor as Vector3, length);
}

/** 同じケースを理想のエンジンで回したもの（simulate のとき） */
function simRope(run: CaseRun, length: number): RopeResult | null {
  return run.sim ? ropeOf(run.sim, run.data.anchor as Vector3, length) : null;
}

function decayOf(r: RopeResult): number {
  return r.amps.length > 1 ? Math.pow(r.amps[r.amps.length - 1] / r.amps[0], 1 / (r.amps.length - 1)) : NaN;
}

function ropeLine(label: string, r: RopeResult, note: string): string {
  const first = r.amps[0];
  const last = r.amps[r.amps.length - 1];
  const decay = r.amps.length > 1 ? Math.pow(last / first, 1 / (r.amps.length - 1)) : NaN;
  const shadow = Number.isFinite(r.shadowDiff) ? ` 裏のシステムとの差 ${m(r.shadowDiff).replace("+", "")}` : "";
  return (
    `${label}: 長さの誤差 平均 ${m(r.meanAbs).replace("+", "")} 最大 ${m(r.max)} 最小 ${m(r.min)} 震え ${r.flips}` +
    ` 振れ幅 ${f(first, 2)}→${f(last, 2)}（${r.amps.length} 回、1 回ごと ×${f(decay)}）${shadow}${note ? ` ${note}` : ""}`
  );
}

// ---------------------------------------------------------------- 2-1

export const test2_1: MotionTest = {
  id: "t2_1",
  tag: "2-1",
  title: "sphereSurface の振り子",
  settled:
    "v1.0.485 で減り方 実機 ×0.892・シミュレーター ×0.894。長さの誤差 show 14.4・mix 5.0・skip 25.8 で mix がいちばん良いが、2-4 は show。どちらも小さい（0.005〜0.014 ブロック）ので既定は show のまま",
  cases: () => {
    const common = { ticks: 200, start: AIR_START, kick: { x: 0.5, y: 0, z: 0 }, onStart: anchorAt({ x: 0, y: 4, z: 0 }) };
    return [
      { label: "システム", ...common, contribute: surface(4), simulate: true },
      // 古い読み取りの見方の重みを変えたシステム（長さの誤差を比べる）
      ...STALE_VARIANTS.map((v) => ({ label: `システム ${v.name}`, ...common, contribute: surface(4), solveOptions: { staleSkipWeight: v.weight } })),
      { label: "今のロッド", ...common, contribute: surface(4), direct: legacyRod(4), shadow: true },
    ];
  },
  report: (out, runs) => {
    out.head("×1000（振れ幅はブロック）。震え = 長さの誤差の符号の反転の回数");
    const results = runs.map((run) => ({
      label: run.testCase.label,
      r: rope(run, 4),
      note: run.note,
      sim: simRope(run, 4),
      stale: `${staleCount(run.records)}/${run.records.length}`,
    }));
    for (const { label, r, note, sim } of results) {
      out.line(ropeLine(label, r, note));
      if (sim) out.line(ropeLine(`${label}（シミュレーター）`, sim, ""));
    }
    const sysRun = results.find((x) => x.label === "システム");
    const old = results.find((x) => x.label === "今のロッド")?.r;
    if (sysRun) {
      const sys = sysRun.r;
      const sim = sysRun.sim;
      out.head("判定（システムの振れ幅の減り方が、理想のエンジンで回したシミュレーターと 0.05 以内なら予想どおり）");
      if (sysRun.note) out.line(`システム：${sysRun.note}（やり直す）`);
      else if (sim) {
        const gap = decayOf(sys) - decayOf(sim);
        out.line(
          Math.abs(gap) <= 0.05
            ? `予想どおり（振れ幅 1 回ごと 実機 ×${f(decayOf(sys))}、シミュレーター ×${f(decayOf(sim))}。減るのは抗力の分）`
            : `実機のほうが${gap < 0 ? "速く減る" : "減らない"}（実機 ×${f(decayOf(sys))}、シミュレーター ×${f(decayOf(sim))}）→ 古い読み取り・インパルスの効き（2-6・1-1）を疑う`,
        );
        // 古い読み取りの数も出す（長さの誤差は回ごとに 4.5〜54.8 と揺れ、古い読み取りの多さで変わるかを見る）
        out.line(`長さの誤差 実機 ${m(sys.meanAbs).replace("+", "")}、シミュレーター ${m(sim.meanAbs).replace("+", "")}、震え ${sys.flips}/${sim.flips}、古 ${sysRun.stale}`);
      }
      const variants = results.filter((x) => x.label === "システム" || x.label.startsWith("システム "));
      if (variants.length > 1) {
        out.line(
          staleWeightVerdict(
            "古い読み取りの見方（長さの誤差）",
            variants.map((x) => ({ weight: staleWeightOf(runs.find((r) => r.testCase.label === x.label)!.testCase), value: x.r.meanAbs })),
          ),
        );
      }
      if (old) {
        out.line(
          `参考：今のロッド 誤差 ${m(old.meanAbs).replace("+", "")}、震え ${old.flips}、振れ幅 1 回ごと ×${f(decayOf(old))}（システムは 誤差 ${m(sys.meanAbs).replace("+", "")}、震え ${sys.flips}）`,
        );
      }
    }
  },
};

// ---------------------------------------------------------------- 2-2

interface SnapResult {
  overshoot: number;
  bounce: number;
  maxCorrection: number;
  retention: number;
  tautTick: number;
}

function snap(run: CaseRun, length: number, system: boolean): SnapResult {
  const anchor = run.data.anchor as Vector3;
  const recs = run.records;
  const errors = recs.map((r) => len(sub(r.location, anchor)) - length);
  const k = errors.findIndex((e) => e >= -0.01);
  const radial = (r: MotionTestRecord) => dotV(r.velocity, norm(sub(r.location, anchor)));
  const tangent = (r: MotionTestRecord) => len(reject(r.velocity, norm(sub(r.location, anchor))));
  let bounce = NaN;
  let maxCorrection = NaN;
  let retention = NaN;
  if (k >= 0) {
    const after = recs.slice(k, k + 6);
    bounce = Math.min(...after.map(radial));
    maxCorrection = system
      ? Math.max(...recs.map((r) => len(r.constraintImpulse)))
      : Math.max(...recs.slice(k, k + 4).map((r) => len(r.impulse)));
    if (k >= 1 && recs[k + 2]) {
      // 張る前の接線は、張った tick の法線で測る
      const nk = norm(sub(recs[k].location, anchor));
      retention = tangent(recs[k + 2]) / Math.max(1e-6, len(reject(recs[k - 1].velocity, nk)));
    }
  }
  return { overshoot: Math.max(...errors), bounce, maxCorrection, retention, tautTick: k };
}

/** シミュレーターの超え・跳ね（2-2 と同じ数え方。直し・接線は数えない） */
function simSnap(run: CaseRun, length: number): { overshoot: number; bounce: number } | null {
  if (!run.sim) return null;
  const anchor = run.data.anchor as Vector3;
  const errors = run.sim.map((r) => len(sub(r.location, anchor)) - length);
  const k = errors.findIndex((e) => e >= -0.01);
  const bounce =
    k >= 0 ? Math.min(...run.sim.slice(k, k + 6).map((r) => dotV(r.velocity, norm(sub(r.location, anchor))))) : NaN;
  return { overshoot: Math.max(...errors), bounce };
}

export const test2_2: MotionTest = {
  id: "t2_2",
  tag: "2-2",
  title: "sphereInside で外へ飛び出す",
  settled: "v1.0.475 で 0.3・0.8・1.5 とも予想どおり（初速が見えるまで待つようにしてから）。v1.0.470 でも 0.8 は予想どおり",
  cases: () => {
    const cases: MotionTestCase[] = [];
    for (const v of [0.3, 0.8, 1.5]) {
      const common = { ticks: 40, start: AIR_START, kick: { x: v, y: 0, z: v * 0.5 }, onStart: anchorAt({ x: -2, y: 0, z: 0 }) };
      cases.push({ label: `システム ${v}`, meta: { system: true }, ...common, contribute: inside(4), simulate: true });
      cases.push({
        label: `今の剛体 ${v}`,
        meta: { system: false },
        ...common,
        contribute: inside(4),
        direct: legacyRigid(4),
        shadow: true,
      });
    }
    return cases;
  },
  report: (out, runs) => {
    out.head("×1000。超え = 長さを超えた量の最大、跳ね = 張った後 5 tick の動径の速さの最小（負で内向き）、直し = 1 tick に直した量の最大、接線 = 接線の速さが残った割合。（）はシミュレーター");
    const rows: { label: string; r: SnapResult; note: string; sim: { overshoot: number; bounce: number } | null }[] = [];
    for (const run of runs) {
      const r = snap(run, 4, (run.testCase.meta as { system: boolean }).system);
      const sim = simSnap(run, 4);
      rows.push({ label: run.testCase.label, r, note: run.note, sim });
      out.line(
        `${run.testCase.label}: 張った tick ${r.tautTick} 超え ${m(r.overshoot)}${sim ? `（${m(sim.overshoot)}）` : ""} 跳ね ${m(r.bounce)}${sim ? `（${m(sim.bounce)}）` : ""} 直し ${m(r.maxCorrection).replace("+", "")} 接線 ${f(r.retention, 2)}${run.note ? ` ${run.note}` : ""}`,
      );
    }
    out.head("判定");
    for (const v of ["0.3", "0.8", "1.5"]) {
      const sysRow = rows.find((x) => x.label === `システム ${v}`);
      const s = sysRow?.r;
      // 跳ねは、理想のエンジンでも出る分（velocityGain で残した勢い・円弧の直し）を引いて見る
      const simBounce = sysRow?.sim && Number.isFinite(sysRow.sim.bounce) ? Math.min(0, sysRow.sim.bounce) : 0;
      const o = rows.find((x) => x.label === `今の剛体 ${v}`)?.r;
      if (!s || !o) continue;
      const bad = [
        s.tautTick < 0 ? "張らなかった" : "",
        s.overshoot > o.overshoot + 0.01 ? `超え ${m(s.overshoot)}（今 ${m(o.overshoot)}）` : "",
        s.bounce < simBounce - 0.05 ? `跳ね ${m(s.bounce)}（シミュレーター ${m(simBounce)}）` : "",
        !(s.retention > 0.8) ? `接線 ${f(s.retention, 2)}` : "",
      ].filter(Boolean);
      const notes = [
        ...new Set(
          [rows.find((x) => x.label === `システム ${v}`), rows.find((x) => x.label === `今の剛体 ${v}`)]
            .map((x) => x?.note)
            .filter((n): n is string => Boolean(n)),
        ),
      ];
      out.line(
        `${v}: ${notes.length ? "やり直す" : bad.length ? `予想と違う（${bad.join("、")}）→ 張った瞬間の削り方を直す` : "予想どおり"}` +
          `（超え ${m(s.overshoot)}/今 ${m(o.overshoot)}、跳ね ${m(s.bounce)}、接線 ${f(s.retention, 2)}）${notes.length ? ` ${notes.join("・")}` : ""}`,
      );
    }
  },
};

// ---------------------------------------------------------------- 2-3

interface SweepMeta {
  shape: "rod" | "rigid";
  legacy: boolean;
  strength: number;
  velocityGain: number;
}

export const test2_3: MotionTest = {
  id: "t2_3",
  tag: "2-3",
  title: "今の値で同じ戻り方になるか",
  settled: "v1.0.474 でロッド形の今の値 0.15/1 がいちばん近い。システムはわざと今のロッドと違う動きにしたので、これ以上の読み替えは要らない",
  cases: () => {
    const rodCommon = { ticks: 100, start: AIR_START, kick: { x: 0.5, y: 0, z: 0 }, onStart: anchorAt({ x: 0, y: 4, z: 0 }) };
    const rigidCommon = { ticks: 40, start: AIR_START, kick: { x: 0.8, y: 0, z: 0 }, onStart: anchorAt({ x: -2, y: 0, z: 0 }) };
    const cases: MotionTestCase[] = [
      { label: "今のロッド", meta: { shape: "rod", legacy: true, strength: ROD_BAUMGARTE, velocityGain: 1 }, ...rodCommon, direct: legacyRod(4) },
      {
        label: "今の剛体",
        meta: { shape: "rigid", legacy: true, strength: RIGID_BAUMGARTE, velocityGain: RIGID_GAIN },
        ...rigidCommon,
        direct: legacyRigid(4),
      },
    ];
    for (const strength of [0.15, 0.2, 0.5, 1]) {
      for (const velocityGain of [0.5, 0.7, 1]) {
        cases.push({
          label: `ロッド形 ${strength}/${velocityGain}`,
          meta: { shape: "rod", legacy: false, strength, velocityGain },
          ...rodCommon,
          contribute: surface(4, strength, velocityGain),
        });
        cases.push({
          label: `剛体形 ${strength}/${velocityGain}`,
          meta: { shape: "rigid", legacy: false, strength, velocityGain },
          ...rigidCommon,
          contribute: inside(4, strength, velocityGain),
        });
      }
    }
    return cases;
  },
  report: (out, runs) => {
    for (const shape of ["rod", "rigid"] as const) {
      const legacy = runs.find((r) => (r.testCase.meta as unknown as SweepMeta).shape === shape && (r.testCase.meta as unknown as SweepMeta).legacy);
      if (!legacy) continue;
      const base = rope(legacy, 4).errors;
      out.head(`${shape === "rod" ? "ロッド形（sphereSurface）" : "剛体形（sphereInside）"}：今の計算との差 ×1000（長さの誤差の二乗平均）`);
      const rows: { meta: SweepMeta; diff: number; own: RopeResult }[] = [];
      for (const run of runs) {
        const meta = run.testCase.meta as unknown as SweepMeta;
        if (meta.shape !== shape || meta.legacy) continue;
        const own = rope(run, 4);
        const n = Math.min(base.length, own.errors.length);
        const diff = rms(own.errors.slice(0, n).map((e, i) => e - base[i]));
        rows.push({ meta, diff, own });
        out.line(`${meta.strength}/${meta.velocityGain}: 差 ${m(diff).replace("+", "")} 誤差 平均 ${m(own.meanAbs).replace("+", "")} 最大 ${m(own.max)} 震え ${own.flips}`);
      }
      const legacyOwn = rope(legacy, 4);
      out.line(`今の計算: 誤差 平均 ${m(legacyOwn.meanAbs).replace("+", "")} 最大 ${m(legacyOwn.max)} 震え ${legacyOwn.flips}`);
      rows.sort((a, b) => a.diff - b.diff);
      out.line(`近い順: ${rows.slice(0, 3).map((r) => `${r.meta.strength}/${r.meta.velocityGain}（${m(r.diff).replace("+", "")}）`).join("、")}`);
      const meta = legacy.testCase.meta as unknown as SweepMeta;
      const current = rows.find((r) => r.meta.strength === meta.strength && r.meta.velocityGain === meta.velocityGain);
      if (current) {
        const rank = rows.indexOf(current) + 1;
        out.line(
          rank === 1
            ? `判定：予想どおり（今の値 ${meta.strength}/${meta.velocityGain} がいちばん近い）`
            : `判定：今の値 ${meta.strength}/${meta.velocityGain} は ${rank} 番目 → 読み替え表を作る`,
        );
      }
    }
  },
};

// ---------------------------------------------------------------- 2-4

interface RailMeta {
  dir: Vector3;
  speed: number;
}

const RAIL_MOVE_TICKS = 50;

function railCenter(ctx: CaseContext, meta: RailMeta, t: number): Vector3 {
  return addV(anchorOf(ctx), scaleV(meta.dir, meta.speed * Math.min(t, RAIL_MOVE_TICKS)));
}

/** 既定（STALE_SKIP_WEIGHT）と並べて回す、古い読み取りの見方の重み（2-1・2-4・2-6） */
export const STALE_VARIANTS: { name: string; weight: number }[] = [
  { name: "show", weight: 0 },
  { name: "mix", weight: 0.5 },
  { name: "skip", weight: 1 },
].filter((v) => v.weight !== STALE_SKIP_WEIGHT);

/** ケースの古い読み取りの見方の重み */
export function staleWeightOf(c: MotionTestCase): number {
  return c.solveOptions?.staleSkipWeight ?? STALE_SKIP_WEIGHT;
}

/** 並べて回すために足したケースか（判定のまとめには出さない） */
export function isStaleVariant(c: MotionTestCase): boolean {
  return c.solveOptions?.staleSkipWeight !== undefined;
}

/** 重みごとの値（小さいほうが良い）から、古い読み取りの見方の判定の行を作る */
export function staleWeightVerdict(title: string, scores: { weight: number; value: number }[]): string {
  const valid = scores.filter((x) => Number.isFinite(x.value)).sort((a, b) => a.value - b.value);
  const name = (w: number) => (w === 0 ? "show" : w === 1 ? "skip" : `mix ${w}`);
  const detail = scores.map((x) => `${name(x.weight)} ${m(x.value).replace("+", "")}`).join("・");
  if (valid.length < 2) return `${title}：比べられない（${detail}）`;
  const [best, second] = valid;
  // 差が 0.7 倍より小さくない、または 0.002 ブロック（×1000 で 2）より小さいときは、はっきりしない
  const clear = best.value < second.value * 0.7 && second.value - best.value > 0.002;
  if (!clear) return `${title}：はっきりしない（${detail}）`;
  if (best.weight === STALE_SKIP_WEIGHT) return `${title}：予想どおり（いちばん良いのは ${name(best.weight)}。${detail}）`;
  return `${title}：${name(best.weight)} がいちばん良い（${detail}）→ STALE_SKIP_WEIGHT を ${best.weight} に近づける`;
}

export const test2_4: MotionTest = {
  id: "t2_4",
  tag: "2-4",
  title: "中心が動く sphereInside",
  settled:
    "v1.0.485 で 6 ケース中 5 つと古い読み取りの見方（show）が予想どおり。水平 0.3 の遅れ −0.57 はシミュレーター（−1.02）より小さい",
  cases: () => {
    const cases: MotionTestCase[] = [];
    for (const [name, dir] of [
      ["水平", X],
      ["斜め上", norm({ x: 1, y: 0.3, z: 0 })],
    ] as [string, Vector3][]) {
      for (const speed of [0.1, 0.3, 0.6]) for (const variant of [null, ...STALE_VARIANTS]) {
        const meta: RailMeta = { dir, speed };
        cases.push({
          label: `${name} ${speed}${variant ? ` ${variant.name}` : ""}`,
          // 古い読み取りの見方の重みを変えたシステムでも回して、実機で比べる
          solveOptions: variant ? { staleSkipWeight: variant.weight } : undefined,
          meta: meta as unknown as Record<string, unknown>,
          ticks: 80,
          start: AIR_START,
          simulate: true,
          simStale: true,
          onStart: anchorAt({ x: 0, y: 4, z: 0 }),
          contribute: (ctx, snap, out) => {
            hookDrag(snap, out);
            out.constraint({
              shape: {
                kind: "sphereInside",
                center: railCenter(ctx, meta, ctx.t),
                radius: 4,
                velocity: ctx.t < RAIL_MOVE_TICKS ? scaleV(dir, speed) : { x: 0, y: 0, z: 0 },
              },
              strength: RIGID_BAUMGARTE,
              velocityGain: RIGID_GAIN,
            });
          },
          values: (ctx, rec) => {
            const c = railCenter(ctx, meta, rec.t);
            return { cx: c.x, cy: c.y, cz: c.z };
          },
        });
      }
    }
    return cases;
  },
  report: (out, runs) => {
    out.head("遅れ = 動いている間（20〜49 tick）のレールの向きの遅れ（ブロック。負は先行）、超え = 長さを超えた量の最大 ×1000、前へ = 止めた後の前への振れ（ブロック）、古 = 古い読み取りの tick。（）はシミュレーター");
    const verdicts: string[] = [];
    const overs: { weight: number; over: number }[] = [];
    for (const run of runs) {
      const meta = run.testCase.meta as unknown as RailMeta;
      const dirH = norm({ x: meta.dir.x, y: 0, z: meta.dir.z });
      const anchor = run.data.anchor as Vector3;
      const centerAt = (t: number) => addV(anchor, scaleV(meta.dir, meta.speed * Math.min(t, RAIL_MOVE_TICKS)));
      // 古い読み取りの tick は 1 tick 前の位置が見えるので、動いた中心と比べると超えが大きく出る（0.6 で約 +500）。
      // 集計から外す（シミュレーターも同じ tick を外して、振れている値を同じ tick で比べる）
      const staleTicks = new Set(run.records.filter((r) => r.stale).map((r) => r.t));
      const measure = (recs: { location: Vector3 }[]) => {
        const fresh = recs.map((r, t) => ({ r, t })).filter(({ t }) => !staleTicks.has(t));
        const errors = fresh.map(({ r, t }) => ({ t, e: len(sub(r.location, centerAt(t))) - 4 }));
        const moving = fresh.filter(({ t }) => t >= 20 && t < RAIL_MOVE_TICKS);
        const lag = meanOf(moving.map(({ r, t }) => dotV(sub(centerAt(t), r.location), dirH)));
        const forward = Math.max(...fresh.filter(({ t }) => t >= RAIL_MOVE_TICKS).map(({ r, t }) => dotV(sub(r.location, centerAt(t)), dirH)));
        const after = errors.filter(({ t }) => t >= RAIL_MOVE_TICKS).map(({ e }) => e);
        return { lag, over: Math.max(...errors.map(({ e }) => e)), forward, flips: signFlips(after, 0.005) };
      };
      const g = measure(run.records);
      const s = run.sim ? measure(run.sim) : null;
      overs.push({ weight: staleWeightOf(run.testCase), over: g.over });
      const res = residuals(run.records).map((r) => len(r.r));
      const sv = (v: number | undefined, digits = 2) => (v === undefined ? "" : `（${f(v, digits)}）`);
      out.line(
        `${run.testCase.label}: 遅れ ${f(g.lag, 2)}${sv(s?.lag)} 超え ${m(g.over)}${s ? `（${m(s.over)}）` : ""} 前へ ${f(g.forward, 2)}${sv(s?.forward)} 止めた後の震え ${g.flips}${s ? `（${s.flips}）` : ""} 差 平均 ${m(meanOf(res)).replace("+", "")} 古 ${staleCount(run.records)}/${run.records.length}${run.note ? ` ${run.note}` : ""}`,
      );
      const bad = s
        ? [
            Math.abs(g.lag - s.lag) > 0.2 ? `遅れ ${f(g.lag, 2)}（${f(s.lag, 2)}）` : "",
            g.over > s.over + 0.05 ? `超え ${m(g.over)}（${m(s.over)}）` : "",
            g.flips > s.flips + 2 ? `震え ${g.flips}（${s.flips}）` : "",
          ].filter(Boolean)
        : ["シミュレーターなし"];
      // 既定と違う見方のケースは本文と「古い読み取りの見方」の行にだけ出す（まとめを短く）
      if (!isStaleVariant(run.testCase)) verdicts.push(
        `${run.testCase.label}: ${bad.length ? `予想と違う（${bad.join("、")}、古 ${staleCount(run.records)}/${run.records.length}）` : `予想どおり（超え ${m(g.over)}、シミュレーター ${m(s!.over)}）`}`,
      );
    }
    out.head("判定（シミュレーターと比べて、遅れの差 0.2 以下・超えの差 50 以下・震えの差 2 以下なら予想どおり）");
    for (const v of verdicts) out.line(v);
    // 古い読み取りの見方の比べ：重みごとの実機の超えの平均（同じ条件のケースどうし）。
    // シミュレーターは同じ tick に古い読み取りを起こし、同じ重みで回すので、シミュレーターとの差では比べられない
    const weights = [...new Set(overs.map((o) => o.weight))].sort((a, b) => a - b);
    if (weights.length > 1) {
      out.line(
        staleWeightVerdict(
          "古い読み取りの見方（超えの平均）",
          weights.map((w) => ({ weight: w, value: meanOf(overs.filter((o) => o.weight === w).map((o) => Math.max(0, o.over))) })),
        ),
      );
    }
    if (verdicts.some((v) => v.includes("予想と違う"))) out.line("→ 実機だけずれる：古い読み取り・インパルスの効き（2-6・1-1）を疑う。シミュレーターでも超えが大きいものは、中心の速さの扱いを直す");
  },
};

// ---------------------------------------------------------------- 2-5

const PUMP_ACCEL = 0.02;
const OUTWARD_ACCEL = 0.05;
const GRAVITY = 0.08;

export const test2_5: MotionTest = {
  id: "t2_5",
  tag: "2-5",
  title: "制約 + addAcceleration",
  settled: "v1.0.470 で接線・外向き・両方とも予想どおり（比 0.91・0.82、長さの誤差 7〜16）",
  cases: () => {
    const make = (label: string, tangent: boolean, outward: boolean): MotionTestCase => ({
      label,
      ticks: 100,
      start: AIR_START,
      simulate: true,
      kick: { x: 0.3, y: 0, z: 0 },
      onStart: anchorAt({ x: 0, y: 4, z: 0 }),
      contribute: (ctx, snap, out) => {
        surface(4)!(ctx, snap, out);
        const n = norm(sub(snap.position, anchorOf(ctx)));
        const vt = reject(snap.velocity, n);
        const t = len(vt) > 1e-3 ? norm(vt) : norm(reject(X, n));
        let a = { x: 0, y: 0, z: 0 };
        if (tangent) a = addV(a, scaleV(t, PUMP_ACCEL));
        if (outward) a = addV(a, scaleV(n, OUTWARD_ACCEL));
        if (tangent || outward) out.addAcceleration(a);
      },
      values: (ctx, rec) => {
        const n = norm(sub(rec.location, anchorOf(ctx)));
        return {
          energy: 0.5 * dotV(rec.velocity, rec.velocity) + GRAVITY * (rec.location.y - anchorOf(ctx).y),
          vt: len(reject(rec.velocity, n)),
        };
      },
    });
    return [make("なし", false, false), make("接線", true, false), make("外向き", false, true), make("両方", true, true)];
  },
  report: (out, runs) => {
    out.head(
      "×1000。増え方 = 力学的エネルギーの傾き（/tick）の「なし」との差（加速のぶん）。（）はシミュレーター。抗力で増えた分も減るので、増え方は 0.02 × 接線の速さより小さくなる（シミュレーターで約 0.56 倍）",
    );
    type Rec = { location: Vector3; velocity: Vector3 };
    const energySlope = (recs: Rec[], anchor: Vector3) =>
      linearFit(
        recs.map((_, i) => i),
        recs.map((r) => 0.5 * dotV(r.velocity, r.velocity) + GRAVITY * (r.location.y - anchor.y)),
      ).slope;
    const none = runs.find((r) => r.testCase.label === "なし");
    const baseOf = (sim: boolean) => {
      if (!none) return NaN;
      const recs = sim ? none.sim : none.records;
      return recs ? energySlope(recs, none.data.anchor as Vector3) : NaN;
    };
    const base = baseOf(false);
    const baseSim = baseOf(true);
    const noneVt = none ? meanOf(none.records.map((x) => x.values.vt)) : NaN;
    const verdicts: string[] = [];
    for (const run of runs) {
      const anchor = run.data.anchor as Vector3;
      const r = rope(run, 4);
      const sr = simRope(run, 4);
      const gain = energySlope(run.records, anchor) - base;
      const gainSim = run.sim ? energySlope(run.sim, anchor) - baseSim : NaN;
      const label = run.testCase.label;
      out.line(
        `${label}: 長さの誤差 平均 ${m(r.meanAbs).replace("+", "")}（${sr ? m(sr.meanAbs).replace("+", "") : "-"}） 最大 ${m(r.max)} 増え方 ${m(gain, 2)}（${m(gainSim, 2)}） 古 ${staleCount(run.records)}/${run.records.length}${run.note ? ` ${run.note}` : ""}`,
      );
      if (label === "なし") continue;
      const lengthOk = !sr || r.meanAbs <= sr.meanAbs + 0.03;
      // 接線の加速：シミュレーターの増え方との比。外向き：増え方が、接線の加速 0.02 の分の 2 割より小さい
      const ratio = gain / gainSim;
      const gainOk = label === "外向き" ? Math.abs(gain) < 0.2 * PUMP_ACCEL * noneVt : ratio > 0.8 && ratio < 1.2;
      const detail = label === "外向き" ? `増え方 ${m(gain, 2)}（基準 ±${m(0.2 * PUMP_ACCEL * noneVt, 2)}）` : `シミュレーターとの比 ${f(ratio, 2)}`;
      verdicts.push(
        `${label}: ${run.note ? `やり直す（${run.note}）` : lengthOk && gainOk ? "予想どおり" : "予想と違う"}（長さの誤差 ${m(r.meanAbs).replace("+", "")}・シミュレーター ${sr ? m(sr.meanAbs).replace("+", "") : "-"}、${detail}）`,
      );
    }
    out.head("判定（長さの誤差がシミュレーター + 30 以内、増え方が接線・両方でシミュレーターの 0.8〜1.2 倍、外向きで「なし」とほぼ同じなら予想どおり）");
    for (const v of verdicts) out.line(v);
    if (verdicts.some((v) => v.includes("予想と違う"))) out.line("→ シミュレーターでは合うのに実機で違う：インパルスの効き（1-1）を疑う。長さが崩れる：加速と制約の順番を変える");
  },
};

// ---------------------------------------------------------------- 2-7

interface StickMeta {
  /** 面へ向かう向き */
  dir: Vector3;
  /** ブロックの中心（基準の位置からのずれ） */
  anchor: Vector3;
  legacy: boolean;
}

const CHEST = 1.0;

function stickTarget(ctx: CaseContext, meta: StickMeta): Vector3 {
  const a = addV(ctx.base, meta.anchor);
  return { x: a.x, y: a.y - CHEST, z: a.z };
}

export const test2_7: MotionTest = {
  id: "t2_7",
  tag: "2-7",
  title: "keepToward（マグネットの吸着）",
  settled: "v1.0.10054 で 4 つとも今の HoldController に近い",
  cases: () => {
    const geometries: { name: string; dir: Vector3; block: Vector3; start: Vector3; extra?: MotionTestCase["blocks"] }[] = [
      { name: "壁 東", dir: X, block: { x: 2, y: 1, z: 0 }, start: { x: 0.5, y: 0.5, z: 0.5 } },
      { name: "壁 北", dir: { x: 0, y: 0, z: -1 }, block: { x: 0, y: 1, z: -2 }, start: { x: 0.5, y: 0.5, z: 0.5 } },
      { name: "天井", dir: UP, block: { x: 0, y: 4, z: 0 }, start: { x: 0.5, y: 0.5, z: 0.5 } },
      { name: "床", dir: { x: 0, y: -1, z: 0 }, block: { x: 0, y: -1, z: 0 }, start: { x: 0.5, y: 2, z: 0.5 } },
    ];
    const cases: MotionTestCase[] = [];
    for (const g of geometries) {
      for (const legacy of [false, true]) {
        const meta: StickMeta = { dir: g.dir, anchor: addV(g.block, { x: 0.5, y: 0.5, z: 0.5 }), legacy };
        const contribute: MotionTestCase["contribute"] = (ctx, _snap, out) =>
          out.target({ axes: "xyz", approach: keepToward(meta.dir, proportional(stickTarget(ctx, meta))) });
        cases.push({
          label: `${g.name} ${legacy ? "今の HoldController" : "システム"}`,
          meta: meta as unknown as Record<string, unknown>,
          ticks: 60,
          start: g.start,
          blocks: [{ min: g.block, type: STONE }],
          kick: scaleV(g.dir, 0.5),
          contribute,
          ...(legacy
            ? {
                shadow: true,
                onStart: (ctx: CaseContext) => {
                  ctx.data.controller = new HoldController();
                  ctx.data.first = true;
                },
                direct: (ctx: CaseContext) => {
                  const controller = ctx.data.controller as HoldController;
                  const p = ctx.player;
                  const result = controller.update({
                    position: p.location,
                    velocity: p.getVelocity(),
                    target: stickTarget(ctx, meta),
                    medium: readPlayerMedium(p),
                    onGround: p.isOnGround,
                    brake: ctx.data.first === true,
                    keepToward: meta.dir,
                    contactError: 0.3,
                  });
                  ctx.data.first = false;
                  return result.impulse;
                },
              }
            : {}),
        });
      }
    }
    return cases;
  },
  report: (out, runs) => {
    out.head("×1000。沿う誤差 = 面に沿った軸の位置の誤差（後半 20 tick）、離れ = 面に当たった後に離れた量の最大、震え = 面に沿った軸の速度の符号の反転");
    const rows = new Map<string, { system?: number[]; legacy?: number[]; shadow?: number }>();
    for (const run of runs) {
      const meta = run.testCase.meta as unknown as StickMeta;
      const recs = run.records;
      const target = addV(run.base, { x: meta.anchor.x, y: meta.anchor.y - CHEST, z: meta.anchor.z });
      const along = (["x", "y", "z"] as const).filter((a) => meta.dir[a] === 0);
      const late = recs.filter((r) => r.t >= recs.length - 20);
      const tangentErr = meanOf(late.map((r) => Math.hypot(...along.map((a) => r.location[a] - target[a]))));
      const toward = recs.map((r) => dotV(r.location, meta.dir));
      const reach = Math.max(...toward);
      const reachedAt = toward.findIndex((v) => v >= reach - 0.01);
      const retreat = Math.max(0, ...toward.slice(reachedAt).map((v) => reach - v));
      const flips = along.reduce((n, a) => n + signFlips(recs.map((r) => r.velocity[a]), 0.005), 0);
      const shadow = recs.filter((r) => r.shadowImpulse).map((r) => len(sub(r.shadowImpulse!, r.impulse)));
      out.line(
        `${run.testCase.label}: 沿う誤差 ${m(tangentErr).replace("+", "")} 離れ ${m(retreat).replace("+", "")} 震え ${flips}` +
          (shadow.length ? ` 裏のシステムとの差 平均 ${m(meanOf(shadow)).replace("+", "")} 最大 ${m(Math.max(...shadow)).replace("+", "")}` : "") +
          (run.note ? ` ${run.note}` : ""),
      );
      const place = run.testCase.label.split(" ").slice(0, -1).join(" ").replace(/ 今の$/, "");
      const row = rows.get(place) ?? {};
      if (meta.legacy) {
        row.legacy = [tangentErr, retreat, flips];
        row.shadow = meanOf(shadow);
      } else {
        row.system = [tangentErr, retreat, flips];
      }
      rows.set(place, row);
    }
    out.head("判定（システムと今の HoldController の沿う誤差・離れの差が 20 以下、震えの差が 2 以下、裏のシステムとの差の平均が 10 以下なら、そのまま移せる）");
    let any = false;
    for (const [place, row] of rows) {
      if (!row.system || !row.legacy) continue;
      const [se, sr, sf] = row.system;
      const [le, lr, lf] = row.legacy;
      const ok = Math.abs(se - le) <= 0.02 && Math.abs(sr - lr) <= 0.02 && Math.abs(sf - lf) <= 2 && !((row.shadow ?? 0) > 0.01);
      if (!ok) any = true;
      out.line(
        `${place}: ${ok ? "近い" : "違う"}（沿う誤差 ${m(se).replace("+", "")}/${m(le).replace("+", "")}、離れ ${m(sr).replace("+", "")}/${m(lr).replace("+", "")}、震え ${sf}/${lf}、裏の差 ${m(row.shadow ?? NaN).replace("+", "")}）`,
      );
    }
    if (any) out.line("→ HoldController と同じになるように keepToward を作り直す（ignoreContact も一緒に）");
  },
};

// ---------------------------------------------------------------- 2-8

const FLOOR_ANCHOR: Vector3 = { x: 0.5, y: 3, z: 0.5 };

export const test2_8: MotionTest = {
  id: "t2_8",
  tag: "2-8",
  title: "制約 + 床",
  settled: "v1.0.10054 で a〜d すべて予想どおり",
  cases: () => {
    const make = (label: string, start: Vector3, iterations: number, kick?: Vector3): MotionTestCase => ({
      label,
      ticks: 40,
      start,
      kick,
      blocks: platform(STONE, -6, 6, -6, 6),
      solveOptions: { constraintIterations: iterations },
      onStart: (ctx) => {
        ctx.data.anchor = addV(ctx.base, FLOOR_ANCHOR);
      },
      contribute: (ctx, snap, out) => {
        inside(4)!(ctx, snap, out);
        out.constraint({ shape: { kind: "halfSpace", point: ctx.base, normal: UP } });
      },
    });
    const outside = { x: 0.5 + 2.9, y: 0, z: 0.5 };
    return [
      make("a 超えた位置から（3 回）", outside, 3),
      make("b 内側から外へ 0.4（3 回）", { x: 0.5 + 2.3, y: 0, z: 0.5 }, 3, { x: 0.4, y: 0, z: 0 }),
      make("c 超えた位置から（1 回）", outside, 1),
      make("d 超えた位置から（5 回）", outside, 5),
    ];
  },
  report: (out, runs) => {
    out.head("×1000。超え = 長さを超えた量、入り込み = 床より下に入った量の最大");
    const verdicts: string[] = [];
    for (const run of runs) {
      const r = rope(run, 4);
      const late = r.errors.slice(-20);
      const penetration = Math.max(0, ...run.records.map((x) => run.base.y - x.location.y));
      const res = residuals(run.records).map((x) => len(x.r));
      out.line(
        `${run.testCase.label}: 超え 最大 ${m(r.max)} 後半 ${m(meanOf(late))} 入り込み ${m(penetration).replace("+", "")} 震え ${r.flips} 差 平均 ${m(meanOf(res)).replace("+", "")}${run.note ? ` ${run.note}` : ""}`,
      );
      const lateOver = Math.max(0, ...late);
      const ok = lateOver <= 0.02 && penetration <= 0.02 && r.flips <= 2;
      verdicts.push(
        `${run.testCase.label.split(" ")[0]}: ${ok ? "予想どおり" : "予想と違う"}（後半の超え ${m(lateOver).replace("+", "")}、入り込み ${m(penetration).replace("+", "")}、震え ${r.flips}）`,
      );
    }
    out.head("判定（後半の超え・入り込みが 20 以下、震えが 2 以下なら予想どおり。a・c・d はくり返し 3・1・5 回）");
    for (const v of verdicts) out.line(v);
    if (verdicts.some((v) => v.includes("予想と違う"))) out.line("→ くり返しの回数と順番を直す");
  },
};

// ---------------------------------------------------------------- P-2

export const testP2: MotionTest = {
  id: "p2",
  tag: "P-2",
  title: "ロープにぶら下がって WASD で振る",
  input: true,
  cases: () => {
    const prompt = "WASD で自由に振ってください（30 秒）";
    const common = { ticks: 600, start: AIR_START, prompt, settleTicks: 40, onStart: anchorAt({ x: 0, y: 4, z: 0 }) };
    return [
      { label: "システム sphereSurface", ...common, contribute: surface(4) },
      { label: "今のロッド", ...common, contribute: surface(4), direct: legacyRod(4), shadow: true },
      { label: "システム sphereInside", ...common, contribute: inside(4) },
      { label: "今の剛体", ...common, contribute: inside(4), direct: legacyRigid(4), shadow: true },
    ];
  },
  report: (out, runs) => {
    out.head("×1000（振れ幅はブロック）。震え = 長さの誤差の符号の反転の回数");
    for (const run of runs) {
      const r = rope(run, 4);
      const speed = Math.max(...run.records.map((x) => len(x.velocity)));
      out.line(`${ropeLine(run.testCase.label, r, run.note)} 最大の速さ ${f(speed, 2)}`);
    }
    out.head("判定：システムの誤差・震えが今の計算以下なら予想どおり");
  },
};

// ---------------------------------------------------------------- P-3

interface StartMeta {
  kind: "hold" | "inside";
}

export const testP3: MotionTest = {
  id: "p3",
  tag: "P-3",
  title: "動いている最中に始める",
  input: true,
  cases: () => {
    const onStart = (ctx: CaseContext) => {
      const loc = { ...ctx.player.location };
      ctx.data.target = loc;
      ctx.data.anchor = addV(loc, { x: 0, y: 3, z: 0 });
    };
    const contribute = (kind: StartMeta["kind"]): MotionTestCase["contribute"] => (ctx, snap, out) => {
      if (kind === "hold") out.target({ axes: "xyz", approach: proportional(ctx.data.target as Vector3) });
      else inside(3)!(ctx, snap, out);
    };
    const sprint = (kind: StartMeta["kind"]): MotionTestCase => ({
      label: `ダッシュジャンプ ${kind === "hold" ? "点保持" : "sphereInside"}`,
      meta: { kind },
      ticks: 20,
      start: AIR_START,
      blocks: platform(STONE, -2, 2, -2, 40),
      prompt: "南（+z）へダッシュジャンプしてください",
      waitFor: (ctx) => {
        const p = ctx.player;
        const v = p.getVelocity();
        return !p.isOnGround && Math.hypot(v.x, v.z) > 0.2;
      },
      onStart,
      contribute: contribute(kind),
    });
    const fall = (kind: StartMeta["kind"]): MotionTestCase => ({
      label: `落下 ${kind === "hold" ? "点保持" : "sphereInside"}`,
      meta: { kind },
      ticks: 20,
      start: { x: 0.5, y: 30, z: 0.5 },
      waitFor: (ctx) => ctx.player.getVelocity().y < -1.0,
      onStart,
      contribute: contribute(kind),
    });
    return [sprint("hold"), sprint("inside"), fall("hold"), fall("inside")];
  },
  report: (out, runs) => {
    out.head("×1000。差 = 予測と実測の差（t1〜t5 は始めてからの tick、縦の値）、誤差 = 点保持の位置の誤差 / 長さの誤差");
    for (const run of runs) {
      if (run.records.length === 0) {
        out.line(`${run.testCase.label}: ${run.note || "記録なし"}`);
        continue;
      }
      const meta = run.testCase.meta as unknown as StartMeta;
      const recs = run.records;
      const res = residuals(recs);
      const resAt = (i: number) => res.find((r) => r.i === i);
      const error = (r: MotionTestRecord) =>
        meta.kind === "hold"
          ? len(sub(r.location, run.data.target as Vector3))
          : len(sub(r.location, run.data.anchor as Vector3)) - 3;
      const early = [1, 2, 3, 4, 5].map((i) => {
        const r = resAt(i);
        return r ? m(r.r.y) : "古";
      });
      const lateRes = res.filter((r) => r.i >= 10).map((r) => r.r.y);
      const earlyErr = recs.slice(0, 6).map((r) => f(error(r), 2));
      const lateErr = meanOf(recs.filter((r) => r.t >= 10).map(error));
      out.line(
        `${run.testCase.label}: 差 ${early.join(", ")}（10〜19 平均 ${m(meanOf(lateRes))}） 誤差 ${earlyErr.join(", ")}（10〜19 平均 ${f(lateErr, 2)}）${run.note ? ` ${run.note}` : ""}`,
      );
    }
    out.head("判定：差が t1 だけ約 −3.2 で、そのほかが 10〜19 と同じくらいなら予想どおり");
  },
};

export const CONSTRAINT_TESTS: MotionTest[] = [test2_1, test2_2, test2_3, test2_4, test2_5, test2_7, test2_8, testP2, testP3];
