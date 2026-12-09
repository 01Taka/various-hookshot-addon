// 共通の幾何計算（レイとブロックの交差、点と AABB の距離、面の向き）の性質。
import { describe, expect, it } from "vitest";
import { computeBlockAabbIntersection } from "../../src/core/raycast/aabb";
import { calculatePointToAABBDistance, getNearestFaceDirectionVector } from "../../src/lib/addon-utils/math/geometry.utils";
import { add, fmt, len, scale, seededRandom } from "../helpers";

describe("computeBlockAabbIntersection（レイとブロック [x,x+1]×[y,y+1]×[z,z+1]）", () => {
  const block = { x: 0, y: 0, z: 0 };

  it.each([
    ["+X に進む", { x: -3, y: 0.5, z: 0.5 }, { x: 1, y: 0, z: 0 }, 3, { x: -1, y: 0, z: 0 }],
    ["-X に進む", { x: 4, y: 0.5, z: 0.5 }, { x: -1, y: 0, z: 0 }, 3, { x: 1, y: 0, z: 0 }],
    ["下に進む", { x: 0.5, y: 5, z: 0.5 }, { x: 0, y: -1, z: 0 }, 4, { x: 0, y: 1, z: 0 }],
    ["+Z に進む", { x: 0.5, y: 0.5, z: -2 }, { x: 0, y: 0, z: 1 }, 2, { x: 0, y: 0, z: -1 }],
  ])("軸に沿って%s：面までの距離と、進む向きと逆向きの法線", (_name, origin, dir, distance, normal) => {
    const hit = computeBlockAabbIntersection(origin, dir, block);
    expect(hit.distance).toBeCloseTo(distance, 9);
    expect(hit.normal).toEqual(normal);
  });

  it("斜めに入っても、交点はブロックの表面にあり、法線はレイと向き合う", () => {
    const { r, rv } = seededRandom();
    for (let i = 0; i < 300; i++) {
      // ブロックの外の点から、ブロックの中の点へ向かうレイ
      const target = add({ x: 0.5, y: 0.5, z: 0.5 }, rv(-0.45, 0.45));
      const origin = add(target, scale(rv(-1, 1), r(3, 8)));
      const d = { x: target.x - origin.x, y: target.y - origin.y, z: target.z - origin.z };
      if (Math.max(Math.abs(origin.x - 0.5), Math.abs(origin.y - 0.5), Math.abs(origin.z - 0.5)) <= 0.5) continue;
      const dir = scale(d, 1 / len(d));
      const hit = computeBlockAabbIntersection(origin, dir, block);
      const p = add(origin, scale(dir, hit.distance));
      const msg = `origin ${fmt(origin)} dir ${fmt(dir)} → 交点 ${fmt(p)}`;
      expect(hit.normal, msg).not.toBeNull();
      // 表面：どれか 1 軸が 0 か 1 で、ほかはブロックの範囲内
      for (const a of ["x", "y", "z"] as const) {
        expect(p[a], msg).toBeGreaterThanOrEqual(-1e-9);
        expect(p[a], msg).toBeLessThanOrEqual(1 + 1e-9);
      }
      const n = hit.normal!;
      expect(n.x * dir.x + n.y * dir.y + n.z * dir.z, `法線がレイと向き合っていない。${msg}`).toBeLessThan(0);
      // 法線の側の面の上にある
      const axis = n.x !== 0 ? "x" : n.y !== 0 ? "y" : "z";
      expect(p[axis], msg).toBeCloseTo(n[axis] < 0 ? 0 : 1, 9);
    }
  });
});

describe("calculatePointToAABBDistance", () => {
  const aabb = { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 3, z: 4 } };

  it("中の点の距離は 0", () => {
    const res = calculatePointToAABBDistance({ x: 1, y: 1, z: 1 }, aabb);
    expect(res.distance).toBe(0);
  });

  it("3D の距離は水平と垂直の距離から三平方で求まり、どれも 0 以上", () => {
    const { rv } = seededRandom();
    for (let i = 0; i < 200; i++) {
      const p = rv(-5, 8);
      const res = calculatePointToAABBDistance(p, aabb);
      expect(res.horizontal).toBeGreaterThanOrEqual(0);
      expect(res.vertical).toBeGreaterThanOrEqual(0);
      expect(res.distance).toBeCloseTo(Math.hypot(res.horizontal, res.vertical), 9);
    }
  });

  it("真上の点は、上面からの高さだけ離れている", () => {
    const res = calculatePointToAABBDistance({ x: 1, y: 5, z: 1 }, aabb);
    expect(res.distance).toBeCloseTo(2, 9);
    expect(res.verticalTop).toBeCloseTo(2, 9);
  });
});

describe("getNearestFaceDirectionVector", () => {
  it.each([
    [{ x: 3, z: 1 }, { x: 1, y: 0, z: 0 }],
    [{ x: -3, z: 1 }, { x: -1, y: 0, z: 0 }],
    [{ x: 1, z: 3 }, { x: 0, y: 0, z: 1 }],
    [{ x: 1, z: -3 }, { x: 0, y: 0, z: -1 }],
    [{ x: 2, z: 2 }, { x: 1, y: 0, z: 0 }], // 同じ大きさなら X を優先
    [{ x: 0, z: 0 }, { x: 0, y: 0, z: 0 }],
  ])("%o → %o", (v, expected) => {
    expect(getNearestFaceDirectionVector(v)).toEqual(expected);
  });
});
