// マグネットフックとサイクロンフックの、距離・速度の曲線の性質（今の設定値で）。
// 仕様：note/docs/specs/magnet-hookshot-spec-latest.md / note/docs/specs/cyclone-hookshot-spec-latest.md
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { cycloneHookshotConfig } from "../../src/modules/hookshot/hooks/cyclone/config";
import {
  calculateAppliedSwirl,
  calculateEyeRadius,
  calculateLaunchSpeed,
  calculateReleaseCurve,
  calculateSizeFactor,
  computeCycloneAxis,
  createCycloneDynamics,
  getFallbackPerpDir,
} from "../../src/modules/hookshot/hooks/cyclone/math";
import { magnetHookshotConfig } from "../../src/modules/hookshot/hooks/magnet/config";
import {
  calculateMagnetEffectRatio,
  calculateMagnetFixedStickLocation,
  resolveMagnetContactAxis,
} from "../../src/modules/hookshot/hooks/magnet/math";
import { dot, fmt, len, seededRandom } from "../helpers";

describe("マグネットフック", () => {
  const physics = magnetHookshotConfig.physics;

  it("効果倍率は近くで 1、遠くで 0、その間は単調に下がる", () => {
    let prev = Infinity;
    for (let d = 0; d <= physics.zeroEffectDistance + 20; d += 0.5) {
      const e = calculateMagnetEffectRatio(d, physics);
      expect(e, `d=${d}`).toBeGreaterThanOrEqual(0);
      expect(e, `d=${d}`).toBeLessThanOrEqual(1);
      expect(e, `d=${d} で強くなった`).toBeLessThanOrEqual(prev + 1e-12);
      if (d <= physics.fullEffectDistance) expect(e).toBe(1);
      if (d >= physics.zeroEffectDistance) expect(e).toBe(0);
      prev = e;
    }
  });

  it("接触面の軸は 6 方向のどれかで、アンカーのある向きを指す", () => {
    const { rv } = seededRandom();
    for (let i = 0; i < 200; i++) {
      const chest = rv(-5, 5);
      const anchor = rv(-5, 5);
      const { dir } = resolveMagnetContactAxis(chest, anchor);
      expect(Math.abs(dir.x) + Math.abs(dir.y) + Math.abs(dir.z), fmt(dir)).toBe(1);
      const toAnchor = { x: anchor.x - chest.x, y: anchor.y - chest.y, z: anchor.z - chest.z };
      expect(dot(dir, toAnchor), `胸 ${fmt(chest)} アンカー ${fmt(anchor)} → ${fmt(dir)}`).toBeGreaterThanOrEqual(0);
    }
  });

  it("横の面に張り付く位置は、接触の向きと逆へずれる（アンカーの手前）", () => {
    const anchor = { x: 0, y: 10, z: 0 };
    const east = calculateMagnetFixedStickLocation(anchor, { x: 1, y: 0, z: 0 });
    expect(east.x).toBeLessThan(anchor.x);
    const south = calculateMagnetFixedStickLocation(anchor, { x: 0, y: 0, z: 1 });
    expect(south.z).toBeLessThan(anchor.z);
    // 天井（上の面）はアンカーより下、床（下の面）はアンカーより上
    expect(calculateMagnetFixedStickLocation(anchor, { x: 0, y: 1, z: 0 }).y).toBeLessThan(anchor.y);
    expect(calculateMagnetFixedStickLocation(anchor, { x: 0, y: -1, z: 0 }).y).toBeGreaterThan(anchor.y);
  });
});

