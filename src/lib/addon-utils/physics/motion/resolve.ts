import type { Vector3 } from "@minecraft/server";
import { DRAG_ALONG_AXIS_MIN_COMPONENT as ALONG } from "../correction.constants";
import type { PlayerAxisModels } from "../player-axis-model";
import type { PlayerMedium } from "../player-physics";
import type {
  AxisDrag,
  CollectedRequests,
  DragSpec,
  GravitySpec,
  MotionOwner,
  MotionPriority,
  MotionSituation,
  SimpleGravitySpec,
} from "./types";
import { mul, vec } from "./vec";

/**
 * 重力・抗力の解決（純粋関数）。
 * - 段階は ambient < active。高いほうの段階の要求だけが効く。
 * - 抗力：同じ段階なら、世界の軸ごとに抵抗が少ないほう（d が大きいほう）。
 * - 重力：同じ段階なら、一番新しく出し始めたもの（since が大きい）。同じなら後から来たもの（order が大きい）。
 * - バニラの重力・抗力は、エンジンの物理（補正なしのモデル）から求める。
 */

const PRIORITY_RANK: Record<MotionPriority, number> = { ambient: 0, active: 1 };

/** その tick のシチュエーション（優先の高い順に判定する） */
export function getMotionSituation(medium: PlayerMedium, onGround: boolean): MotionSituation {
  if (medium.surrounding === "cobweb") return "cobweb";
  if (medium.surrounding === "powder_snow") return "powder_snow";
  if (medium.surrounding === "lava") return "lava";
  if (medium.inWater) return "water";
  if ((medium.levitation ?? 0) > 0) return "levitation";
  if (medium.surrounding === "ladder") return "ladder";
  if (onGround && medium.floor === "ice") return "ice";
  if (onGround && medium.floor === "blue_ice") return "blue_ice";
  if (onGround) return "ground";
  if (medium.slowFalling) return "slow_falling";
  return "air";
}

/** 世界の軸ごとの抗力に直す */
export function axisDragToVector(drag: AxisDrag): Vector3 {
  if ("along" in drag) {
    const a = drag.axis;
    return {
      x: Math.abs(a.x) > ALONG ? drag.along : drag.across,
      y: Math.abs(a.y) > ALONG ? drag.along : drag.across,
      z: Math.abs(a.z) > ALONG ? drag.along : drag.across,
    };
  }
  if ("xz" in drag) return vec(drag.xz, drag.y, drag.xz);
  return vec(drag.x, drag.y, drag.z);
}

function engineDrag(engine: PlayerAxisModels): Vector3 {
  return vec(engine.x.drag, engine.y.drag, engine.z.drag);
}

/** 抗力の指定を、その tick のシチュエーションで世界の軸ごとの値にする（バニラは null） */
function dragSpecValue(spec: DragSpec, situation: MotionSituation): Vector3 | null {
  if (spec.kind === "vanilla") return null;
  if (spec.kind === "constant") return axisDragToVector(spec.drag);
  const value = spec.drag[situation] ?? spec.fallback ?? "vanilla";
  return value === "vanilla" ? null : axisDragToVector(value);
}

export interface ResolvedDrag {
  drag: Vector3;
  /** 軸ごとに、バニラのままか */
  vanilla: { x: boolean; y: boolean; z: boolean };
  owners: { x: MotionOwner | null; y: MotionOwner | null; z: MotionOwner | null };
}

/**
 * 抗力を解決します。engine はエンジンの物理（バニラの抗力に使う）。
 */
