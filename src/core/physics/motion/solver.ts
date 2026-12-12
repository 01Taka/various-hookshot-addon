import type { Vector3 } from "@minecraft/server";
import { MOTION_IMPULSE_EPS as IMPULSE_EPS } from "../correction.constants";
import { CONSTRAINT_ITERATIONS, MOTION_MAX_IMPULSE } from "../tuning.constants";
import { predictElytraStep } from "../glide-physics";
import { getPlayerAxisModels, getPlayerEngineModel, type PlayerAxisModels } from "../player-axis-model";
import { applyConstraints } from "./constraints";
import { getMotionSituation, resolveDrag, resolveGravity, resolveGravityDirection } from "./resolve";
import type {
  ApproachContext,
  CollectedRequests,
  MotionSnapshot,
  MotionSolveOptions,
  MotionSolveResult,
  TargetAxes,
} from "./types";
import { add, isFiniteVector, isZero, length, mul, normalize, project, reject, scale, sub, vec, ZERO } from "./vec";

/**
 * 1 tick の解決（純粋関数）。集めた要求と snapshot から、加えるインパルスを求めます。
 *
 *   1. 重力・抗力を解決する（resolve.ts）
 *   2. 次の速度の候補 v' = d⊙v + offset + f⊙Σ加速度 + Σ追加速度（offset は重力の、抗力の後の分。
 *      f は力の効きで、ふつうは d。クモの巣・粉雪ではバニラの倍率。resolve.ts の ResolvedDrag.forceScale）
 *   3. 目標がある軸は、追加の力を除いて計算し直し、目標のコールバックが返す速度で上書きする
 *   4. 移動制限範囲で、外へ出る向きの成分だけを直す（forced の目標の軸は直さない）
 *   5. インパルス = 無重力部分 + 制御部分（player-axis-model.ts。エンジンの実際の物理を逆算）+ 生のインパルス
 *
 * 損失の補正（空中の縦の holdGravityBias −0.0032）は、前の tick に縦のインパルスを加えていたときだけ入れる
 * （続けて加えたときだけ約 0.003 失われる）。重力・抗力がバニラで、追加の力・目標・制約が何も変えなければ、
 * 介入なし（インパルス 0）。生のインパルス（addImpulseRaw）だけのときは、それをそのまま加える（損失の補正も足さない。
 * 移す前の直接の applyImpulse と同じにするため）。
 * 次の速度（nextVelocity）には、生のインパルスの分（効き × インパルス）も入れる（古い読み取りの予測に使う）。
 */


/** 制御する軸を、正規直交な軸の組にする */
export function targetBasis(axes: TargetAxes): Vector3[] {
  if (typeof axes === "object") {
    const d = normalize(axes.dir);
    return length(d) > 0 ? [d] : [];
  }
  const basis: Vector3[] = [];
  if (axes.includes("x")) basis.push(vec(1, 0, 0));
  if (axes.includes("y")) basis.push(vec(0, 1, 0));
  if (axes.includes("z")) basis.push(vec(0, 0, 1));
  return basis;
}

function sum(values: { value: Vector3 }[]): Vector3 {
  let r = { ...ZERO };
  for (const v of values) r = add(r, v.value);
  return r;
}

/** 接地中に効かせない要求（whenOnGround: "skip"）を除く */
export function filterOnGround(requests: CollectedRequests, onGround: boolean): CollectedRequests {
  if (!onGround) return requests;
  const keep = <T extends { whenOnGround?: string }>(list: T[]) => list.filter((r) => r.whenOnGround !== "skip");
  return {
    gravityDirections: keep(requests.gravityDirections),
    gravity: keep(requests.gravity),
    drag: keep(requests.drag),
    velocity: keep(requests.velocity),
    acceleration: keep(requests.acceleration),
    raw: keep(requests.raw),
    targets: requests.targets.filter((t) => t.request.whenOnGround !== "skip"),
    constraints: requests.constraints.filter((c) => c.request.whenOnGround !== "skip"),
  };
}

