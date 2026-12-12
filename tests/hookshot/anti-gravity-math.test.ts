// 反重力フックの計算の性質。
// 仕様：note/docs/specs/anti-gravity-hookshot-spec-latest.md
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { antiGravityHookshotConfig } from "../../src/modules/hookshot/hooks/anti-gravity/config";
import {
  getBodyStrength,
  getCameraBasis,
  getCylinderRadius,
  getMoveForward,
  getMoveRight,
  getPerpendicularBasis,
  getProbeOrigins,
  PROBE_INNER_RATIO,
  resolveStepFloorDistance,
  selectProbeDirectionsToCheck,
  isInsideCylinder,
  isWithinAngle,
  getProbeCenter,
  getProbeDirectionIndex,
  getProbeOffsets,
  getProbePointOffsets,
  getSupportedProbes,
  nextProbeFaintTicks,
  stepProbeRadius,
  toDominantAxis,
  toDominantAxisExcluding,
} from "../../src/modules/hookshot/hooks/anti-gravity/math";
import { add, dot, fmt, len, scale, seededRandom } from "../helpers";

const SIX_AXES: Vector3[] = [
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
];
const isAxis = (v: Vector3) => SIX_AXES.some((a) => a.x === v.x && a.y === v.y && a.z === v.z);

describe("向き", () => {
  it("toDominantAxis は 6 方向のどれかで、v と最も内積が大きい向き", () => {
    const { rv } = seededRandom();
    for (let i = 0; i < 200; i++) {
      const v = rv(-1, 1);
      const axis = toDominantAxis(v);
      expect(isAxis(axis), fmt(axis)).toBe(true);
      for (const a of SIX_AXES) expect(dot(v, axis), `v ${fmt(v)} → ${fmt(axis)}`).toBeGreaterThanOrEqual(dot(v, a) - 1e-12);
    }
  });

  it("toDominantAxis：同じ大きさなら縦を優先し、ゼロベクトルなら真下", () => {
    expect(toDominantAxis({ x: 1, y: 1, z: 1 })).toEqual({ x: 0, y: 1, z: 0 });
    expect(toDominantAxis({ x: 0, y: 0, z: 0 })).toEqual({ x: 0, y: -1, z: 0 });
  });

  it("toDominantAxisExcluding は除いた向きを返さない", () => {
    const { rv } = seededRandom();
    for (let i = 0; i < 200; i++) {
      const v = rv(-1, 1);
      const excluded = SIX_AXES[i % 6];
      const axis = toDominantAxisExcluding(v, excluded);
      expect(isAxis(axis)).toBe(true);
      expect(axis, `v ${fmt(v)}`).not.toEqual(excluded);
    }
  });

  it("isWithinAngle：角度の内側と外側", () => {
    const down = { x: 0, y: -1, z: 0 };
    expect(isWithinAngle({ x: 0.1, y: -1, z: 0 }, down, 10)).toBe(true); // 約 5.7°
    expect(isWithinAngle({ x: 0.3, y: -1, z: 0 }, down, 10)).toBe(false); // 約 16.7°
    expect(isWithinAngle({ x: 0, y: 0, z: 0 }, down, 180)).toBe(false);
  });

  it("getPerpendicularBasis は軸と直交する単位ベクトル 2 本", () => {
    for (const axis of [...SIX_AXES, { x: 0.6, y: 0.8, z: 0 }]) {
      const [u, v] = getPerpendicularBasis(axis);
      expect(len(u)).toBeCloseTo(1, 9);
      expect(len(v)).toBeCloseTo(1, 9);
      expect(dot(u, axis)).toBeCloseTo(0, 9);
      expect(dot(v, axis)).toBeCloseTo(0, 9);
      expect(dot(u, v)).toBeCloseTo(0, 9);
    }
  });
});