describe("サイクロンフック", () => {
  const physics = cycloneHookshotConfig.physics;
  const dynamics = (perpDist: number) => createCycloneDynamics(perpDist, 0, { tangent: 0, radial: 0, axial: 0, fallY: 0 }, physics);

  it("柱の軸は単位ベクトルで、いつも上向きの成分を持ち、底面がプレイヤーを含むように傾く", () => {
    const { rv } = seededRandom();
    for (let i = 0; i < 200; i++) {
      const rel = rv(-30, 30);
      const view = rv(-1, 1);
      const axis = computeCycloneAxis(rel, view);
      const msg = `rel ${fmt(rel)} → ${fmt(axis)}`;
      expect(len(axis), msg).toBeCloseTo(1, 9);
      expect(axis.y, msg).toBeGreaterThanOrEqual(0);
      if (Math.hypot(rel.x, rel.z) > 0.05) {
        // 底面（軸に垂直な面）の上にプレイヤーがいる
        expect(dot(axis, rel), msg).toBeCloseTo(0, 6);
      }
    }
  });

  it("getFallbackPerpDir は軸と直交する単位ベクトル", () => {
    const { rv } = seededRandom();
    for (let i = 0; i < 100; i++) {
      const raw = rv(-1, 1);
      const axis: Vector3 = { x: raw.x / len(raw), y: raw.y / len(raw), z: raw.z / len(raw) };
      const p = getFallbackPerpDir(axis);
      expect(len(p)).toBeCloseTo(1, 9);
      expect(dot(p, axis)).toBeCloseTo(0, 9);
    }
  });

  it("目の半径は設定の上限と下限の間", () => {
    for (const r of [2, 5, 15, 30, 80]) {
      const eye = calculateEyeRadius(dynamics(r), physics);
      expect(eye, `初期半径 ${r}`).toBeGreaterThanOrEqual(physics.eyeMinRadius);
      expect(eye, `初期半径 ${r}`).toBeLessThanOrEqual(physics.eyeMaxRadius);
    }
  });

  it("実際の回転速度は、角運動量 / 半径 と 角速度上限 × 半径 を超えない", () => {
    const { r } = seededRandom();
    for (let i = 0; i < 200; i++) {
      const momentum = r(0, 50);
      const radius = r(0.5, 30);
      const swirl = calculateAppliedSwirl(momentum, radius, physics);
      expect(swirl).toBeLessThanOrEqual(momentum / radius + 1e-9);
      expect(swirl).toBeLessThanOrEqual(physics.maxOmega * radius + 1e-9);
    }
  });

  it("発射速度は確定時の回転速度について単調に増え、上限を超えない", () => {
    for (const radius of [5, 15, 30, 60]) {
      const state = dynamics(radius);
      let prev = -Infinity;
      for (let s = 0; s <= physics.critSpeed * 2; s += 0.05) {
        const v = calculateLaunchSpeed(s, state, physics);
        expect(v, `半径 ${radius} 回転 ${s.toFixed(2)}`).toBeLessThanOrEqual(physics.launchSpeedCap + 1e-9);
        expect(v, `半径 ${radius} 回転 ${s.toFixed(2)} で弱くなった`).toBeGreaterThanOrEqual(prev - 1e-12);
        prev = v;
      }
    }
  });

  it("大きさの係数は下限以上で、上限半径より大きくしても変わらない", () => {
    expect(calculateSizeFactor(dynamics(1), physics)).toBeGreaterThanOrEqual(physics.sizeMinFactor);
    expect(calculateSizeFactor(dynamics(physics.sizeCapRadius * 3), physics)).toBeCloseTo(
      calculateSizeFactor(dynamics(physics.sizeCapRadius), physics),
      9,
    );
  });

  it("発射後の効果の曲線は、保持のあいだ 1、そのあと 0 まで単調に下がる", () => {
    let prev = Infinity;
    for (let t = 0; t <= 40; t++) {
      const c = calculateReleaseCurve(t, 10, 20);
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(prev + 1e-12);
      if (t <= 10) expect(c).toBe(1);
      prev = c;
    }
    expect(calculateReleaseCurve(30, 10, 20)).toBe(0);
    expect(calculateReleaseCurve(11, 10, 0), "減衰時間 0 なら保持の直後に 0").toBe(0);
  });
});
