import type { Vector3 } from "@minecraft/server";
import { JAVA_ELYTRA_PARAMS, predictElytraStep } from "../../core/physics/glide-physics";
import { buildSuspectMask, GlideSample, isValidGlideState } from "./elytra-analysis";

/**
 * 浮遊（levitation）・低速落下（slow_falling）を含むエリトラ滑空の候補モデル群と自動評価ロジック。
 *
 * 実測サンプル列に対し、どの計算順序・条件分岐のモデルが最も残差（maxErr / rmsErr）を
 * 小さくできるかをランキングし、次の動的検証ステージの分岐判定に用います。
 */

export interface EffectSampleRun {
  label: string;
  levitationLevel: number;
  slowFalling: boolean;
  samples: GlideSample[];
}

export interface EffectModelCandidate {
  id: string;
  description: string;
  predict: (v: Vector3, pitchDeg: number, yawDeg: number, levLevel: number, slow: boolean) => Vector3;
}

export interface EffectModelScore {
  id: string;
  description: string;
  count: number;
  stalePairs: number;
  rmsErr: number;
  maxErr: number;
  within001: number;
  meanErrY: number;
}

function stepCustom(
  v: Vector3,
  pitchDeg: number,
  yawDeg: number,
  options: {
    gravityForVy?: (vy: number) => number;
    preGravityLevLevel?: number;
    withGravityLevLevel?: number;
    afterGravityLevLevel?: number;
    postClimbLevLevel?: number;
    postDragLevLevel?: number;
  },
): Vector3 {
  const p = JAVA_ELYTRA_PARAMS;
  const pitchRad = (pitchDeg * Math.PI) / 180;
  const yawRad = (yawDeg * Math.PI) / 180;

  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  const cosP2 = cosP * cosP;
  const hx = -Math.sin(yawRad);
  const hz = Math.cos(yawRad);
  const vh = Math.hypot(v.x, v.z);

  let vx = v.x;
  let vy = v.y;
  let vz = v.z;

  if (options.preGravityLevLevel && options.preGravityLevLevel > 0) {
    vy += (0.05 * options.preGravityLevLevel - vy) * 0.2;
  }

  const g = options.gravityForVy ? options.gravityForVy(vy) : p.gravity;
  vy += g * (-1 + p.liftGravityFactor * cosP2);

  if (options.withGravityLevLevel && options.withGravityLevLevel > 0) {
    vy += (0.05 * options.withGravityLevLevel - v.y) * 0.2;
  }

  if (options.afterGravityLevLevel && options.afterGravityLevLevel > 0) {
    vy += (0.05 * options.afterGravityLevLevel - vy) * 0.2;
  }

  if (vy < 0 && cosP > 0) {
    const d = vy * -p.diveTransfer * cosP2;
    vy += d;
    vx += hx * d;
    vz += hz * d;
  }

  if (pitchRad < 0) {
    const d = vh * -sinP * p.climbTransfer;
    vy += d * p.climbVerticalGain;
    vx -= hx * d;
    vz -= hz * d;
  }

  if (options.postClimbLevLevel && options.postClimbLevLevel > 0) {
    vy += (0.05 * options.postClimbLevLevel - vy) * 0.2;
  }

  if (cosP > 0) {
    vx += (hx * vh - vx) * p.alignFactor;
    vz += (hz * vh - vz) * p.alignFactor;
  }

  let outX = vx * p.dragXZ;
  let outY = vy * p.dragY;
  let outZ = vz * p.dragXZ;

  if (options.postDragLevLevel && options.postDragLevLevel > 0) {
    outY += (0.05 * options.postDragLevLevel - outY) * 0.2;
  }

  return { x: outX, y: outY, z: outZ };
}

/** 低速落下（slow_falling）の候補モデル群 */
export const SLOW_MODEL_CANDIDATES: EffectModelCandidate[] = [
  {
    id: "slow_desc_only",
    description: "vy<=0 のみ重力 0.01（vy>0 は 0.08）",
    predict: (v, pitch, yaw) =>
      stepCustom(v, pitch, yaw, {
        gravityForVy: (vy) => (vy <= 0 ? 0.01 : JAVA_ELYTRA_PARAMS.gravity),
      }),
  },
  {
    id: "slow_always_001",
    description: "上昇・下降問わず常に重力 0.01",
    predict: (v, pitch, yaw) =>
      stepCustom(v, pitch, yaw, {
        gravityForVy: () => 0.01,
      }),
  },
  {
    id: "slow_none",
    description: "通常重力 0.08 のまま（対照）",
    predict: (v, pitch, yaw) => predictElytraStep(v, pitch, yaw),
  },
];

