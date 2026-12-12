// 媒質ごとの目標の速さ（mediumSpeedScale）。
// 守ること：
//   - 状況は MotionSystem が抵抗・重力を選ぶのと同じ getMotionSituation で決まる（フックショットごとに判定がずれない）
//   - 空気・地面・滑空・はしご・氷では 1（変えない）。既定の表で速くなる状況はない
//   - フックショットごとの上書きが効く。おかしな値は安全側（負は 0、数でないなら 1）
//   - マグネットの吸引は、媒質の倍率どおりの速さになる（出力の速度に掛けるのではなく、設定値に掛ける）
// 仕様：src/core/physics/motion/medium-speed.ts、note/docs/hold-control/motion-system.md の「媒質ごとの目標の速さ」
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { mediumSpeedScale } from "../../src/core/physics/motion/medium-speed";
import { getMotionSituation } from "../../src/core/physics/motion/resolve";
import type { MotionOutput, MotionSnapshot, TargetRequest } from "../../src/core/physics/motion/types";
import type { PlayerMedium } from "../../src/core/physics/player-physics";
import { MEDIUM_SPEED_SCALE } from "../../src/core/physics/tuning.constants";
import { PLAYER_CHEST_HEIGHT_OFFSET } from "../../src/modules/hookshot/constants";
import { magnetHookshotConfig } from "../../src/modules/hookshot/hooks/magnet/config";
import { contributeMagnetHookshotMotion } from "../../src/modules/hookshot/hooks/magnet/math";
import { MEDIA, len } from "../helpers";

const STATES: [string, PlayerMedium, boolean][] = [
  ...MEDIA.map(([name, m]): [string, PlayerMedium, boolean] => [name, m, false]),
  ...MEDIA.map(([name, m]): [string, PlayerMedium, boolean] => [`${name}+接地`, m, true]),
  ["gliding", { inWater: false, slowFalling: false, gliding: { pitch: 10, yaw: 0 } }, false],
  ["water+gliding", { inWater: true, slowFalling: false, gliding: { pitch: 10, yaw: 0 } }, false],
];

const UNCHANGED = new Set(["air", "ground", "gliding", "ladder", "ice", "blue_ice"]);

describe("mediumSpeedScale：状況ごとの倍率", () => {
  it.each(STATES)("%s", (_name, medium, onGround) => {
    const situation = getMotionSituation(medium, onGround);
    const k = mediumSpeedScale({ medium, onGround });
    if (UNCHANGED.has(situation)) {
      expect(k, `${situation} で速さが変わった（${k}）`).toBe(1);
    } else {
      const table: Partial<Record<string, number>> = MEDIUM_SPEED_SCALE;
      expect(k, `${situation} で既定の表の値になっていない`).toBe(table[situation]);
    }
    expect(k, `${situation}：既定の表で速くなった（${k}）`).toBeLessThanOrEqual(1);
    expect(k, `${situation}：負の倍率（${k}）`).toBeGreaterThanOrEqual(0);
  });

  it("フックショットごとの上書きが、その状況だけに効く", () => {
    const water = { medium: { inWater: true, slowFalling: false }, onGround: false };
    const air = { medium: { inWater: false, slowFalling: false }, onGround: false };
    expect(mediumSpeedScale(water, { water: 0.8 }), "水の上書きが効かない").toBe(0.8);
    expect(mediumSpeedScale(air, { water: 0.8 }), "水の上書きが空気に効いた").toBe(1);
    expect(mediumSpeedScale(air, { air: 0.7 }), "空気の上書きが効かない").toBe(0.7);
    expect(mediumSpeedScale(water, { water: -1 }), "負の倍率が 0 にならない").toBe(0);
    expect(mediumSpeedScale(water, { water: Number.NaN }), "数でない倍率が 1 にならない").toBe(1);
  });
});