/** 効く目標を 1 つ選ぶ（forced が優先、同じなら後から来たもの） */
export function chooseTarget(targets: CollectedRequests["targets"]): CollectedRequests["targets"][number] | null {
  let chosen: CollectedRequests["targets"][number] | null = null;
  for (const t of targets) {
    if (!chosen) {
      chosen = t;
      continue;
    }
    const tf = t.request.forced ? 1 : 0;
    const cf = chosen.request.forced ? 1 : 0;
    if (tf > cf || (tf === cf && t.order >= chosen.order)) chosen = t;
  }
  return chosen;
}

/**
 * 前の tick にも同じ軸へ加えていたときのずれ（axis.consecutiveLoss）を、先に打ち消したインパルスを返します。
 * - opposePrevious：前の tick の向きに逆らって失われるので、前の向きに amount / 効き を足す（空中・はしごの縦）
 * - weaken：今の向きに amount を足す（空中の水平）
 * - strengthen：今の向きから amount を引く（大きさは 0 を越えない。水中）
 */
export function compensateConsecutiveLoss(
  impulse: Vector3,
  lastImpulse: Vector3,
  models: PlayerAxisModels,
): Vector3 {
  const out = { ...impulse };
  for (const a of ["x", "y", "z"] as const) {
    const loss = models[a].consecutiveLoss;
    if (!loss) continue;
    if (Math.abs(lastImpulse[a]) <= IMPULSE_EPS || Math.abs(out[a]) <= IMPULSE_EPS) continue;
    switch (loss.kind) {
      case "opposePrevious":
        out[a] += (Math.sign(lastImpulse[a]) * loss.amount) / models[a].efficiency;
        break;
      case "weaken":
        out[a] += Math.sign(out[a]) * loss.amount;
        break;
      case "strengthen":
        out[a] = Math.sign(out[a]) * Math.max(0, Math.abs(out[a]) - loss.amount);
        break;
    }
  }
  return out;
}

