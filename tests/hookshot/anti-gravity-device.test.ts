// 反重力フックの投げた装置（カウントダウン・速度・自動操作・向き）と、境界の点の性質。
// 仕様：note/ideas/3-promising/anti-gravity-straight-throw.md
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { antiGravityHookshotConfig } from "../../src/modules/hookshot/hooks/anti-gravity/config";
import {
  getBoundaryPatchRadius,
  getCylinderSideDistance,
  getBoundaryPointSize,
  getDeviceLaunchVelocity,
  stepDeviceVelocity,
  rotateTowards,
  getTrajectoryGravityDir,
  stepDeviceAutopilot,
  chooseDeployGravityDir,
  shouldResetPreviousDeployDir,
  getDeviceWobbleOffset,
  clampYToHeightRange,
  getCylinderPatchPoints,
  getPlanePatchPoints,
  clampCellYToHeightRange,
  findHeightRangeExit,
  isWithinHeightRange,
  getDeviceChargeStart,
  getCountdownNotePitch,
  getDeviceStage,
  toDominantAxis,
  extrapolateTurn,
} from "../../src/modules/hookshot/hooks/anti-gravity/math";
import { add, fmt, scale, seededRandom } from "../helpers";

const SIX_AXES: Vector3[] = [
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
];

/** 装置を投げてから展開するまでの tick 数（当たった tick を landedAt で与える。当たったら先は landedAt のまま） */
function ticksUntilDeploy(landedAt: number | undefined, config: { flightTicks: number; chargeTicks: number }): number {
  for (let t = 0; t < 1000; t++) {
    const landed = landedAt !== undefined && t >= landedAt ? landedAt : undefined;
    if (getDeviceStage(t, landed, config) === "deploy") return t;
  }
  return Infinity;
}

describe("投げた装置のカウントダウン", () => {
  const config = antiGravityHookshotConfig.device;

  it("段階は 飛翔猶予 → 効果音付き猶予 → 展開 の順で、戻らない", () => {
    const order = { flight: 0, charge: 1, deploy: 2 };
    for (const landedAt of [undefined, 0, 1, 3, config.flightTicks - 1, config.flightTicks + 2]) {
      let last = 0;
      for (let t = 0; t <= config.flightTicks + config.chargeTicks + 5; t++) {
        const landed = landedAt !== undefined && t >= landedAt ? landedAt : undefined;
        const stage = order[getDeviceStage(t, landed, config)];
        expect(stage >= last, `当たった tick ${landedAt}: ${t} tick 目に段階が戻った`).toBe(true);
        last = stage;
      }
      expect(last, `当たった tick ${landedAt}: 展開まで進まない`).toBe(2);
    }
  });

  it("当たらなければ、飛翔猶予と効果音付き猶予を合わせた時間で展開する", () => {
    expect(ticksUntilDeploy(undefined, config), "当たらないときの展開までの時間がずれている").toBe(
      config.flightTicks + config.chargeTicks,
    );
  });

  it("飛翔猶予のうちに当たると、残りを飛ばして、当たってから効果音付き猶予の長さで展開する", () => {
    for (let landedAt = 0; landedAt < config.flightTicks; landedAt++) {
      expect(ticksUntilDeploy(landedAt, config), `${landedAt} tick 目に当たったとき`).toBe(landedAt + config.chargeTicks);
    }
  });

  it("効果音付き猶予に入ってから当たっても、展開は遅れない（全体の時間を超えない）", () => {
    const total = config.flightTicks + config.chargeTicks;
    for (let landedAt = config.flightTicks; landedAt < total; landedAt++) {
      expect(ticksUntilDeploy(landedAt, config), `${landedAt} tick 目に当たったとき展開が遅れた`).toBe(total);
    }
  });

});