describe("フィールドと体の重力（今の設定値で）", () => {
  const { field, body } = antiGravityHookshotConfig;

  it("円柱の半径は最小から最大へ単調に広がり、範囲の外へ出ない", () => {
    let prev = -Infinity;
    for (let t = -5; t <= field.radiusGrowTicks + 20; t++) {
      const r = getCylinderRadius(t, field);
      expect(r, `t=${t}`).toBeGreaterThanOrEqual(field.cylinderRadiusMin - 1e-9);
      expect(r, `t=${t}`).toBeLessThanOrEqual(field.cylinderRadiusMax + 1e-9);
      expect(r, `t=${t} で半径が縮んだ`).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = r;
    }
    expect(getCylinderRadius(0, field)).toBeCloseTo(field.cylinderRadiusMin, 9);
    expect(getCylinderRadius(field.radiusGrowTicks, field)).toBeCloseTo(field.cylinderRadiusMax, 9);
  });

  it("isInsideCylinder：軸からの距離だけで決まり、軸の向きには無限に続く", () => {
    const center = { x: 0, y: 0, z: 0 };
    const axis = { x: 0, y: 1, z: 0 };
    expect(isInsideCylinder({ x: 2.9, y: 1000, z: 0 }, center, axis, 3)).toBe(true);
    expect(isInsideCylinder({ x: 2.9, y: -1000, z: 0 }, center, axis, 3)).toBe(true);
    expect(isInsideCylinder({ x: 2.2, y: 0, z: 2.2 }, center, axis, 3)).toBe(false);
  });

  it("体の重力の強さは保持時間のあいだ 1、そのあと 0 まで単調に下がる", () => {
    let prev = Infinity;
    for (let t = 0; t <= body.holdTicks + body.fadeTicks + 10; t++) {
      const s = getBodyStrength(t, body);
      expect(s, `t=${t}`).toBeGreaterThanOrEqual(0);
      expect(s, `t=${t}`).toBeLessThanOrEqual(1);
      expect(s, `t=${t} で強くなった`).toBeLessThanOrEqual(prev + 1e-12);
      if (t <= body.holdTicks) expect(s).toBe(1);
      prev = s;
    }
    expect(getBodyStrength(body.holdTicks + body.fadeTicks, body)).toBe(0);
  });
});

