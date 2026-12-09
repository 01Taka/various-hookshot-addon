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
  isInsideCylinder,
  isWithinAngle,
  toDominantAxis,
  toDominantAxisExcluding,
} from "../../src/modules/hookshot/hooks/anti-gravity/math";
import { dot, fmt, len, seededRandom } from "../helpers";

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

describe("床までの距離を測る線の始点", () => {
  it.each(SIX_AXES.map((g) => [fmt(g), g]))("重力 %s：4 つの角、すべて床側の面の上", (_name, g) => {
    const feet = { x: 10, y: 64, z: -3 };
    const origins = getProbeOrigins(feet, g, null);
    expect(origins).toHaveLength(4);
    // どの角も重力の向きの位置が同じ（同じ面の上にある）
    const levels = origins.map((o) => dot(o, g));
    for (const l of levels) expect(l).toBeCloseTo(levels[0], 9);
  });

  it("先読みがあると、進む向きの前側の角だけが足される", () => {
    const origins = getProbeOrigins({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }, { x: 0.6, y: 0, z: 0 });
    expect(origins).toHaveLength(6);
    for (const o of origins.slice(4)) expect(o.x).toBeGreaterThan(0.6);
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