/** 浮遊（levitation）の演算順序候補モデル群 */
export const LEV_MODEL_CANDIDATES: EffectModelCandidate[] = [
  {
    id: "lev_pre_gravity",
    description: "最初に浮遊緩和(0.8vy+0.01L)→通常エリトラ",
    predict: (v, pitch, yaw, lev) =>
      stepCustom(v, pitch, yaw, { preGravityLevLevel: lev }),
  },
  {
    id: "lev_with_gravity",
    description: "重力と同時に初期vy基準で浮遊緩和→降下変換→0.98",
    predict: (v, pitch, yaw, lev) =>
      stepCustom(v, pitch, yaw, { withGravityLevLevel: lev }),
  },
  {
    id: "lev_after_gravity",
    description: "重力後に浮遊緩和→降下・上昇変換→0.98",
    predict: (v, pitch, yaw, lev) =>
      stepCustom(v, pitch, yaw, { afterGravityLevLevel: lev }),
  },
  {
    id: "lev_post_climb",
    description: "重力・降下・上昇変換の後に浮遊緩和→0.98",
    predict: (v, pitch, yaw, lev) =>
      stepCustom(v, pitch, yaw, { postClimbLevLevel: lev }),
  },
  {
    id: "lev_post_drag",
    description: "通常エリトラ(0.98含む)の最後に浮遊緩和",
    predict: (v, pitch, yaw, lev) =>
      stepCustom(v, pitch, yaw, { postDragLevLevel: lev }),
  },
  {
    id: "lev_replace_gravity",
    description: "重力項を除去して浮遊緩和のみ→降下変換→0.98",
    predict: (v, pitch, yaw, lev) =>
      stepCustom(v, pitch, yaw, { gravityForVy: () => 0, preGravityLevLevel: lev }),
  },
];

/**
 * 指定したベストな浮遊モデル（post_climb 等）と低速落下の組み合わせ優先順位を検証する候補群を生成します。
 */
export function buildCombinedCandidates(
  bestLevId: string,
  bestSlowId: string,
): EffectModelCandidate[] {
  const levCandidate =
    LEV_MODEL_CANDIDATES.find((c) => c.id === bestLevId) ?? LEV_MODEL_CANDIDATES[1];
  const slowIsAlways = bestSlowId === "slow_always_001";

  return [
    {
      id: "both_lev_wins",
      description: `浮遊が低速落下に優先 (${levCandidate.id}, g=0.08)`,
      predict: (v, pitch, yaw, lev) => levCandidate.predict(v, pitch, yaw, lev, false),
    },
    {
      id: "both_combine",
      description: `両方同時適用 (${levCandidate.id} + g=0.01)`,
      predict: (v, pitch, yaw, lev) => {
        const gFn = (vy: number) =>
          slowIsAlways || vy <= 0 ? 0.01 : JAVA_ELYTRA_PARAMS.gravity;
        if (levCandidate.id === "lev_pre_gravity") {
          return stepCustom(v, pitch, yaw, { gravityForVy: gFn, preGravityLevLevel: lev });
        }
        if (levCandidate.id === "lev_after_gravity") {
          return stepCustom(v, pitch, yaw, { gravityForVy: gFn, afterGravityLevLevel: lev });
        }
        if (levCandidate.id === "lev_post_climb") {
          return stepCustom(v, pitch, yaw, { gravityForVy: gFn, postClimbLevLevel: lev });
        }
        if (levCandidate.id === "lev_post_drag") {
          return stepCustom(v, pitch, yaw, { gravityForVy: gFn, postDragLevLevel: lev });
        }
        return stepCustom(v, pitch, yaw, { gravityForVy: gFn, withGravityLevLevel: lev });
      },
    },
    {
      id: "both_slow_wins",
      description: `低速落下が浮遊に優先 (${bestSlowId} のみ)`,
      predict: (v, pitch, yaw, _lev, slow) => {
        const sc = SLOW_MODEL_CANDIDATES.find((c) => c.id === bestSlowId) ?? SLOW_MODEL_CANDIDATES[0];
        return sc.predict(v, pitch, yaw, 0, slow);
      },
    },
  ];
}

/**
 * 複数の計測ランに対して各候補モデルの予測残差を集計し、RMS 誤差が小さい順に返します。
 */
export function rankEffectModels(
  runs: EffectSampleRun[],
  candidates: EffectModelCandidate[],
): EffectModelScore[] {
  const scores: EffectModelScore[] = [];

  for (const cand of candidates) {
    let count = 0;
    let stalePairs = 0;
    let sqSum = 0;
    let maxErr = 0;
    let within001 = 0;
    let sumY = 0;

    for (const run of runs) {
      const suspect = buildSuspectMask(run.samples);
      for (let i = 0; i + 1 < run.samples.length; i++) {
        const s0 = run.samples[i];
        const s1 = run.samples[i + 1];
        if (!isValidGlideState(s0) || !isValidGlideState(s1)) continue;
        if (s1.tick !== s0.tick + 1) continue;
        if (suspect[i] || suspect[i + 1]) {
          stalePairs++;
          continue;
        }

        const pred = cand.predict(
          s0.velocity,
          s0.pitch,
          s0.yaw,
          run.levitationLevel,
          run.slowFalling,
        );
        const ex = s1.velocity.x - pred.x;
        const ey = s1.velocity.y - pred.y;
        const ez = s1.velocity.z - pred.z;
        const eNorm = Math.hypot(ex, ey, ez);

        count++;
        sqSum += eNorm * eNorm;
        if (eNorm > maxErr) maxErr = eNorm;
        if (eNorm <= 0.001) within001++;
        sumY += ey;
      }
    }

    scores.push({
      id: cand.id,
      description: cand.description,
      count,
      stalePairs,
      rmsErr: count > 0 ? Math.sqrt(sqSum / count) : Infinity,
      maxErr,
      within001,
      meanErrY: count > 0 ? sumY / count : 0,
    });
  }

  return scores.sort((a, b) => a.rmsErr - b.rmsErr || a.maxErr - b.maxErr);
}