export function resolveDrag(
  requests: CollectedRequests["drag"],
  situation: MotionSituation,
  engine: PlayerAxisModels,
): ResolvedDrag {
  const vanillaDrag = engineDrag(engine);
  if (requests.length === 0) {
    return {
      drag: vanillaDrag,
      vanilla: { x: true, y: true, z: true },
      owners: { x: null, y: null, z: null },
    };
  }
  const top = Math.max(...requests.map((r) => PRIORITY_RANK[r.priority]));
  const result: ResolvedDrag = {
    drag: { x: -Infinity, y: -Infinity, z: -Infinity },
    vanilla: { x: false, y: false, z: false },
    owners: { x: null, y: null, z: null },
  };
  for (const r of requests) {
    if (PRIORITY_RANK[r.priority] !== top) continue;
    const value = dragSpecValue(r.spec, situation);
    for (const axis of ["x", "y", "z"] as const) {
      const d = value ? value[axis] : vanillaDrag[axis];
      // 抵抗が少ないほう（d が大きいほう）。同じなら後から来たもの
      if (d >= result.drag[axis]) {
        result.drag[axis] = d;
        result.vanilla[axis] = value === null;
        result.owners[axis] = r.owner;
      }
    }
  }
  return result;
}

export interface ResolvedGravity {
  /** 1 tick の加速度（ctx.gravity に渡す） */
  gravity: Vector3;
  /** 抗力の後の 1 tick の速度の変化（v' = d·v + offset の offset） */
  offset: Vector3;
  /** バニラのままか（バニラの重力・抗力のままなら、介入なしにできる） */
  vanilla: boolean;
  owner: MotionOwner | null;
}

/**
 * バニラの重力の、1 tick の加速度と、抗力 d のときの offset を返します。
 * 速度が 0 に戻る状態（クモの巣など、エンジンの drag 0）は加速度に分けられないので、offset をそのまま使う。
 */
function vanillaGravity(engine: PlayerAxisModels, drag: Vector3, factor: number): { gravity: Vector3; offset: Vector3 } {
  const e = engine.y;
  if (e.drag === 0) {
    return { gravity: vec(0, e.offset * factor, 0), offset: vec(0, e.offset * factor, 0) };
  }
  const g = (e.offset / e.drag) * factor;
  return { gravity: vec(0, g, 0), offset: vec(0, drag.y * g, 0) };
}

function simpleGravity(
  spec: SimpleGravitySpec,
  engine: PlayerAxisModels,
  drag: Vector3,
): { gravity: Vector3; offset: Vector3; vanilla: boolean } {
  switch (spec.kind) {
    case "vanilla":
      return { ...vanillaGravity(engine, drag, 1), vanilla: true };
    case "scale":
      return { ...vanillaGravity(engine, drag, spec.factor), vanilla: false };
    case "none":
      return { gravity: vec(0, 0, 0), offset: vec(0, 0, 0), vanilla: false };
    case "y": {
      const g = vec(0, spec.value, 0);
      return { gravity: g, offset: mul(drag, g), vanilla: false };
    }
    case "vector":
      return { gravity: { ...spec.value }, offset: mul(drag, spec.value), vanilla: false };
  }
}

/**
 * 重力を解決します（抗力を先に解決してから呼ぶ）。
 * engine はエンジンの物理（補正なし。バニラの重力に使う）、drag は解決した抗力。
 */
export function resolveGravity(
  requests: CollectedRequests["gravity"],
  situation: MotionSituation,
  engine: PlayerAxisModels,
  drag: Vector3,
): ResolvedGravity {
  let chosen: CollectedRequests["gravity"][number] | null = null;
  if (requests.length > 0) {
    const top = Math.max(...requests.map((r) => PRIORITY_RANK[r.priority]));
    for (const r of requests) {
      if (PRIORITY_RANK[r.priority] !== top) continue;
      if (!chosen || r.since > chosen.since || (r.since === chosen.since && r.order >= chosen.order)) chosen = r;
    }
  }
  let spec: GravitySpec = chosen ? chosen.spec : { kind: "vanilla" };
  if (spec.kind === "situational") spec = spec.gravity[situation] ?? spec.fallback ?? { kind: "vanilla" };
  const g = simpleGravity(spec, engine, drag);
  return { gravity: g.gravity, offset: g.offset, vanilla: g.vanilla, owner: chosen ? chosen.owner : null };
}
