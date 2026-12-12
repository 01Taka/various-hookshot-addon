// 状況（snapshot.situation）で、目標で引っ張るフックショットの速さを変える。
// 守ること：
//   - snapshot.situation は、MotionSystem が抵抗・重力を選ぶのと同じ判定（getMotionSituation）。フックショットごとに判定がずれない
//   - 倍率の決め方は各フックショットの設定（関数）。マグネットの吸引は、その倍率どおりの速さになる
//     （出力の速度に掛けるのではなく、設定値に掛ける。今の速度を引き継ぐので、出力に掛けると倍率どおりにならない）
//   - 設定の関数がおかしな値を返しても、速さは変えない（1）
// 仕様：note/docs/hold-control/motion-system.md の「媒質ごとの目標の速さ」
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { MotionCore } from "../../src/core/physics/motion/core";
import { EngineSimulator } from "../../src/core/physics/motion/engine-simulator";
import { getMotionSituation } from "../../src/core/physics/motion/resolve";
import {
  motionOwner,
  type MotionOutput,
  type MotionSituation,
  type MotionSnapshot,
  type TargetRequest,
} from "../../src/core/physics/motion/types";
import type { PlayerMedium } from "../../src/core/physics/player-physics";
import { PLAYER_CHEST_HEIGHT_OFFSET } from "../../src/modules/hookshot/constants";
import { magnetHookshotConfig } from "../../src/modules/hookshot/hooks/magnet/config";
import { contributeMagnetHookshotMotion, speedScaleFor } from "../../src/modules/hookshot/hooks/magnet/math";
import type { MagnetPhysicsConfig } from "../../src/modules/hookshot/hooks/magnet/type";
import { MEDIA, len } from "../helpers";

const STATES: [string, PlayerMedium, boolean][] = [
  ...MEDIA.map(([name, m]): [string, PlayerMedium, boolean] => [name, m, false]),
  ...MEDIA.map(([name, m]): [string, PlayerMedium, boolean] => [`${name}+接地`, m, true]),
  ["gliding", { inWater: false, slowFalling: false, gliding: { pitch: 10, yaw: 0 } }, false],
  ["water+gliding", { inWater: true, slowFalling: false, gliding: { pitch: 10, yaw: 0 } }, false],
];

describe("snapshot.situation は、抵抗・重力を選ぶのと同じ判定", () => {
  it.each(STATES)("%s", (_name, medium, onGround) => {
    const sim = new EngineSimulator({ position: { x: 0, y: 100, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, medium });
    const core = new MotionCore<null>();
    let seen: MotionSituation | undefined;
    core.register(motionOwner("situation"), {
      order: 0,
      contribute: (_p, s) => {
        seen = s.situation;
      },
    });
    core.beginTick();
    core.tickPlayer("p", null, { ...sim.read(), onGround }, () => medium);
    expect(seen, "snapshot.situation が抵抗・重力の状況と違う").toBe(getMotionSituation(medium, onGround));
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

function magnetAttractSpeed(
  medium: PlayerMedium,
  speedTowardAnchor: number,
  config: MagnetPhysicsConfig = magnetHookshotConfig.physics,
): number {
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
    situation: getMotionSituation(medium, false),
    lastImpulse: { x: 0, y: 0, z: 0 },
  } as MotionSnapshot;
  const { out, targets } = recordTargets();
  contributeMagnetHookshotMotion(snap, out, "attract", anchor, false, 1000, 0, config);
  expect(targets.length, "吸引の目標が出ていない").toBe(1);
  // 吸引の終わり（attractHoldTicks が大きい）は重力を全部打ち消すので、目標の速さがそのまま吸い寄せる速さ
  return len(targets[0].approach({} as never));
}

const scaleOf = (medium: PlayerMedium, config: MagnetPhysicsConfig = magnetHookshotConfig.physics) =>
  speedScaleFor(config, { situation: getMotionSituation(medium, false) });

describe("マグネットの吸引は、設定の倍率どおりの速さになる", () => {
  const { attractMaxSpeed, attractInitialSpeed, attractAccel } = magnetHookshotConfig.physics;

  it("設定の倍率は、どの状況でも 0 以上の有限の値", () => {
    for (const [name, medium, onGround] of STATES) {
      const k = speedScaleFor(magnetHookshotConfig.physics, { situation: getMotionSituation(medium, onGround) });
      expect(Number.isFinite(k) && k >= 0, `${name}：倍率 ${k}`).toBe(true);
    }
  });

  it.each(MEDIA)("%s：最高速度で吸い寄せているとき", (_name, medium) => {
    const k = scaleOf(medium);
    const got = magnetAttractSpeed(medium, attractMaxSpeed * 2);
    expect(Math.abs(got - attractMaxSpeed * k), `最高速度が ${got}（期待 ${attractMaxSpeed * k}）`).toBeLessThan(1e-9);
  });

  it("初速より速く動いているとき、出力の速度に倍率を掛けた形（今の速度まで縮む）にならない", () => {
    // 「空中以外は 0.9」の設定で、初速と（倍率を掛けた）最高速度の間の速さから始める
    const config: MagnetPhysicsConfig = {
      ...magnetHookshotConfig.physics,
      attractSpeedScale: (s) => (s === "air" ? 1 : 0.9),
    };
    const water: PlayerMedium = { inWater: true, slowFalling: false };
    const k = scaleOf(water, config);
    expect(k, "設定の関数が使われていない").toBe(0.9);
    const v0 = (attractInitialSpeed + attractMaxSpeed * k - attractAccel) / 2;
    const got = magnetAttractSpeed(water, v0, config);
    expect(Math.abs(got - (v0 + attractAccel * k)), `次の速さが ${got}（期待 ${v0 + attractAccel * k}）`).toBeLessThan(1e-9);
  });

  it("設定の関数がおかしな値を返したら、速さを変えない", () => {
    const air: PlayerMedium = { inWater: false, slowFalling: false };
    for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      const config: MagnetPhysicsConfig = { ...magnetHookshotConfig.physics, attractSpeedScale: () => bad };
      expect(scaleOf(air, config), `倍率 ${bad} が 1 にならない`).toBe(1);
      expect(magnetAttractSpeed(air, attractMaxSpeed * 2, config), `倍率 ${bad} で最高速度が変わった`).toBeCloseTo(attractMaxSpeed, 9);
    }
  });
});