describe("床までの距離を測る正八角形", () => {
  const { hover } = antiGravityHookshotConfig;
  const { r } = seededRandom();
  const feet = { x: 10, y: 64, z: -3 };

  for (const g of SIX_AXES) {
    it(`重力 ${fmt(g)}: 8 点が床側の面の上で、中心から半径 radius の正八角形に並ぶ`, () => {
      for (let trial = 0; trial < 20; trial++) {
        const radius = r(hover.probeRadiusMin, hover.probeRadiusMax);
        const offsets = getProbeOffsets(g, radius);
        expect(offsets, "点は 8 つ").toHaveLength(8);
        const side = 2 * radius * Math.sin(Math.PI / 8);
        offsets.forEach((o, i) => {
          expect(Math.abs(dot(o, g)), `点 ${i} が床側の面から外れている`).toBeLessThan(1e-9);
          expect(len(o), `点 ${i} が中心から半径 ${radius} の位置にない`).toBeCloseTo(radius, 9);
          const next = offsets[(i + 1) % 8];
          expect(len(add(next, scale(o, -1))), `点 ${i} と隣の点の間が正八角形の辺の長さでない`).toBeCloseTo(side, 9);
        });
        const origins = getProbeOrigins(feet, g, radius);
        expect(origins, "始点は外側 8・内側 4 の 12 個").toHaveLength(12);
        const levels = origins.map((o) => dot(o, g));
        for (const l of levels) expect(l, "始点が同じ床側の面の上にない").toBeCloseTo(levels[0], 9);
      }
    });
  }

  it("測る点は外側の八角形の 8 点と、内側の 4 点（外側の斜めの頂点と同じ向きで半分の距離）。始点もその順に中心からずれる", () => {
    for (const g of SIX_AXES) {
      const radius = r(hover.probeRadiusMin, hover.probeRadiusMax);
      const points = getProbePointOffsets(g, radius);
      const octagon = getProbeOffsets(g, radius);
      expect(points, `重力 ${fmt(g)}: 点が外側 8・内側 4 の 12 個でない`).toHaveLength(12);
      octagon.forEach((o, i) => {
        expect(len(add(points[i], scale(o, -1))), `重力 ${fmt(g)}: 点 ${i} が外側の八角形の点と違う`).toBeLessThan(1e-12);
        expect(getProbeDirectionIndex(i), `外側の点 ${i} の向きの番号が違う`).toBe(i);
      });
      for (let k = 8; k < 12; k++) {
        const dir = getProbeDirectionIndex(k);
        expect(dir % 2, `内側の点 ${k} が外側の斜めの頂点と同じ向きでない`).toBe(1);
        // 同じ向きの外側の点と同じ線の上（遮られているかを 1 本の線で調べられる）で、半分の距離
        expect(len(add(points[k], scale(octagon[dir], -PROBE_INNER_RATIO))), `内側の点 ${k} が向き ${dir} の外側の点の半分の位置にない`).toBeLessThan(1e-12);
      }
      expect(new Set([8, 9, 10, 11].map(getProbeDirectionIndex)).size, "内側の 4 点の向きが重なっている").toBe(4);
      const origins = getProbeOrigins(feet, g, radius);
      expect(origins, "始点の数が測る点の数と違う").toHaveLength(12);
      const center = getProbeCenter(feet, g, radius);
      for (let i = 0; i < 12; i++) {
        expect(len(add(add(origins[i], scale(center, -1)), scale(points[i], -1))), `始点 ${i} の中心からのずれが測る点と違う`).toBeLessThan(1e-9);
      }
    }
  });

  it("中心が外側の八角形の内側にある 1 マスのブロックは、どの半径でも必ずどれかの点の下にある（間をすり抜けない）", () => {
    const worldAxes: Vector3[] = [
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: 1 },
    ];
    // 格子の点ごとに expect を呼ぶと数万回になって遅いので、見落とした位置を集めて最後に 1 回だけ確かめる
    const misses: string[] = [];
    for (const g of SIX_AXES) {
      const [a1, a2] = worldAxes.filter((a) => Math.abs(dot(a, g)) < 0.5);
      for (let i = 0; i <= 8; i++) {
        const radius = hover.probeRadiusMin + ((hover.probeRadiusMax - hover.probeRadiusMin) * i) / 8;
        const flat = getProbePointOffsets(g, radius).map((o) => [dot(o, a1), dot(o, a2)] as const);
        const outer = flat.slice(0, 8);
        const insideOuter = (x: number, y: number) =>
          outer.every(([ax, ay], k) => {
            const [bx, by] = outer[(k + 1) % 8];
            return (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= -1e-9;
          });
        const step = 0.02;
        for (let x = -radius; x <= radius; x += step) {
          for (let y = -radius; y <= radius; y += step) {
            if (!insideOuter(x, y)) continue;
            // ブロックの中心 (x, y)・幅 1。どれかの点がブロックの内側（境目を除く）にあるか
            const covered = flat.some(([px, py]) => Math.abs(px - x) < 0.5 && Math.abs(py - y) < 0.5);
            if (!covered) misses.push(`重力 ${fmt(g)} 半径 ${radius.toFixed(3)}: 中心 (${x.toFixed(2)}, ${y.toFixed(2)})`);
          }
        }
      }
    }
    expect(misses.slice(0, 5), `どの点の下にもない 1 マスのブロックが ${misses.length} か所ある（点の間をすり抜ける）`).toEqual([]);
  });

  it("ワールドの軸の向き（ブロックの縁に垂直な向き）と斜め 45° のどれにも、半径いっぱいまで届く点がある", () => {
    const worldAxes: Vector3[] = [
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: 1 },
    ];
    for (const g of SIX_AXES) {
      const radius = r(hover.probeRadiusMin, hover.probeRadiusMax);
      const offsets = getProbeOffsets(g, radius);
      const [a1, a2] = worldAxes.filter((a) => Math.abs(dot(a, g)) < 0.5);
      const k = Math.SQRT1_2;
      const dirs: Vector3[] = [a1, a2, add(scale(a1, k), scale(a2, k)), add(scale(a1, k), scale(a2, -k))];
      for (const d of dirs) {
        for (const sign of [1, -1]) {
          const reach = Math.max(...offsets.map((o) => sign * dot(o, d)));
          expect(reach, `重力 ${fmt(g)}: 向き ${fmt(scale(d, sign))} に半径いっぱいまで届く点がない`).toBeCloseTo(radius, 9);
        }
      }
    }
  });

  // 点 p が、八角形の頂点 vertices（同じ面の上・順に一周）の内側か辺の上にあるか
  const insideOctagon = (vertices: Vector3[], p: Vector3, n: Vector3, eps = 1e-9) => {
    let sign = 0;
    for (let i = 0; i < vertices.length; i++) {
      const a = vertices[i];
      const b = vertices[(i + 1) % vertices.length];
      const e = add(b, scale(a, -1));
      const q = add(p, scale(a, -1));
      const c = dot({ x: e.y * q.z - e.z * q.y, y: e.z * q.x - e.x * q.z, z: e.x * q.y - e.y * q.x }, n);
      if (Math.abs(c) <= eps) continue;
      if (sign === 0) sign = Math.sign(c);
      else if (Math.sign(c) !== sign) return false;
    }
    return true;
  };
  // 体の当たり判定を重力の向きから見た断面の角（床側の面の上）
  const bodyCorners = (g: Vector3): Vector3[] => {
    if (Math.abs(g.y) > 0.5) {
      const y = feet.y + (g.y > 0 ? 1.8 : 0);
      return [-0.3, 0.3].flatMap((dx) => [-0.3, 0.3].map((dz) => ({ x: feet.x + dx, y, z: feet.z + dz })));
    }
    const side: Vector3 = { x: Math.abs(g.z), y: 0, z: Math.abs(g.x) };
    const face = add(feet, scale(g, 0.3));
    return [-0.3, 0.3].flatMap((s) => [0, 1.8].map((h) => add(add(face, scale(side, s)), { x: 0, y: h, z: 0 })));
  };

  it("いつもの半径（最大）では、八角形が体の断面を全部包む", () => {
    for (const g of SIX_AXES) {
      const vertices = getProbeOrigins(feet, g, hover.probeRadiusMax).slice(0, 8);
      for (const c of bodyCorners(g)) {
        expect(insideOctagon(vertices, c, g), `重力 ${fmt(g)}: 体の断面の角 ${fmt(c)} が八角形からはみ出している`).toBe(true);
      }
    }
  });

  it("横向きの重力では、八角形の一番下が足元にそろい（体より幅があれば足元の角が一番下の辺の上）、大きくした分だけ上へ伸びる", () => {
    for (const g of SIX_AXES.filter((a) => a.y === 0)) {
      let prevTop = -Infinity;
      for (let i = 0; i <= 10; i++) {
        const radius = hover.probeRadiusMin + ((hover.probeRadiusMax - hover.probeRadiusMin) * i) / 10;
        const vertices = getProbeOrigins(feet, g, radius).slice(0, 8);
        // 一番下の頂点は、どの半径でも足元から同じだけ下（体より細いときも足元にそろえる）
        const bottom = Math.min(...vertices.map((v) => v.y));
        expect(bottom - feet.y, `重力 ${fmt(g)} 半径 ${radius}: 一番下の頂点が足元にそろっていない`).toBeCloseTo(-0.3 * Math.tan(Math.PI / 8), 9);
        // 一番下の辺の幅（横 ±radius/√2）が体（±0.3）より広いときだけ、足元の角が辺の上に乗る
        const feetCorners = radius * Math.SQRT1_2 >= 0.3 ? bodyCorners(g).filter((c) => c.y === feet.y) : [];
        for (const c of feetCorners) {
          expect(insideOctagon(vertices, c, g), `重力 ${fmt(g)} 半径 ${radius}: 足元の角が八角形の外にある`).toBe(true);
          // 少し下へずらすと外に出る（足元より下へ余分に伸びていない）
          expect(insideOctagon(vertices, add(c, { x: 0, y: -0.01, z: 0 }), g), `重力 ${fmt(g)} 半径 ${radius}: 八角形が足元より下へ余分に伸びている`).toBe(false);
        }
        const top = Math.max(...vertices.map((v) => v.y));
        expect(top, `重力 ${fmt(g)}: 半径を大きくしたのに八角形の上の端が上がらない`).toBeGreaterThan(prevTop);
        prevTop = top;
        const center = getProbeCenter(feet, g, radius);
        expect(Math.abs(dot(add(center, scale(feet, -1)), g) - 0.3), `重力 ${fmt(g)}: 八角形の中心が床側の面の上にない`).toBeLessThan(1e-9);
      }
    }
  });

  it("半径の範囲: 最小なら 8 点が 1 マスの穴に収まり、最大でも厚さ 1 の壁の向こうまでは届かない", () => {
    expect(hover.probeRadiusMin, "最小の半径が大きすぎて、1 マスの穴に 8 点が収まらない").toBeLessThan(0.5);
    expect(hover.probeRadiusMin, "最小の半径が最大より大きい").toBeLessThan(hover.probeRadiusMax);
    // 体は壁から PLAYER の半幅（0.3）より近づけないので、点が壁の向こう側に出るのは 0.3 + 1 を超えたとき
    expect(hover.probeRadiusMax, "最大の半径が大きすぎて、点が厚さ 1 の壁を突き抜ける").toBeLessThan(0.3 + 1);
  });

  it("Shift を押している間は min まで縮み、離すと max まで戻る。範囲の外に出ない", () => {
    let radius = hover.probeRadiusMax;
    let prev = radius;
    for (let t = 0; t < 200; t++) {
      radius = stepProbeRadius(radius, true, hover);
      expect(radius, "Shift を押しているのに大きくなった").toBeLessThanOrEqual(prev);
      expect(radius, "最小の半径より小さくなった").toBeGreaterThanOrEqual(hover.probeRadiusMin);
      prev = radius;
    }
    expect(radius, "Shift を押し続けても最小の半径まで縮まない").toBe(hover.probeRadiusMin);
    for (let t = 0; t < 200; t++) {
      radius = stepProbeRadius(radius, false, hover);
      expect(radius, "Shift を離しているのに小さくなった").toBeGreaterThanOrEqual(prev);
      expect(radius, "最大の半径より大きくなった").toBeLessThanOrEqual(hover.probeRadiusMax);
      prev = radius;
    }
    expect(radius, "Shift を離しても最大の半径に戻らない").toBe(hover.probeRadiusMax);
  });
});