export function solveMotion(
  snapshot: MotionSnapshot,
  allRequests: CollectedRequests,
  options: MotionSolveOptions = {},
): MotionSolveResult {
  const requests = filterOnGround(allRequests, snapshot.onGround);
  const { medium, onGround, velocity, position } = snapshot;
  const situation = getMotionSituation(medium, onGround);
  // エンジンの物理：バニラの重力・抗力は補正なし、インパルスへの逆算は前の tick に縦に加えたときだけ補正あり
  const axisModels = getPlayerAxisModels(medium, velocity.y, onGround, { holdGravityBias: 0 });
  const engine = getPlayerEngineModel(medium, velocity.y, onGround, { holdGravityBias: 0 });

  const gravityDir = resolveGravityDirection(requests.gravityDirections);
  const drag = resolveDrag(requests.drag, situation, medium, onGround, velocity.y, gravityDir.dir);
  const gravity = resolveGravity(requests.gravity, situation, medium, onGround, velocity.y, drag.drag, gravityDir.dir);

  const dragVanilla = drag.vanilla.x && drag.vanilla.y && drag.vanilla.z;
  const vanillaPhysics = gravity.vanilla && dragVanilla && gravityDir.vanilla;
  const useGlideAerodynamics =
    situation === "gliding" &&
    medium.gliding !== undefined &&
    gravityDir.vanilla &&
    drag.gliding === "apply" &&
    gravity.gliding === "apply";
  const base = vanillaPhysics
    ? engine.freeStep(velocity)
    : useGlideAerodynamics
      ? predictElytraStep(velocity, medium.gliding!.pitch, medium.gliding!.yaw, {
          dragX: drag.drag.x,
          dragY: drag.drag.y,
          dragZ: drag.drag.z,
          gravity: gravity.elytraGravity,
          levitationLevel: gravity.elytraLevitation,
        })
      : add(mul(drag.drag, velocity), gravity.offset);
  // 加速度は forceScale で効かせる（ふつうは抗力と同じ。クモの巣・粉雪では抗力 0 でもバニラの倍率で効く）
  const additions = add(mul(drag.forceScale, sum(requests.acceleration)), sum(requests.velocity));
  const raw = sum(requests.raw);

  // 目標
  let target = chooseTarget(requests.targets);
  let basis = target ? targetBasis(target.request.axes) : [];
  let next = add(base, additions);
  let targetFailed = false;
  if (target && basis.length > 0) {
    const free = add(base, reject(additions, basis));
    const ctx: ApproachContext = {
      position,
      velocity,
      free,
      gravity: gravity.gravity,
      drag: drag.drag,
      medium,
      onGround,
      ticks: target.ticks,
      state: target.state,
    };
    let desired: Vector3 | null = null;
    try {
      desired = target.request.approach(ctx);
    } catch {
      desired = null;
    }
    if (desired && isFiniteVector(desired)) {
      next = add(reject(free, basis), project(desired, basis));
    } else {
      // 失敗したら目標なしとして続ける
      targetFailed = true;
      target = null;
      basis = [];
    }
  } else {
    target = null;
    basis = [];
  }
  const rawApplied = basis.length > 0 ? reject(raw, basis) : raw;

  // 移動制限範囲
  const forcedBasis = target?.request.forced ? basis : [];
  // 接地中（重力が下向き）：下向きの速さは地面が止めるので、制約では外へ出る分に数えない。数えると、上のアンカーから
  // 張ったワイヤーで立っているだけで、重力の分を打ち消す上向きのインパルスが出て浮いてしまう（地面が止める分は
  // もともと動かないので、打ち消した分だけ持ち上がる）。直した分（差）だけを元の候補に足す
  const groundSupport = onGround && gravityDir.vanilla && requests.constraints.length > 0;
  const floorClamp = (v: Vector3): Vector3 => (groundSupport && v.y < 0 ? { ...v, y: 0 } : v);
  const constraintInput = floorClamp(next);
  const constrained = applyConstraints(
    constraintInput,
    position,
    requests.constraints,
    forcedBasis,
    options.constraintIterations ?? CONSTRAINT_ITERATIONS,
    floorClamp(velocity),
    groundSupport,
  );
  next = groundSupport ? add(next, sub(constrained.velocity, constraintInput)) : constrained.velocity;
  let constraintChanged = false;
  for (const r of constrained.results.values()) {
    if (!isZero(r.impulse, IMPULSE_EPS)) constraintChanged = true;
  }

  const controlled =
    !vanillaPhysics || target !== null || !isZero(additions, IMPULSE_EPS) || constraintChanged;
  const hasRaw = !isZero(rawApplied, IMPULSE_EPS);
  const intervened = controlled || hasRaw;

  const controlledImpulse = controlled ? engine.impulseFor(velocity, next) : { ...ZERO };
  let impulse = { ...ZERO };
  let clamped = false;
  if (intervened) {
    // 生のインパルスだけの tick は、それをそのまま加える（損失の補正・まだ効いていない分も見ない。移す前の直接の applyImpulse と同じ）
    impulse = add(controlledImpulse, rawApplied);
    // 続けて加えたときのずれを打ち消す。どの媒質でどれだけずれるかは getPlayerStep（player-physics.ts）にだけ書いてあり、
    // ここは軸のモデルが持つ consecutiveLoss を見るだけ（媒質の条件をここに書かない。教訓 2-6）
    if (controlled) impulse = compensateConsecutiveLoss(impulse, snapshot.lastImpulse, axisModels);
    // まだ効いていないインパルスは、この tick のインパルスとまとめて効くので引く（"skip" の見方の古い読み取り）
    if (controlled && snapshot.pendingImpulse) impulse = sub(impulse, snapshot.pendingImpulse);
    if (!isFiniteVector(impulse)) {
      impulse = { ...ZERO };
      clamped = true;
    } else {
      const max = options.maxImpulse ?? MOTION_MAX_IMPULSE;
      const l = length(impulse);
      if (l > max) {
        impulse = scale(impulse, max / l);
        clamped = true;
      }
    }
  }

  // 生のインパルスの分も、次の速度に入れる（エンジンの効き）
  // 接地中の制約は下向きの分を残したまま解いた（地面が止める）ので、予測でも地面で止めた速度にする
  const nextVelocity = hasRaw ? engine.predict(velocity, add(controlledImpulse, rawApplied)) : floorClamp(next);

  return {
    impulse,
    intervened,
    nextVelocity,
    gravity: gravity.gravity,
    drag: drag.drag,
    gravityOwner: gravity.owner,
    dragOwners: drag.owners,
    targetOwner: target ? target.owner : null,
    targetFailed,
    constraintResults: constrained.results,
    clamped,
  };
}
