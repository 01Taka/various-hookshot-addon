import type { Vector3 } from "@minecraft/server";
import { MOTION_CONSTRAINT_EPS as EPS, GROUND_SLIDE_MIN_HORIZONTAL_SQ } from "../correction.constants";
import { CONSTRAINT_ITERATIONS } from "../tuning.constants";
import type { ConstraintRequest, ConstraintShape, MotionOwner } from "./types";
import { add, dot, length, normalize, reject, scale, sub, ZERO } from "./vec";

/**
 * 移動制限範囲（制約）の計算（純粋関数）。直し方は Baumgarte と同じ考え方：
 * 境界の外向きの法線 n、今の位置での「範囲の外にはみ出た量」C（中なら負）、形の動く速さ u について、
 *   中にいる（C ≤ 0）：v'_n − u_n ≤ −C（次の位置がちょうど境界に止まるまで）
 *   外にいる（C > 0）：v'_n − u_n ≤ −strength·C（はみ出た分を 1 tick に strength の割合で戻す）
 * 直すのは外向きの成分だけ（上限を超えた分 × velocityGain、maxCorrection まで）。
 */

/** 1 本の拘束の行（外向きの法線・はみ出た量・球の半径） */
export interface ConstraintRow {
  normal: Vector3;
  violation: number;
  /** 球の制約の半径（restoreTangent に使う） */
  radius?: number;
  /** 球の制約：接線の速さで次の位置が外へ出る分（円弧のずれ）を見込む。内側の行は +1、外側の行は −1 */
  arc?: { radius: number; sign: 1 | -1 };
}

function sphereRow(center: Vector3, radius: number, position: Vector3, outside: boolean): ConstraintRow | null {
  const offset = sub(position, center);
  const r = length(offset);
  if (r < EPS) return null;
  const n = scale(offset, 1 / r);
  return outside
    ? { normal: scale(n, -1), violation: radius - r, arc: { radius, sign: -1 } }
    : { normal: n, violation: r - radius, radius, arc: { radius, sign: 1 } };
}

/** 形から、今の位置での拘束の行を作る */
export function constraintRows(shape: ConstraintShape, position: Vector3): ConstraintRow[] {
  const rows: (ConstraintRow | null)[] = [];
  switch (shape.kind) {
    case "sphereInside":
      rows.push(sphereRow(shape.center, shape.radius, position, false));
      break;
    case "sphereOutside":
      rows.push(sphereRow(shape.center, shape.radius, position, true));
      break;
    case "sphereSurface":
      rows.push(sphereRow(shape.center, shape.radius, position, false));
      rows.push(sphereRow(shape.center, shape.radius, position, true));
      break;
    case "halfSpace": {
      const n = normalize(shape.normal);
      // 許す側は (p − point)·normal ≥ 0。外向き（はみ出す向き）は −normal
      rows.push({ normal: scale(n, -1), violation: -dot(sub(position, shape.point), n) });
      break;
    }
    case "segment": {
      const ab = sub(shape.b, shape.a);
      const len2 = dot(ab, ab);
      const t = len2 > EPS ? Math.max(0, Math.min(1, dot(sub(position, shape.a), ab) / len2)) : 0;
      const q = add(shape.a, scale(ab, t));
      rows.push(sphereRow(q, shape.radius, position, false));
      break;
    }
    case "box":
      for (const axis of ["x", "y", "z"] as const) {
        const unit = { x: 0, y: 0, z: 0, [axis]: 1 } as Vector3;
        rows.push({ normal: unit, violation: position[axis] - shape.max[axis] });
        rows.push({ normal: scale(unit, -1), violation: shape.min[axis] - position[axis] });
      }
      break;
  }
  return rows.filter((r): r is ConstraintRow => r !== null);
}

/**
 * 外向きの法線 n の向きの速さを amount だけ減らす速度の変化。
 * groundSupport（接地中）で、直すと上へ持ち上げる向き（n.y < 0）なら、地面に沿った水平の向きで同じだけ減らす
 * （地面が支えているので、上へ直すと持ち上がって浮いてしまう。hold-control/log.md の「着地の tick に 43 cm 浮いた」と同じ）。
 */
function correctionDelta(n: Vector3, amount: number, groundSupport: boolean): Vector3 {
  if (groundSupport && n.y < -EPS) {
    const h2 = n.x * n.x + n.z * n.z;
    if (h2 >= GROUND_SLIDE_MIN_HORIZONTAL_SQ) {
      const k = -amount / h2;
      return { x: n.x * k, y: 0, z: n.z * k };
    }
  }
  return scale(n, -amount);
}

export interface ConstraintSolveResult {
  velocity: Vector3;
  /** owner ごとの直した速度（張力）と、forced で上書きされたか */
  results: Map<MotionOwner, { impulse: Vector3; overridden: boolean }>;
}