describe("床の面の点の濃さ", () => {
  const EPS = 0.05;
  const { effects } = antiGravityHookshotConfig;
  const { r, rand } = seededRandom();

  it("床の面に当たった点だけが乗っていて、一段下の床に当たった点や当たらない点は乗っていない", () => {
    for (const n of SIX_AXES) {
      for (let trial = 0; trial < 50; trial++) {
        const floor = r(-5, 5);
        // 点ごとに、今の床・一段下の床（0.5 以上下）・当たらない（届かない点を含む）、のどれか
        const kinds = Array.from({ length: 12 }, () => Math.floor(rand() * 3));
        const hits = kinds.map((k) => (k === 2 ? null : { point: add(scale(n, k === 0 ? floor : floor + r(0.5, 3)), { x: r(-1, 1) * (1 - Math.abs(n.x)), y: r(-1, 1) * (1 - Math.abs(n.y)), z: r(-1, 1) * (1 - Math.abs(n.z)) }) }));
        expect(getSupportedProbes(hits, n, floor, EPS), `重力 ${fmt(n)} 点 ${kinds.join(",")}: 乗っている点が違う`).toEqual(kinds.map((k) => k === 0));
        expect(getSupportedProbes(hits, n, undefined, EPS).some((x) => x), "床の面がないのに乗っている点がある").toBe(false);
      }
    }
  });

  it("床から外れた点は holdTicks の間薄いまま保ち、外れていない点は薄くならない", () => {
    const hold = effects.supportHoldTicks;
    const all = (v: boolean) => Array.from({ length: 12 }, () => v);
    let faint = nextProbeFaintTicks(undefined, all(true), hold);
    expect(faint.every((t) => t === 0), "乗っている点が最初から薄い").toBe(true);
    faint = nextProbeFaintTicks(faint, [false, ...all(true).slice(1)], hold);
    expect(faint[0] > 0, "外れた点が薄くならない").toBe(true);
    let faintTicks = 0;
    for (let t = 0; t < hold + 5; t++) {
      faint = nextProbeFaintTicks(faint, all(true), hold);
      if (faint[0] > 0) faintTicks++;
      expect(faint.slice(1).every((x) => x === 0), "外れていない点が薄くなった").toBe(true);
    }
    expect(faintTicks, "乗り直してから薄いまま保つ tick 数が holdTicks と合わない").toBe(hold - 1);
  });
});