// 展開・回収の待ち時間の音。等間隔のピッチは音程が半音の途中に落ちて音痴に聞こえ、投げてからの tick の偶奇で鳴らしていたので
// 奇数の tick に当たると別の高さの音になっていた（2026-12-13 に人が挙げた）。
// 仕様：note/docs/specs/anti-gravity-hookshot-spec-latest.md の「カウントダウン」、math.ts の getCountdownNotePitch
describe("展開・回収の待ち時間の音", () => {
  const device = antiGravityHookshotConfig.device;
  const effects = antiGravityHookshotConfig.effects;
  const field = antiGravityHookshotConfig.field;
  const notes = (semitones: readonly number[], ticks: number) => {
    const out: { offset: number; pitch: number }[] = [];
    for (let offset = 0; offset < ticks; offset++) {
      const pitch = getCountdownNotePitch(offset, effects.chargeSoundIntervalTicks, semitones, effects.chargeBaseSemitone);
      if (pitch !== null) out.push({ offset, pitch });
    }
    return out;
  };
  /** 投げてから展開までに鳴るチャージ音（効果音付き猶予に入ってからの tick と高さ） */
  const chargeNotes = (landedAt: number | undefined) => {
    const out: { offset: number; pitch: number }[] = [];
    for (let t = 0; t <= device.flightTicks + device.chargeTicks; t++) {
      const landed = landedAt !== undefined && t >= landedAt ? landedAt : undefined;
      if (getDeviceStage(t, landed, device) !== "charge") continue;
      const offset = t - getDeviceChargeStart(landed, device);
      const pitch = getCountdownNotePitch(offset, effects.chargeSoundIntervalTicks, effects.chargeNoteSemitones, effects.chargeBaseSemitone);
      if (pitch !== null) out.push({ offset, pitch });
    }
    return out;
  };

  it("音は音階に乗る（ピッチが 2 の (整数 / 12) 乗）。Minecraft の音の高さの範囲（0.5〜2）に収まる", () => {
    for (const { pitch } of notes(effects.chargeNoteSemitones, 100)) {
      const semitone = 12 * Math.log2(pitch);
      expect(Math.abs(semitone - Math.round(semitone)), `ピッチ ${pitch} が半音の途中（${semitone.toFixed(2)} 半音）`).toBeLessThan(1e-9);
      expect(pitch >= 0.5 && pitch <= 2, `ピッチ ${pitch} が 0.5〜2 の外`).toBe(true);
    }
  });

  it("展開の待ち時間に、全部の音が低い順に等間隔で鳴り、展開より前に鳴り終わる", () => {
    const got = chargeNotes(undefined);
    expect(got.length, "鳴る音の数が音の並びの数と違う（展開までに鳴り切らない）").toBe(effects.chargeNoteSemitones.length);
    got.forEach((n, i) => {
      expect(n.offset, `${i + 1} 音目が等間隔でない`).toBe(i * effects.chargeSoundIntervalTicks);
      if (i > 0) expect(n.pitch > got[i - 1].pitch, `${i + 1} 音目が前より高くない`).toBe(true);
    });
  });

  it("ブロックに当たっても当たらなくても、同じ音が同じ間隔で鳴る（当たった tick によらない）", () => {
    const base = chargeNotes(undefined);
    for (let landedAt = 0; landedAt < device.flightTicks + device.chargeTicks; landedAt++) {
      expect(chargeNotes(landedAt), `${landedAt} tick 目に当たると、当たらないときと違う音になる`).toEqual(base);
    }
  });

  it("回収の待ち時間には、同じ音を高い順に鳴らし、重力場が消える前に鳴り終わる", () => {
    const up = notes(effects.chargeNoteSemitones, field.dismissTicks).map((n) => n.pitch);
    const down = notes([...effects.chargeNoteSemitones].reverse(), field.dismissTicks).map((n) => n.pitch);
    expect(down, "回収の音が、展開の音を逆にしたものでない").toEqual([...up].reverse());
    expect(down.length, "回収の待ち時間に全部の音が鳴り切らない").toBe(effects.chargeNoteSemitones.length);
  });
});

describe("高さの範囲（最低高度〜最高高度）で止める", () => {
  const { rv, r } = seededRandom(11);
  const range = { min: -64, max: 320 };

  it("線分が範囲から出る位置は、ちょうど最高高度か最低高度の面の上にあり、その手前は範囲の中", () => {
    for (let i = 0; i < 2000; i++) {
      const from = { ...rv(-50, 50), y: r(range.min, range.max - 1e-3) };
      const to = add(from, rv(-80, 80));
      const s = findHeightRangeExit(from, to, range);
      const leaves = to.y >= range.max || to.y < range.min;
      expect(s !== undefined, `${fmt(from)} → ${fmt(to)}: 範囲から出るかの判定がずれている`).toBe(leaves);
      if (s === undefined) continue;
      expect(s >= 0 && s <= 1, `出る位置の割合 ${s} が 0〜1 の外`).toBe(true);
      const y = from.y + (to.y - from.y) * s;
      const plane = to.y >= range.max ? range.max : range.min;
      expect(Math.abs(y - plane), `出る位置の高さ ${y} が面 ${plane} の上にない`).toBeLessThan(1e-6);
    }
  });

  it("始点が範囲の外なら、その場（割合 0）で止まる", () => {
    for (const y of [range.max, range.max + 10, range.min - 0.5]) {
      expect(findHeightRangeExit({ x: 0, y, z: 0 }, { x: 0, y: y + 5, z: 0 }, range), `高さ ${y} から`).toBe(0);
    }
  });

  it("止まったマスは、どの高さからでも範囲の中のマスになる", () => {
    for (let i = 0; i < 1000; i++) {
      const y = r(range.min - 100, range.max + 100);
      const cell = clampCellYToHeightRange(y, range);
      expect(Number.isInteger(cell) && isWithinHeightRange(cell, range) && isWithinHeightRange(cell + 0.5, range), `高さ ${y.toFixed(2)} のマス ${cell} が範囲の外`).toBe(true);
    }
  });
});