/**
 * 次の速度の候補 velocity を、制約で直します。
 * incoming：この tick の初めの速度（velocityGain で残す分を決める。省略時は超えた分全体に velocityGain をかける）。
 * forcedBasis：forced の目標が制御している軸（正規直交）。その成分は直さない（直そうとしたら overridden）。
 * groundSupport：接地中（重力が下向き）。上へ持ち上げる直し方を、地面に沿った水平の直し方にする（correctionDelta）。
 *   呼び出し側は、地面が止める下向きの速さを先に 0 にしてから渡す（solver.ts）。
 */
export function applyConstraints(
  velocity: Vector3,
  position: Vector3,
  constraints: { owner: MotionOwner; request: ConstraintRequest }[],
  forcedBasis: Vector3[],
  iterations = CONSTRAINT_ITERATIONS,
  incoming?: Vector3,
  groundSupport = false,
): ConstraintSolveResult {
  const results = new Map<MotionOwner, { impulse: Vector3; overridden: boolean }>();
  for (const c of constraints) {
    if (!results.has(c.owner)) results.set(c.owner, { impulse: { ...ZERO }, overridden: false });
  }
  if (constraints.length === 0) return { velocity, results };

  const prepared = constraints.map((c) => ({
    owner: c.owner,
    request: c.request,
    // effectiveLimit：最初の回に直した後の上限（velocityGain で残した分は、くり返しで消さない）
    rows: constraintRows(c.request.shape, position).map((row) => ({ ...row, effectiveLimit: null as number | null })),
    u: c.request.shape.velocity ?? ZERO,
  }));
  let v = { ...velocity };
  const loops = constraints.length > 1 ? Math.max(1, iterations) : 1;
  for (let it = 0; it < loops; it++) {
    for (const c of prepared) {
      const r = c.request;
      const strength = r.strength ?? 1;
      const gain = r.velocityGain ?? 1;
      const result = results.get(c.owner)!;
      for (const row of c.rows) {
        const n = row.normal;
        const C = row.violation;
        let limit = C <= 0 ? -C : -strength * C;
        if (r.brakeAccel !== undefined && r.brakeAccel > 0 && C < 0) {
          limit = Math.min(limit, Math.sqrt(2 * r.brakeAccel * -C));
        }
        // 円弧のずれ：中心に対する接線の速さ w で 1 tick 進むと、中心からの距離は R から √(R² + w²) へ増える。
        // 次の位置がちょうど半径 R に乗るよう、法線の向きの上限を R − √(R² − w²) だけ動かす（内側は締め、外側は緩める）
        let arcShift = 0;
        if (row.arc) {
          const w = length(reject(sub(v, c.u), [n]));
          const R = row.arc.radius;
          arcShift = row.arc.sign * (R - Math.sqrt(Math.max(0, R * R - w * w)));
          limit -= arcShift;
        }
        const rel = dot(v, n) - dot(c.u, n);
        if (it > 0) {
          // くり返しでは、ほかの制約が崩した分だけを直す
          const excess = rel - (row.effectiveLimit ?? limit);
          if (excess <= EPS) continue;
          let delta = correctionDelta(n, excess, groundSupport);
          if (forcedBasis.length > 0) delta = reject(delta, forcedBasis);
          v = add(v, delta);
          result.impulse = add(result.impulse, delta);
          continue;
        }
        const excess = rel - limit;
        if (excess <= EPS) {
          row.effectiveLimit = limit;
          continue;
        }
        // velocityGain で残すのは、この tick の初めから持っていた外向きの速さ（incoming）の分だけ。
        // 円弧のずれの分は勢いではないので、残さずに全部直す
        const incomingExcess = incoming ? dot(incoming, n) - dot(c.u, n) - (limit + arcShift) : excess - arcShift;
        let correction = excess - (1 - gain) * Math.max(0, Math.min(excess, incomingExcess));
        if (r.maxCorrection !== undefined) correction = Math.min(correction, r.maxCorrection);
        row.effectiveLimit = rel - correction;
        let delta = correctionDelta(n, correction, groundSupport);
        if (forcedBasis.length > 0) {
          const free = reject(delta, forcedBasis);
          if (length(sub(delta, free)) > EPS) result.overridden = true;
          delta = free;
        }
        if (length(delta) <= EPS) continue;
        v = add(v, delta);
        result.impulse = add(result.impulse, delta);
        // 円弧の分を接線の速さに戻す（球の制約だけ）
        const restore = r.restoreTangent ?? 0;
        if (restore > 0 && row.radius !== undefined && row.radius > EPS) {
          const tangent = reject(v, [n]);
          const t = length(tangent);
          if (t > EPS) {
            const arc = Math.min(length(delta), (t * t) / row.radius);
            let back = scale(tangent, (arc * restore) / t);
            if (forcedBasis.length > 0) back = reject(back, forcedBasis);
            v = add(v, back);
            result.impulse = add(result.impulse, back);
          }
        }
      }
    }
  }
  return { velocity: v, results };
}