describe("遮られていないかを確かめる向き", () => {
  const EPS = 0.05;
  const { r, rand } = seededRandom();
  const dirsOf = (pred: (i: number) => boolean) =>
    [...new Set(Array.from({ length: 12 }, (_, i) => i).filter(pred).map(getProbeDirectionIndex))].sort();

  it("全部の点が同じ床に当たっていれば（平らな床）、確かめる向きはない", () => {
    for (let trial = 0; trial < 50; trial++) {
      const d = r(0.5, 5);
      const dist = Array.from({ length: 12 }, () => d + r(-EPS / 2, EPS / 2) * 0.9);
      expect(selectProbeDirectionsToCheck(dist, EPS).size, "平らな床なのに確かめる向きがある").toBe(0);
    }
  });

  it("地面がなく、壁に埋まった点だけが当たったら、その点の向きを確かめる（壁を登らない）", () => {
    for (let trial = 0; trial < 50; trial++) {
      const wall = r(0, 3);
      // 何点かだけ壁に当たり、残りは地面がないので当たらない
      const hits = Array.from({ length: 12 }, () => rand() < 0.3);
      hits[Math.floor(rand() * 12)] = true;
      const dist = hits.map((h) => (h ? wall + r(0, EPS / 2) : undefined));
      expect([...selectProbeDirectionsToCheck(dist, EPS)].sort(), `当たった点 ${hits.map(Number).join("")}: 壁に当たった点の向きを確かめていない`).toEqual(
        dirsOf((i) => hits[i]),
      );
    }
  });

  it("当たらない点が 1 つでもあれば当たった点の向きはすべて確かめ、全部当たっていれば一番遠い床より近い点の向きだけ確かめる", () => {
    for (let trial = 0; trial < 200; trial++) {
      const far = r(2, 5);
      // 点ごとに、一番遠い床・それより近い床（壁の中や段差）・当たらない、のどれか
      const kinds = Array.from({ length: 12 }, () => Math.floor(rand() * 3));
      kinds[Math.floor(rand() * 12)] = 0;
      const dist = kinds.map((k) => (k === 0 ? far : k === 1 ? r(0, far - EPS * 2) : undefined));
      const anyMiss = kinds.includes(2);
      const expected = dirsOf((i) => (anyMiss ? kinds[i] !== 2 : kinds[i] === 1));
      expect([...selectProbeDirectionsToCheck(dist, EPS)].sort(), `点 ${kinds.join(",")}: 確かめる向きが違う`).toEqual(expected);
    }
  });
});