describe("境界の近くの詳しい点（自分から境界へ垂直に伸ばした直線のまわりの、決まった大きさの範囲）", () => {
  const { rv, r } = seededRandom(23);
  const SPACING = 1;
  const PATCH = 4;
  const SHOW = 16;

  /** 点 p から、軸から center を通って垂直に伸ばした直線までの距離 */
  function distanceToRadialLine(p: Vector3, center: Vector3, axisCenter: Vector3, axis: Vector3): number {
    const rel = { x: center.x - axisCenter.x, y: center.y - axisCenter.y, z: center.z - axisCenter.z };
    const along = rel.x * axis.x + rel.y * axis.y + rel.z * axis.z;
    const origin = add(axisCenter, scale(axis, along));
    const n0 = { x: center.x - origin.x, y: center.y - origin.y, z: center.z - origin.z };
    const n = scale(n0, 1 / Math.hypot(n0.x, n0.y, n0.z));
    const q = { x: p.x - origin.x, y: p.y - origin.y, z: p.z - origin.z };
    const k = q.x * n.x + q.y * n.y + q.z * n.z;
    return Math.hypot(q.x - n.x * k, q.y - n.y * k, q.z - n.z * k);
  }

  it("円柱の側面の点は、どれも側面の上にあり、自分を通る直線から範囲の半径以内にある", () => {
    // 点ごとに expect すると数万回になって重いので、外れた点を集めて最後に確かめる
    const failures: string[] = [];
    for (let i = 0; i < 300; i++) {
      const axis = SIX_AXES[i % SIX_AXES.length];
      const axisCenter = rv(-50, 50);
      const radius = r(3, 50);
      const side = SIX_AXES.find((s) => Math.abs(s.x * axis.x + s.y * axis.y + s.z * axis.z) < 0.5)!;
      const center = add(add(axisCenter, scale(axis, r(-100, 100))), scale(side, radius + r(-SHOW, SHOW)));
      for (const p of getCylinderPatchPoints(center, axisCenter, axis, radius, PATCH, SHOW, SPACING)) {
        const rel = { x: p.x - axisCenter.x, y: p.y - axisCenter.y, z: p.z - axisCenter.z };
        const along = rel.x * axis.x + rel.y * axis.y + rel.z * axis.z;
        const radial = Math.hypot(rel.x - axis.x * along, rel.y - axis.y * along, rel.z - axis.z * along);
        if (!(Math.abs(radial - radius) < 1e-6)) failures.push(`点 ${fmt(p)} が半径 ${radius.toFixed(2)} の側面の上にない`);
        if (!(distanceToRadialLine(p, center, axisCenter, axis) <= PATCH + 1e-9)) failures.push(`点 ${fmt(p)} が範囲の外`);
      }
    }
    expect(failures.slice(0, 5), "側面の上にない点・範囲の外の点がある").toEqual([]);
  });

  it("点の数は、境界までの距離によらず範囲の大きさで決まる（近づいても増えない）", () => {
    for (let i = 0; i < 100; i++) {
      const axis = SIX_AXES[i % SIX_AXES.length];
      const side = SIX_AXES.find((s) => Math.abs(s.x * axis.x + s.y * axis.y + s.z * axis.z) < 0.5)!;
      const axisCenter = rv(-50, 50);
      const radius = r(10, 50);
      const along = scale(axis, Math.round(r(-50, 50)));
      const counts = [0, 2, 8, 15].map(
        (d) => getCylinderPatchPoints(add(add(axisCenter, along), scale(side, radius - d)), axisCenter, axis, radius, PATCH, SHOW, SPACING).length,
      );
      const max = Math.max(...counts);
      expect(max, `距離ごとの点の数 ${counts.join(", ")} が範囲の面積から大きく外れた`).toBeLessThanOrEqual(Math.ceil((Math.PI * (PATCH + SPACING) ** 2) / SPACING ** 2));
      expect(Math.min(...counts), `距離ごとの点の数 ${counts.join(", ")} のどれかで点がない`).toBeGreaterThan(0);
    }
  });

  it("境界まで見え始める距離より遠ければ点はない", () => {
    for (let i = 0; i < 300; i++) {
      const axis = SIX_AXES[i % SIX_AXES.length];
      const side = SIX_AXES.find((s) => Math.abs(s.x * axis.x + s.y * axis.y + s.z * axis.z) < 0.5)!;
      const axisCenter = rv(-50, 50);
      const radius = r(3, 50);
      const far = add(axisCenter, scale(side, radius + SHOW + r(0.01, 20)));
      expect(getCylinderPatchPoints(far, axisCenter, axis, radius, PATCH, SHOW, SPACING), "側面から遠いのに点がある").toEqual([]);
      const center = rv(-50, 50);
      expect(getPlanePatchPoints(center, center.y + (SHOW + r(0.01, 20)) * (i % 2 ? 1 : -1), PATCH, SHOW, SPACING), "面から遠いのに点がある").toEqual([]);
    }
  });

  it("水平な面の点は、面の上にあり、自分の真上・真下から範囲の半径以内", () => {
    // 点ごとに expect すると重いので、外れた点を集めて最後に確かめる
    const failures: string[] = [];
    for (let i = 0; i < 300; i++) {
      const center = rv(-50, 50);
      const y = center.y + r(-SHOW, SHOW);
      const points = getPlanePatchPoints(center, y, PATCH, SHOW, SPACING);
      expect(points.length, "見え始める距離の内側なのに点がない").toBeGreaterThan(0);
      for (const p of points) {
        if (p.y !== y) failures.push(`点 ${fmt(p)} が面の高さ ${y} にない`);
        if (!(Math.hypot(p.x - center.x, p.z - center.z) <= PATCH + 1e-9)) failures.push(`点 ${fmt(p)} が範囲の外`);
      }
    }
    expect(failures.slice(0, 5), "面の上にない点・範囲の外の点がある").toEqual([]);
  });

  it("点の大きさは、目から遠いほど大きく、近くと遠くの値の間に収まる", () => {
    let last = -Infinity;
    for (let d = 0; d <= SHOW * 1.5; d += 0.5) {
      const size = getBoundaryPointSize(d, SHOW, 0.06, 0.2);
      expect(size >= 0.06 && size <= 0.2, `距離 ${d} の大きさ ${size} が範囲の外`).toBe(true);
      expect(size >= last, `距離 ${d} で大きさが小さくなった`).toBe(true);
      last = size;
    }
  });
});

