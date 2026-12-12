// 媒質ごとの物理が「1 か所で決まり、どこから見ても同じ」であることと、フックショットの典型的な指定で
// エネルギーが増えない・位置を戻さない軸が流れないことを、すべての媒質 × 効果 × 付けた主で確かめる。
// 背景：note/docs/physics/bedrock-player-physics-lessons.md の 2-6
//   - 自分が付けた浮遊を「効果なし」と取り違えて、壁のホバーが沈んだ（損失の補正の条件）
//   - 同じ取り違えで、水中＋自分が付けた浮遊の水平の抗力が 0.64 になり、反重力が水中で超加速した
// 新しい媒質・効果・フックショットの抗力の指定を足したら、下の一覧（MEDIA_MATRIX・DRAG_PATTERNS）にも足す。
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { WATER_CONSECUTIVE_GAIN } from "../../src/core/physics/correction.constants";
import { EngineSimulator } from "../../src/core/physics/motion/engine-simulator";
import { getMotionSituation } from "../../src/core/physics/motion/resolve";
import { solveMotion } from "../../src/core/physics/motion/solver";
import { emptyRequests, motionOwner, type DragSpec, type MotionSnapshot } from "../../src/core/physics/motion/types";
import { getPlayerAxisModels } from "../../src/core/physics/player-axis-model";
import { type EffectSource, getPlayerStep, type PlayerMedium } from "../../src/core/physics/player-physics";
import { HOOKSHOT_AIR_DRAG_SPEC } from "../../src/modules/hookshot/constants";
import { MEDIA, fmt, len } from "../helpers";

type Effect = "none" | "levitation1" | "levitation2" | "slowFalling" | "levitation+slowFalling";
const EFFECTS: Effect[] = ["none", "levitation1", "levitation2", "slowFalling", "levitation+slowFalling"];
const BASES: [string, PlayerMedium][] = [
  ...MEDIA.filter(([name]) => name !== "levitation" && name !== "slowFalling"),
  ["water+ladder", { inWater: true, slowFalling: false, surrounding: "ladder" }],
  ["water+ice", { inWater: true, slowFalling: false, floor: "ice" }],
  // 水中のスニーク・ジャンプ（バニラが縦に ±0.04 を足す。壁の反重力で Shift を押すと沈んだ不具合）
  ["water+sneak", { inWater: true, slowFalling: false, verticalInput: "down" }],
  ["water+jump", { inWater: true, slowFalling: false, verticalInput: "up" }],
];

function withEffect(base: PlayerMedium, effect: Effect, source: EffectSource): PlayerMedium {
  const m: PlayerMedium = { ...base, slowFalling: false };
  delete m.levitation;
  const src: NonNullable<PlayerMedium["effectSource"]> = {};
  if (effect === "levitation1" || effect === "levitation2" || effect === "levitation+slowFalling") {
    m.levitation = effect === "levitation2" ? 2 : 1;
    src.levitation = source;
  }
  if (effect === "slowFalling" || effect === "levitation+slowFalling") {
    m.slowFalling = true;
    src.slowFalling = source;
  }
  if (src.levitation || src.slowFalling) m.effectSource = src;
  else delete m.effectSource;
  return m;
}

/** すべての媒質 × 効果（付けた主は外部） */
const MEDIA_MATRIX: [string, PlayerMedium][] = BASES.flatMap(([name, base]) =>
  EFFECTS.map((e): [string, PlayerMedium] => [`${name}+${e}`, withEffect(base, e, "external")]),
);

const VYS = [-0.5, -0.05, 0, 0.05, 0.5];

describe("付けた主（外部・システム）で物理が変わらない", () => {
  for (const [name, base] of BASES) {
    for (const effect of EFFECTS.filter((e) => e !== "none")) {
      it(`${name}+${effect}`, () => {
        const ext = withEffect(base, effect, "external");
        const sys = withEffect(base, effect, "system");
        for (const onGround of [false, true]) {
          for (const vy of VYS) {
            const where = `onGround=${onGround} vy=${vy}`;
            expect(getPlayerStep(sys, vy, onGround), `getPlayerStep（${where}）`).toEqual(getPlayerStep(ext, vy, onGround));
            for (const config of [{}, { holdGravityBias: 0 }]) {
              expect(getPlayerAxisModels(sys, vy, onGround, config), `getPlayerAxisModels（${where}）`).toEqual(
                getPlayerAxisModels(ext, vy, onGround, config),
              );
            }
          }
        }
        // シミュレーター（エンジンの代わり）でも、同じインパルスの列で同じに動く
        const impulses: Vector3[] = [
          { x: 0.05, y: -0.02, z: 0 },
          { x: 0.05, y: -0.02, z: -0.03 },
          { x: -0.04, y: 0.03, z: -0.03 },
          { x: 0, y: 0, z: 0 },
          { x: 0.02, y: 0.02, z: 0.02 },
        ];
        const a = new EngineSimulator({ position: { x: 0, y: 100, z: 0 }, velocity: { x: 0.1, y: -0.1, z: 0.05 }, medium: ext });
        const b = new EngineSimulator({ position: { x: 0, y: 100, z: 0 }, velocity: { x: 0.1, y: -0.1, z: 0.05 }, medium: sys });
        for (const i of impulses) {
          a.step(i);
          b.step(i);
        }
        expect(b.velocity, "シミュレーターの速度").toEqual(a.velocity);
      });
    }
  }
});