describe("段差の床面の切り替え", () => {
  const { hover } = antiGravityHookshotConfig;
  const g: Vector3 = { x: 0, y: -1, z: 0 };
  const pos: Vector3 = { x: 0.5, y: 65, z: 0.5 };
  // 前回の床は高さ 63（距離 2）。足元の点の下に高さ 64 のブロックを置いた（距離 1）。どちらも点に見えている
  const oldCoord = -63;
  const newCoord = -64;

  it("止まったままでも、段差を見つけてから stepSwitchTicks を過ぎたら新しい床面に切り替わり、それまでは前の床面を保つ", () => {
    const state = { stableFloorCoord: oldCoord };
    let switchedAt = -1;
    for (let t = 1; t <= hover.stepSwitchTicks + 5; t++) {
      const d = resolveStepFloorDistance(state, pos, g, 1, newCoord, 2, hover);
      if (d === 1 && switchedAt < 0) switchedAt = t;
      if (switchedAt < 0) expect(d, `${t} tick 目: 切り替わる前に前の床面の距離でない`).toBe(2);
    }
    expect(switchedAt, "止まったままブロックを置いても、ホバーの高さが新しい床面に切り替わらない").toBe(hover.stepSwitchTicks + 1);
    expect(state.stableFloorCoord, "切り替わった後の床面が新しい床面でない").toBe(newCoord);
  });

  it("段差を見つけた位置から stepMargin 以上動けば、tick を待たずに切り替わる", () => {
    const state = { stableFloorCoord: oldCoord };
    expect(resolveStepFloorDistance(state, pos, g, 1, newCoord, 2, hover), "見つけた tick に切り替わった").toBe(2);
    const moved = add(pos, { x: hover.stepMargin * 1.5, y: 0, z: 0 });
    expect(resolveStepFloorDistance(state, moved, g, 1, newCoord, 2, hover), "stepMargin 以上動いたのに切り替わらない").toBe(1);
  });

  it("前の床面が見えなくなったら、すぐ切り替わる", () => {
    const state = { stableFloorCoord: oldCoord };
    expect(resolveStepFloorDistance(state, pos, g, 1, newCoord, Infinity, hover), "前の床面が見えないのに保っている").toBe(1);
  });
});