describe("飛んでいる装置の速度（投げたときの速度がのり、飛ぶ向き以外は空気抵抗で減る）", () => {
  const { rv, r } = seededRandom(31);
  const unit = (v: Vector3) => scale(v, 1 / Math.hypot(v.x, v.y, v.z));
  const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;
  const across = (v: Vector3, dir: Vector3) => {
    const k = dot(v, dir);
    return Math.hypot(v.x - dir.x * k, v.y - dir.y * k, v.z - dir.z * k);
  };

  it("投げた瞬間: 飛ぶ向きの速さは speed に前向きの速度だけ足したもので、横向きの速度はそのままのる", () => {
    for (let i = 0; i < 2000; i++) {
      const dir = unit(rv(-1, 1));
      const speed = r(0.5, 5);
      const pv = rv(-4, 4);
      const v = getDeviceLaunchVelocity(dir, speed, pv);
      expect(dot(v, dir), `向き ${fmt(dir)}・速度 ${fmt(pv)} で、飛ぶ向きの速さがずれた`).toBeCloseTo(speed + Math.max(0, dot(pv, dir)), 9);
      expect(across(v, dir), `向き ${fmt(dir)}・速度 ${fmt(pv)} で、横向きの速度がそのままのっていない`).toBeCloseTo(across(pv, dir), 9);
    }
  });

  it("曲げなければ、飛ぶ向きの速さは減らず、横向きの速度は 1 tick ごとに (1 − 空気抵抗) 倍になる", () => {
    for (let i = 0; i < 1000; i++) {
      const dir = unit(rv(-1, 1));
      const speed = r(0.5, 5);
      const drag = r(0, 1);
      let v = getDeviceLaunchVelocity(dir, speed, rv(-4, 4));
      for (let t = 0; t < 20; t++) {
        const next = stepDeviceVelocity(v, dir, dir, speed, drag);
        expect(dot(next, dir), `${t} tick 目に飛ぶ向きの速さが変わった`).toBeCloseTo(dot(v, dir), 9);
        expect(across(next, dir), `${t} tick 目に横向きの速度が空気抵抗どおりに減っていない`).toBeCloseTo(across(v, dir) * (1 - drag), 9);
        v = next;
      }
    }
  });

  it("曲げても、新しい向きの速さは前の向きの速さ（speed 以上）のままで、横向きの速度は増えない", () => {
    for (let i = 0; i < 2000; i++) {
      const dir = unit(rv(-1, 1));
      const newDir = unit(rv(-1, 1));
      const speed = r(0.5, 5);
      const drag = r(0, 1);
      const v = add(scale(dir, r(0, 8)), rv(-3, 3));
      const next = stepDeviceVelocity(v, dir, newDir, speed, drag);
      expect(dot(next, newDir), `曲げたら速さが変わった（前 ${dot(v, dir).toFixed(3)}）`).toBeCloseTo(Math.max(speed, dot(v, dir)), 9);
      expect(across(next, newDir) <= across(v, dir) + 1e-9, `曲げたら横向きの速度が増えた`).toBe(true);
    }
  });

  it("後ろへ投げても、飛ぶ向きへ speed より遅くならず、横向きの速度は 0 へ近づく（速度が飛ぶ向きへそろう）", () => {
    for (let i = 0; i < 300; i++) {
      const dir = SIX_AXES[i % SIX_AXES.length];
      const speed = r(0.5, 5);
      let v = getDeviceLaunchVelocity(dir, speed, add(scale(dir, -r(0, 6)), rv(-4, 4)));
      expect(dot(v, dir), "後ろへ投げたら speed より遅くなった").toBeGreaterThanOrEqual(speed - 1e-9);
      for (let t = 0; t < 60; t++) v = stepDeviceVelocity(v, dir, dir, speed, 0.2);
      expect(across(v, dir), "空気抵抗で横向きの速度が消えていない").toBeLessThan(1e-4);
    }
  });
});