/** out.target だけを記録する MotionOutput */
function recordTargets(): { out: MotionOutput; targets: TargetRequest[] } {
  const targets: TargetRequest[] = [];
  const out = new Proxy({} as MotionOutput, {
    get: (_t, key) => (key === "target" ? (r: TargetRequest) => targets.push(r) : () => {}),
  });
  return { out, targets };
}

function magnetAttractSpeed(medium: PlayerMedium, speedTowardAnchor: number): number {
  const position: Vector3 = { x: 0, y: 64, z: 0 };
  // 胸の高さの真横、40 ブロック先（効果は最大、到着の減速はかからない距離）
  const anchor: Vector3 = { x: 40, y: 64 + PLAYER_CHEST_HEIGHT_OFFSET, z: 0 };
  const snap = {
    position,
    velocity: { x: speedTowardAnchor, y: 0, z: 0 },
    predicted: false,
    staleRatio: 0,
    lagLevel: 0,
    medium,
    onGround: false,
    lastImpulse: { x: 0, y: 0, z: 0 },
  } as unknown as MotionSnapshot;
  const { out, targets } = recordTargets();
  contributeMagnetHookshotMotion(snap, out, "attract", anchor, false, 1000, 0, magnetHookshotConfig.physics);
  expect(targets.length, "吸引の目標が出ていない").toBe(1);
  const v = targets[0].approach({} as never);
  // 吸引の終わり（attractHoldTicks が大きい）は重力を全部打ち消すので、目標の速さがそのまま吸い寄せる速さ
  return len(v);
}

describe("マグネットの吸引は、媒質の倍率どおりの速さになる", () => {
  const air: PlayerMedium = { inWater: false, slowFalling: false };
  const { attractMaxSpeed, attractInitialSpeed, attractAccel } = magnetHookshotConfig.physics;

  it.each(MEDIA)("%s：最高速度で吸い寄せているとき", (_name, medium) => {
    const k = mediumSpeedScale({ medium, onGround: false });
    const got = magnetAttractSpeed(medium, attractMaxSpeed * 2);
    expect(Math.abs(got - attractMaxSpeed * k), `最高速度が ${got}（期待 ${attractMaxSpeed * k}）`).toBeLessThan(1e-9);
  });

  it("水中で、最高速度に届く前は、毎 tick の加速も倍率どおり（今の速度を引き継いでも倍率が重ならない）", () => {
    const water: PlayerMedium = { inWater: true, slowFalling: false };
    const k = mediumSpeedScale({ medium: water, onGround: false });
    const v0 = attractInitialSpeed * k;
    const got = magnetAttractSpeed(water, v0);
    expect(Math.abs(got - (v0 + attractAccel * k)), `次の速さが ${got}（期待 ${v0 + attractAccel * k}）`).toBeLessThan(1e-9);
    expect(magnetAttractSpeed(air, attractInitialSpeed), "空気中の加速が変わった").toBeCloseTo(attractInitialSpeed + attractAccel, 9);
  });

  it("初速より速く動いているとき、出力の速度に倍率を掛けた形（今の速度まで縮む）にならない", () => {
    // 倍率が 1 に近い状況で、初速と（倍率を掛けた）最高速度の間の速さから始める
    const [name, medium] = MEDIA.map(([n, m]) => [n, m, mediumSpeedScale({ medium: m, onGround: false })] as const)
      .filter(([, , k]) => k < 1 && attractInitialSpeed < attractMaxSpeed * k - attractAccel)
      .sort((a, b) => b[2] - a[2])[0];
    const k = mediumSpeedScale({ medium, onGround: false });
    const v0 = (attractInitialSpeed + attractMaxSpeed * k - attractAccel) / 2;
    const got = magnetAttractSpeed(medium, v0);
    expect(Math.abs(got - (v0 + attractAccel * k)), `${name}：次の速さが ${got}（期待 ${v0 + attractAccel * k}）`).toBeLessThan(1e-9);
  });
});