describe("自前の移動の向き", () => {
  it("getCameraBasis：視線・上・右は直交する単位ベクトル", () => {
    const { r } = seededRandom();
    for (let i = 0; i < 100; i++) {
      const b = getCameraBasis({ x: r(-89, 89), y: r(-180, 180) });
      for (const v of [b.view, b.up, b.right]) expect(len(v)).toBeCloseTo(1, 9);
      expect(dot(b.view, b.up)).toBeCloseTo(0, 9);
      expect(dot(b.view, b.right)).toBeCloseTo(0, 9);
      expect(b.right.y, "画面の右は水平のはず").toBeCloseTo(0, 9);
    }
  });

  it("前と右は床の面に沿った単位ベクトルで、互いに直交する（床・天井・壁）", () => {
    const { r } = seededRandom();
    for (const g of SIX_AXES) {
      for (let i = 0; i < 50; i++) {
        const cam = getCameraBasis({ x: r(-80, 80), y: r(-180, 180) });
        const forward = getMoveForward(cam.view, cam.yawForward, g);
        const right = getMoveRight(forward, g, cam.right);
        const msg = `重力 ${fmt(g)} 前 ${fmt(forward)} 右 ${fmt(right)}`;
        expect(len(forward), msg).toBeCloseTo(1, 9);
        expect(dot(forward, g), `前が床の面に沿っていない。${msg}`).toBeCloseTo(0, 9);
        expect(dot(right, g), `右が床の面に沿っていない。${msg}`).toBeCloseTo(0, 9);
        if (Math.abs(g.y) > 0.5) {
          expect(len(right), msg).toBeCloseTo(1, 9);
          expect(dot(forward, right), msg).toBeCloseTo(0, 9);
          expect(dot(right, cam.right), `床・天井では右が画面の右に近いはず。${msg}`).toBeGreaterThanOrEqual(-0.1);
        }
      }
    }
  });
});