describe("境界の点を描く範囲の半径（境界までの距離で広がる）", () => {
  const SHOW = 16;
  const FULL = 8;
  const MAX = 5;

  it("見え始める距離より遠ければ 0、近づくほど広がり、最大に届いた後は変わらない", () => {
    let last = -Infinity;
    for (let d = SHOW + 4; d >= 0; d -= 0.25) {
      const radius = getBoundaryPatchRadius(d, SHOW, FULL, MAX);
      expect(radius >= 0 && radius <= MAX, `距離 ${d} の半径 ${radius} が 0〜最大の外`).toBe(true);
      if (d > SHOW) expect(radius, `見え始める距離より遠い ${d} で範囲がある`).toBe(0);
      if (d <= FULL) expect(radius, `最大になる距離より近い ${d} で最大でない`).toBe(MAX);
      expect(radius >= last, `距離 ${d} に近づいたのに範囲が狭くなった`).toBe(true);
      last = radius;
    }
  });

  it("円柱の側面までの距離は、側面の上で 0、軸から離れた分だけ増える", () => {
    const { r, rv } = seededRandom(53);
    for (let i = 0; i < 300; i++) {
      const axis = SIX_AXES[i % SIX_AXES.length];
      const side = SIX_AXES.find((s) => Math.abs(s.x * axis.x + s.y * axis.y + s.z * axis.z) < 0.5)!;
      const axisCenter = rv(-50, 50);
      const radius = r(3, 50);
      const offset = r(0, 60);
      const point = add(add(axisCenter, scale(axis, r(-100, 100))), scale(side, offset));
      expect(getCylinderSideDistance(point, axisCenter, axis, radius), `軸から ${offset.toFixed(2)} の点`).toBeCloseTo(Math.abs(offset - radius), 9);
    }
  });
});

describe("飛ぶ向きを視点へ曲げる（1 tick に曲がる角度の上限）", () => {
  const { rv, r } = seededRandom(61);
  const unit = (v: Vector3) => scale(v, 1 / Math.hypot(v.x, v.y, v.z));
  const angle = (a: Vector3, b: Vector3) => Math.acos(Math.min(1, Math.max(-1, a.x * b.x + a.y * b.y + a.z * b.z)));

  it("1 tick に上限より大きく曲がらず、上限の分だけ視点の向きへ近づく（差が上限以下なら視点の向きになる）", () => {
    for (let i = 0; i < 3000; i++) {
      const from = unit(rv(-1, 1));
      const target = unit(rv(-1, 1));
      const max = r(0, Math.PI);
      const next = rotateTowards(from, target, max);
      const before = angle(from, target);
      expect(Math.hypot(next.x, next.y, next.z), "向きが単位ベクトルでない").toBeCloseTo(1, 9);
      expect(angle(from, next) <= max + 1e-6, `上限 ${max.toFixed(3)} より大きく曲がった`).toBe(true);
      expect(angle(next, target), `視点の向きへ上限の分だけ近づいていない（差 ${before.toFixed(3)}）`).toBeCloseTo(Math.max(0, before - max), 6);
    }
  });

  it("ちょうど逆向きの視点でも、上限の角度だけ曲がる", () => {
    for (let i = 0; i < 300; i++) {
      const from = unit(rv(-1, 1));
      const max = r(0.01, 1);
      const next = rotateTowards(from, scale(from, -1), max);
      expect(angle(from, next), "逆向きの視点で曲がる角度が上限と違う").toBeCloseTo(max, 6);
    }
  });
});