describe("軸のモデル（solver が逆算に使う）と getPlayerStep（計測値の表）が同じ値", () => {
  it.each(MEDIA_MATRIX)("%s", (_name, medium) => {
    for (const onGround of [false, true]) {
      for (const vy of VYS) {
        const step = getPlayerStep(medium, vy, onGround);
        const models = getPlayerAxisModels(medium, vy, onGround, { holdGravityBias: 0 });
        const where = `onGround=${onGround} vy=${vy}`;
        if (medium.gliding) continue;
        for (const a of ["x", "z"] as const) {
          expect(models[a].drag, `水平の抗力（${where}）`).toBe(step.horizontal.drag);
          expect(models[a].efficiency, `水平の効き（${where}）`).toBe(step.horizontal.efficiency);
          expect(models[a].consecutiveLoss, `水平の続けたときのずれ（${where}）`).toEqual(step.horizontal.consecutiveLoss);
        }
        expect(models.y.drag, `縦の抗力（${where}）`).toBe(step.vertical.drag);
        expect(models.y.offset, `縦の重力（${where}）`).toBe(step.vertical.offset);
        expect(models.y.consecutiveLoss, `縦の続けたときのずれ（${where}）`).toEqual(step.vertical.consecutiveLoss);
      }
    }
  });
});

it("浮遊・低速落下の中では、空中用の縦・水平の損失を補正しない（教訓 2-6）", () => {
  for (const source of ["external", "system"] as const) {
    for (const effect of ["levitation1", "slowFalling"] as const) {
      const step = getPlayerStep(withEffect(MEDIA[0][1], effect, source), 0, false);
      expect(step.vertical.consecutiveLoss, `${effect}（${source}）の縦`).toBeUndefined();
      if (effect === "levitation1") expect(step.horizontal.consecutiveLoss, `${effect}（${source}）の水平`).toBeUndefined();
    }
  }
});

// ---------------------------------------------------------------- フックショットの典型的な指定で動かす

/** solver とシミュレーターで ticks 回動かす（読み取りは毎 tick 新しい。sim.medium は固定） */
function runLoop(
  medium: PlayerMedium,
  velocity: Vector3,
  ticks: number,
  build: (s: MotionSnapshot) => ReturnType<typeof emptyRequests>,
  onTick: (sim: EngineSimulator, t: number) => void,
) {
  const sim = new EngineSimulator({ position: { x: 0, y: 100, z: 0 }, velocity, medium });
  let lastImpulse: Vector3 = { x: 0, y: 0, z: 0 };
  for (let t = 0; t < ticks; t++) {
    const s: MotionSnapshot = {
      position: { ...sim.position },
      velocity: { ...sim.velocity },
      predicted: false,
      staleRatio: 0,
      lagLevel: 0,
      medium,
      onGround: false,
      situation: getMotionSituation(medium, false),
      lastImpulse,
    };
    const res = solveMotion(s, build(s));
    const impulse = res.intervened ? res.impulse : { x: 0, y: 0, z: 0 };
    sim.step(impulse);
    lastImpulse = impulse;
    onTick(sim, t);
  }
}

/** フックショットが出している抗力の指定（新しい指定を足したらここにも足す） */
const DRAG_PATTERNS: [string, DragSpec][] = [
  ["ロープ系の共通（HOOKSHOT_AIR_DRAG_SPEC）", HOOKSHOT_AIR_DRAG_SPEC],
  ["反重力（下向き。重力に沿って 0.98・横 0.91 を媒質に換算）", { value: { x: 0.91, y: 0.98, z: 0.91 }, method: "relative", worldAxis: true, gliding: "cancel" }],
  ["反重力（横向き。x に沿って 0.98・ほか 0.91 を媒質に換算）", { value: { x: 0.98, y: 0.91, z: 0.91 }, method: "relative", worldAxis: true, gliding: "cancel" }],
  ["上書き（下向き。重力に沿って 0.98・横 0.91 で上書き）", { value: { x: 0.91, y: 0.98, z: 0.91 }, method: "override", worldAxis: true, gliding: "cancel" }],
  ["上書き（横向き。x に沿って 0.98・ほか 0.91 で上書き）", { value: { x: 0.98, y: 0.91, z: 0.91 }, method: "override", worldAxis: true, gliding: "cancel" }],
];

