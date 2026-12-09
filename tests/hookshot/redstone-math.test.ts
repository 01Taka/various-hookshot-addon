// レッドストーンフック（跳ね返るワイヤー）の計算の性質。
// 仕様：note/docs/specs/redstone-hookshot-spec-latest.md
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import {
  getPointAndTangentAtDistance,
  reflectDirection,
  slicePolylineByDistance,
} from "../../src/modules/hookshot/hooks/redstone/math";
import { diff, dot, fmt, len, scale, seededRandom } from "../helpers";

describe("reflectDirection", () => {
  it("反射した向きは単位ベクトルで、法線の成分だけが反転する", () => {
    const { rv } = seededRandom();
    const normals: Vector3[] = [
      { x: 1, y: 0, z: 0 },
      { x: 0, y: -1, z: 0 },
      { x: 0, y: 0, z: 1 },
    ];
    for (let i = 0; i < 200; i++) {
      const raw = rv(-1, 1);
      if (len(raw) < 0.1) continue;
      const dir = scale(raw, 1 / len(raw));
      const n = normals[i % normals.length];
      const out = reflectDirection(dir, n);
      const msg = `dir ${fmt(dir)} n ${fmt(n)} → ${fmt(out)}`;
      expect(len(out), msg).toBeCloseTo(1, 9);
      expect(dot(out, n), msg).toBeCloseTo(-dot(dir, n), 9);
    }
  });
});

describe("折れ線", () => {
  // (0,0,0) → (3,0,0) → (3,4,0)：長さ 3 と 4、全長 7
  const line: Vector3[] = [
    { x: 0, y: 0, z: 0 },
    { x: 3, y: 0, z: 0 },
    { x: 3, y: 4, z: 0 },
  ];

  it.each([
    [0, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
    [2, { x: 2, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
    [5, { x: 3, y: 2, z: 0 }, { x: 0, y: 1, z: 0 }],
    [7, { x: 3, y: 4, z: 0 }, { x: 0, y: 1, z: 0 }],
    [100, { x: 3, y: 4, z: 0 }, { x: 0, y: 1, z: 0 }], // 全長を超えたら終点
    [-1, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], // 負なら始点
  ])("getPointAndTangentAtDistance(%d) は折れ線の上の点と、その区間の向き", (d, point, tangent) => {
    const res = getPointAndTangentAtDistance(line, d, false);
    expect(diff(res.point, point), `point ${fmt(res.point)}`).toBeLessThan(1e-9);
    expect(diff(res.tangent, tangent), `tangent ${fmt(res.tangent)}`).toBeLessThan(1e-9);
  });

  it("逆向きのときは接線だけが反転する", () => {
    const fwd = getPointAndTangentAtDistance(line, 5, false);
    const rev = getPointAndTangentAtDistance(line, 5, true);
    expect(rev.point).toEqual(fwd.point);
    expect(diff(rev.tangent, scale(fwd.tangent, -1))).toBeLessThan(1e-9);
  });

  it("slicePolylineByDistance で切り出した長さは、区間の長さと同じ", () => {
    const { r } = seededRandom();
    for (let i = 0; i < 100; i++) {
      const a = r(0, 7);
      const b = r(a, 7);
      const sliced = slicePolylineByDistance(line, a, b);
      if (b - a < 1e-6) {
        expect(sliced).toEqual([]);
        continue;
      }
      let total = 0;
      for (let k = 0; k + 1 < sliced.length; k++) {
        total += len({ x: sliced[k + 1].x - sliced[k].x, y: sliced[k + 1].y - sliced[k].y, z: sliced[k + 1].z - sliced[k].z });
      }
      expect(total, `[${a.toFixed(3)}, ${b.toFixed(3)}]`).toBeCloseTo(b - a, 9);
      expect(diff(sliced[0], getPointAndTangentAtDistance(line, a, false).point), "始点がずれている").toBeLessThan(1e-9);
    }
  });
});