describe("展開する重力の向き（軌跡の最後の数 tick に進んだ向き）と、高さの範囲へ寄せる", () => {
  const { rv, r } = seededRandom(71);

  it("軌跡の最初から最後へ進んだ向きの、一番大きい成分の軸になる（途中の曲がり方によらない）", () => {
    for (let i = 0; i < 2000; i++) {
      const path = Array.from({ length: 1 + Math.floor(r(1, 5)) }, () => rv(-20, 20));
      const moved = {
        x: path[path.length - 1].x - path[0].x,
        y: path[path.length - 1].y - path[0].y,
        z: path[path.length - 1].z - path[0].z,
      };
      const dir = getTrajectoryGravityDir(path, rv(-1, 1));
      const abs = [Math.abs(moved.x), Math.abs(moved.y), Math.abs(moved.z)];
      const comp = [dir.x, dir.y, dir.z];
      const k = comp.findIndex((c) => c !== 0);
      expect(comp.filter((c) => c !== 0).length, "6 軸のどれかになっていない").toBe(1);
      expect(abs[k], `進んだ向き ${fmt(moved)} の一番大きい成分の軸でない`).toBe(Math.max(...abs));
      expect(Math.sign(comp[k]), "進んだ向きと逆の軸になった").toBe(Math.sign([moved.x, moved.y, moved.z][k]));
    }
  });

  it("位置が 1 つだけ・ほとんど進んでいなければ、代わりの向き（飛ぶ向き）の軸になる", () => {
    for (let i = 0; i < 300; i++) {
      const p = rv(-20, 20);
      const fallback = rv(-1, 1);
      expect(getTrajectoryGravityDir([p], fallback), "位置 1 つで代わりの向きを使っていない").toEqual(getTrajectoryGravityDir([rv(0, 0), fallback], fallback));
      expect(getTrajectoryGravityDir([p, { ...p }], fallback), "進んでいないのに代わりの向きを使っていない").toEqual(getTrajectoryGravityDir([{ x: 0, y: 0, z: 0 }, fallback], fallback));
    }
  });

  it("高さは範囲の端から margin 内側に収まり、もともと内側なら変わらない", () => {
    const range = { min: -64, max: 320 };
    for (let i = 0; i < 1000; i++) {
      const y = r(-200, 450);
      const margin = r(0, 1);
      const clamped = clampYToHeightRange(y, range, margin);
      expect(clamped >= range.min + margin - 1e-9 && clamped <= range.max - margin + 1e-9, `高さ ${y.toFixed(2)} が範囲の内側に寄っていない`).toBe(true);
      if (y >= range.min + margin && y <= range.max - margin) expect(clamped, "内側の高さが変わった").toBe(y);
    }
  });
});

describe("展開直前の自動操作（軸の向きへなめらかに曲げ、最後の tick で加速）", () => {
  const { rv, r } = seededRandom(83);
  const unit = (v: Vector3) => scale(v, 1 / Math.hypot(v.x, v.y, v.z));
  const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;
  const angle = (a: Vector3, b: Vector3) => Math.acos(Math.min(1, Math.max(-1, dot(a, b))));

  it("決めた tick 数で均等に曲がり、最後の tick は速度ごと軸と同じ向きで、最後の速さ以上になる", () => {
    for (let i = 0; i < 2000; i++) {
      const axis = SIX_AXES[i % SIX_AXES.length];
      // 一番平行な軸を選ぶので、軸とのなす角は 90° 未満
      let dir = unit(rv(-1, 1));
      if (dot(dir, axis) <= 0.05) dir = unit(add(dir, scale(axis, 1.2 - dot(dir, axis))));
      const ticks = 1 + Math.floor(r(0, 4));
      const speed = r(0.5, 4);
      const finalSpeed = r(speed, 10);
      let velocity = add(scale(dir, r(speed, 6)), rv(-3, 3));
      const start = angle(dir, axis);
      for (let remaining = ticks; remaining >= 1; remaining--) {
        const before = angle(dir, axis);
        const next = stepDeviceAutopilot(velocity, dir, axis, remaining, speed, finalSpeed);
        const turned = angle(dir, next.direction);
        expect(turned, `残り ${remaining} tick で均等に曲がっていない（全体 ${start.toFixed(3)}）`).toBeCloseTo(before / remaining, 6);
        expect(dot(next.velocity, next.direction) >= speed - 1e-9, "自動操作で speed より遅くなった").toBe(true);
        dir = next.direction;
        velocity = next.velocity;
      }
      expect(angle(dir, axis), "最後の tick の向きが軸と同じでない").toBeLessThan(1e-6);
      const v = Math.hypot(velocity.x, velocity.y, velocity.z);
      expect(dot(velocity, axis) / v, "最後の tick の速度が軸と平行でない（軌跡が軸と重ならない）").toBeGreaterThan(1 - 1e-9);
      expect(v >= finalSpeed - 1e-9, `最後の tick の速さ ${v} が ${finalSpeed} より遅い`).toBe(true);
    }
  });
});