// クモの巣・粉雪は速度が毎 tick 0 に戻るので、エネルギーの増え方を見る対象から外す
const FLOWING_MEDIA = MEDIA_MATRIX.filter(([, m]) => m.surrounding !== "cobweb" && m.surrounding !== "powder_snow");

describe("無重力にして抗力だけを指定すると、入力なしで速さが増えない", () => {
  for (const [patternName, drag] of DRAG_PATTERNS) {
    for (const source of ["external", "system"] as const) {
      it.each(FLOWING_MEDIA)(`${patternName}・付けた主 ${source}：%s`, (_name, base) => {
        const medium: PlayerMedium = base.effectSource
          ? {
              ...base,
              effectSource: {
                levitation: base.effectSource.levitation ? source : undefined,
                slowFalling: base.effectSource.slowFalling ? source : undefined,
              },
            }
          : base;
        let prev = 0;
        let grew = 0;
        runLoop(medium, { x: 0.4, y: 0.3, z: -0.4 }, 120, () => {
          const req = emptyRequests();
          const owner = motionOwner("pattern");
          req.gravity.push({ owner, order: 0, priority: "active", since: 1, spec: { value: "zero", effects: {}, systemEffects: {} } });
          req.drag.push({ owner, order: 0, priority: "active", spec: drag });
          return req;
        }, (sim, t) => {
          const speed = len(sim.velocity);
          if (t > 0 && speed > prev + 1e-9) grew = Math.max(grew, speed - prev);
          prev = speed;
        });
        // 水中は、続けて加えると強くなる分（0.003）より小さいインパルスを出せない（solver は 0 にする）。浮遊があると、
        // その分だけ浮遊の終端（0.0278·L）へ寄るので、1 tick に 0.003 までの増えは許す（前からある限界。教訓 2-6 の追記）。
        // 取り違えの不具合（水中＋浮遊で水平の抗力を 0.64 とみなす）は 1 tick に 7% ずつ増え続けるので、どちらの判定でも落ちる
        const allowed = medium.inWater ? WATER_CONSECUTIVE_GAIN + 1e-9 : 0;
        expect(grew, `入力がないのに速さが増えた（最大 ${grew.toExponential(2)} / tick、最後の速さ ${prev.toFixed(4)}）`).toBeLessThanOrEqual(allowed);
        // ロープ系は空中の抗力を小さくしている（HOOKSHOT_AIR_DRAG）ので遅くはなりにくいが、始めより速くはならない
        const start = len({ x: 0.4, y: 0.3, z: -0.4 });
        expect(prev, `120 tick 後に始めより速い（最後の速さ ${prev.toFixed(4)}、始め ${start.toFixed(4)}）`).toBeLessThan(start);
      });
    }
  }
});

describe("反重力で壁に張り付いた形（重力 +x、x の目標だけ）で、縦が流れない", () => {
  it.each(FLOWING_MEDIA)("%s", (_name, base) => {
    for (const [source, method] of [
      ["external", "relative"],
      ["system", "relative"],
      ["external", "override"],
      ["system", "override"],
    ] as const) {
      const medium: PlayerMedium = base.effectSource
        ? {
            ...base,
            effectSource: {
              levitation: base.effectSource.levitation ? source : undefined,
              slowFalling: base.effectSource.slowFalling ? source : undefined,
            },
          }
        : base;
      let lastVy = Number.NaN;
      let startY = Number.NaN;
      let endY = Number.NaN;
      runLoop(medium, { x: 0, y: 0, z: 0 }, 300, () => {
        const req = emptyRequests();
        const owner = motionOwner("anti_gravity_wall");
        req.gravityDirections.push({ owner, order: 0, priority: "active", since: 1, dir: { x: 1, y: 0, z: 0 } });
        req.gravity.push({ owner, order: 0, priority: "active", since: 1, spec: { value: 0.08, method, gliding: "cancel" } });
        req.drag.push({
          owner,
          order: 0,
          priority: "active",
          spec: { value: { x: 0.98, y: 0.91, z: 0.91 }, method, worldAxis: true, gliding: "cancel" },
        });
        // 床（壁）の向きは止める目標（実際のホバーは距離で目標を決めるが、ここでは縦への漏れだけを見る）
        req.targets.push({ owner, order: 0, ticks: 0, state: {}, request: { axes: { dir: { x: 1, y: 0, z: 0 } }, approach: () => ({ x: 0, y: 0, z: 0 }) } });
        return req;
      }, (sim, t) => {
        if (t === 99) startY = sim.position.y;
        endY = sim.position.y;
        lastVy = sim.velocity.y;
      });
      expect(Math.abs(lastVy), `${source}・${method}：縦の速さが 0 に落ち着かない（${lastVy}）`).toBeLessThan(1e-9);
      expect(Math.abs(endY - startY), `${source}・${method}：後半 200 tick で縦に流れた`).toBeLessThan(1e-6);
    }
  });
});