describe("同じ向きに続けて展開できない（前に展開した向きを避ける）", () => {
  const { rv, r } = seededRandom(97);
  const same = (a: Vector3, b: Vector3) => a.x === b.x && a.y === b.y && a.z === b.z;

  it("軌跡の向きが前の向きと同じなら、前の向きを除いた中で一番平行な向きにし、違えばそのまま", () => {
    for (let i = 0; i < 3000; i++) {
      const path = [rv(-20, 20), rv(-20, 20)];
      const previous = SIX_AXES[i % SIX_AXES.length];
      const plain = getTrajectoryGravityDir(path, { x: 0, y: -1, z: 0 });
      const { gravityDir, forced } = chooseDeployGravityDir(path, { x: 0, y: -1, z: 0 }, previous);
      expect(same(gravityDir, previous), `前の向き ${fmt(previous)} と同じ向きに展開した`).toBe(false);
      expect(forced, "強制したかどうかが、軌跡の向きと前の向きが同じかと食い違う").toBe(same(plain, previous));
      if (!forced) {
        expect(gravityDir, "前の向きと違うのに向きが変わった").toEqual(plain);
      } else {
        const moved = { x: path[1].x - path[0].x, y: path[1].y - path[0].y, z: path[1].z - path[0].z };
        const d = (a: Vector3) => a.x * moved.x + a.y * moved.y + a.z * moved.z;
        const best = Math.max(...SIX_AXES.filter((a) => !same(a, previous)).map(d));
        expect(d(gravityDir), "前の向きを除いた中で一番平行な向きでない").toBeCloseTo(best, 9);
      }
    }
  });

  it("前の向きがなければ、軌跡の向きのまま（強制しない）", () => {
    for (let i = 0; i < 300; i++) {
      const path = [rv(-20, 20), rv(-20, 20)];
      const { gravityDir, forced } = chooseDeployGravityDir(path, { x: 0, y: -1, z: 0 }, undefined);
      expect(forced, "前の向きがないのに強制した").toBe(false);
      expect(gravityDir, "前の向きがないのに向きが変わった").toEqual(getTrajectoryGravityDir(path, { x: 0, y: -1, z: 0 }));
    }
  });

  it("記録が消えるのは、水に触れたとき、体の重力がなく地面に立ったとき、体の重力がありホバーしているときだけ", () => {
    for (const hasBody of [false, true]) {
      for (const hovering of [false, true]) {
        for (const onGround of [false, true]) {
          for (const inWater of [false, true]) {
            const expected = inWater || (hasBody ? hovering : onGround);
            expect(shouldResetPreviousDeployDir(hasBody, hovering, onGround, inWater), `体の重力 ${hasBody}・ホバー ${hovering}・接地 ${onGround}・水 ${inWater}`).toBe(expected);
          }
        }
      }
    }
  });

  it("揺れのずれは、飛ぶ向きに垂直で、大きさの上限を超えない", () => {
    for (let i = 0; i < 2000; i++) {
      const v = rv(-1, 1);
      const dir = scale(v, 1 / Math.hypot(v.x, v.y, v.z));
      const amplitude = r(0, 1);
      const o = getDeviceWobbleOffset(dir, Math.floor(r(0, 1000)), amplitude, 8);
      expect(Math.abs(o.x * dir.x + o.y * dir.y + o.z * dir.z), "揺れが飛ぶ向きにずれている").toBeLessThan(1e-9);
      expect(Math.hypot(o.x, o.y, o.z) <= amplitude * Math.hypot(1, 0.6) + 1e-9, "揺れが大きすぎる").toBe(true);
    }
  });
});

// 長押しで曲げたら、曲がっていく先の軸へ L 字に曲がる（S 字に戻らず、目線を外した先へも急に曲がらない）。
// 背景（どちらも 2026-12-13 に人が挙げた）：
//   - 自動操作に入る瞬間に軌跡で軸を決めていたので、曲げ切れていないと元の軸が選ばれ、元の向きへ曲げ戻されて S 字になった
//   - 視線で決めるようにしたら、十分曲げたと思って目線を外した先へ、自動操作が急に曲げた
// 今は、装置の向きに曲がっている勢い（直前の tick の分のまま autopilotTicks tick）を足した向きで決める（視線は見ない）。
// 仕様：note/docs/specs/anti-gravity-hookshot-spec-latest.md の「展開直前の自動操作」、math.ts の extrapolateTurn・chooseDeployGravityDir
describe("自動操作の軸は、装置の向きと曲がっている勢いで決める", () => {
  const { rv, r } = seededRandom(131);
  const c = antiGravityHookshotConfig.device;
  const same = (a: Vector3, b: Vector3) => a.x === b.x && a.y === b.y && a.z === b.z;
  const dotv = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;
  const unit = (v: Vector3) => scale(v, 1 / Math.hypot(v.x, v.y, v.z));
  const angleOf = (a: Vector3, b: Vector3) => Math.acos(Math.min(1, Math.max(-1, dotv(a, b))));

  it("曲がり続けた向きは、単位ベクトルで、直前に曲がった角度 × tick 数（最大 90°）だけ同じ向きへ先にある", () => {
    for (let i = 0; i < 2000; i++) {
      const prev = unit(rv(-1, 1));
      const turn = r(0.001, 0.3);
      const dir = rotateTowards(prev, unit(rv(-1, 1)), turn);
      const step = angleOf(prev, dir);
      if (step < 1e-4) continue;
      const ticks = 1 + Math.floor(r(0, 8));
      const out = extrapolateTurn(dir, prev, ticks);
      expect(Math.hypot(out.x, out.y, out.z), "単位ベクトルでない").toBeCloseTo(1, 9);
      const want = Math.min(Math.PI / 2, step * ticks);
      expect(angleOf(dir, out), `今の向きから ${want} rad 先でない`).toBeCloseTo(want, 6);
      expect(angleOf(prev, out), "曲がっている向きと逆へ戻った").toBeGreaterThan(angleOf(prev, dir) - 1e-9);
    }
    const d = unit(rv(-1, 1));
    expect(extrapolateTurn(d, d, 5), "曲がっていないのに向きが変わった").toEqual(d);
  });

  it("向きを渡すと、軌跡によらずその向きに一番平行な軸（前の向きと同じなら、それを除いてその向きに一番平行な軸）", () => {
    for (let i = 0; i < 2000; i++) {
      const path = [rv(-20, 20), rv(-20, 20)];
      const heading = rv(-1, 1);
      const none = chooseDeployGravityDir(path, { x: 0, y: -1, z: 0 }, undefined, heading);
      expect(none.gravityDir, `向き ${fmt(heading)} に一番平行な軸でない（軌跡で決めた）`).toEqual(toDominantAxis(heading));
      expect(none.forced, "前の向きがないのに強制した").toBe(false);
      const previous = SIX_AXES[i % SIX_AXES.length];
      const { gravityDir, forced } = chooseDeployGravityDir(path, { x: 0, y: -1, z: 0 }, previous, heading);
      expect(same(gravityDir, previous), `前の向き ${fmt(previous)} と同じ向きに展開した`).toBe(false);
      if (forced) {
        const best = Math.max(...SIX_AXES.filter((a) => !same(a, previous)).map((a) => dotv(a, heading)));
        expect(dotv(gravityDir, heading), "前の向きを除いた中で、その向きに一番平行な向きでない").toBeCloseTo(best, 9);
      }
    }
  });

  /**
   * 投げてから展開までを、runtime の moveDevice と同じ順で進める（純粋関数だけ）。
   * viewAt(e) はその tick の視線（undefined なら長押しをやめた）。展開する軸と、最後の tick の速度を返す
   */
  function fly(start: Vector3, viewAt: (e: number) => Vector3 | undefined) {
    const steerRad = (c.steerMaxDegPerTick * Math.PI) / 180;
    const total = c.flightTicks + c.chargeTicks;
    let dir = start;
    let prev = start;
    let vel = scale(start, c.speed);
    let axis: Vector3 | undefined;
    let held = true;
    for (let e = 1; e <= total; e++) {
      const remaining = total - e + 1;
      if (remaining <= c.autopilotTicks) {
        axis ??= chooseDeployGravityDir([], dir, undefined, extrapolateTurn(dir, prev, c.autopilotTicks)).gravityDir;
        const next = stepDeviceAutopilot(vel, dir, axis, remaining, c.speed, c.autopilotFinalSpeed);
        dir = next.direction;
        vel = next.velocity;
      } else {
        const view = viewAt(e);
        if (!view) held = false;
        const nd = held && view ? rotateTowards(dir, view, steerRad) : dir;
        vel = stepDeviceVelocity(vel, dir, nd, c.speed, c.crossDrag);
        prev = dir;
        dir = nd;
      }
    }
    return { axis: axis!, vel };
  }
  const perpendicularAxes = (start: Vector3) => SIX_AXES.filter((a) => Math.abs(dotv(a, start)) < 0.5);
  const lastSteerTick = c.flightTicks + c.chargeTicks - c.autopilotTicks;

  it("垂直な軸を見て、自動操作まで 3 tick 以上曲げ続ければ、いつ曲げ始めてもその軸へ展開して最後はその向きに飛ぶ（L 字）", () => {
    for (let i = 0; i < 300; i++) {
      const start = SIX_AXES[i % 6];
      const others = perpendicularAxes(start);
      const target = others[Math.floor(r(0, others.length))];
      const steerFrom = 1 + Math.floor(r(0, lastSteerTick - 2));
      const { axis, vel } = fly(start, (e) => (e >= steerFrom ? target : start));
      const msg = `${fmt(start)} へ投げ、${steerFrom} tick 目から ${fmt(target)} を見て曲げた`;
      expect(axis, `${msg}：曲げた先 ${fmt(target)} でなく ${fmt(axis)} に展開する（S 字に戻る）`).toEqual(target);
      expect(dotv(vel, target) / Math.hypot(vel.x, vel.y, vel.z), `${msg}：最後の tick が軸の向きに飛んでいない`).toBeGreaterThan(1 - 1e-9);
    }
  });

  it("曲げ終えたら（視線に追いついた・最後に押すのをやめた）、そのときの向きの軸へ展開する（勢いがないので戻らない）", () => {
    for (let i = 0; i < 300; i++) {
      const start = SIX_AXES[i % 6];
      const others = perpendicularAxes(start);
      const target = others[Math.floor(r(0, others.length))];
      // 投げた向きから 55〜80° の向きを見て、追いつくまで曲げる（軸の決め方は視線を見ないので、自動操作に入る瞬間の目線は関係しない）
      const aim = rotateTowards(start, target, ((55 + r(0, 25)) * Math.PI) / 180);
      const settled = fly(start, () => aim);
      const released = fly(start, (e) => (e === lastSteerTick ? undefined : aim));
      expect(settled.axis, `${fmt(aim)} を見て曲げ切ったのに、曲げた先の軸 ${fmt(target)} でない`).toEqual(target);
      expect(released.axis, `最後に押すのをやめたら、軸が ${fmt(target)} から ${fmt(released.axis)} に変わった`).toEqual(target);
    }
  });
});
