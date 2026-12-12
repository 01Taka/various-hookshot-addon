import type { Vector3 } from "@minecraft/server";
import { DRAG_ALONG_AXIS_MIN_COMPONENT as ALONG, VECTOR_NORMALIZE_EPS } from "../correction.constants";
import { GLIDE_SLOW_FALLING_GRAVITY, JAVA_ELYTRA_PARAMS } from "../glide-physics";
import { getPlayerAxisModels, type PlayerAxisModels } from "../player-axis-model";
import { getPlayerStep, getStuckMultiplier, type PlayerMedium } from "../player-physics";
import type {
  AxisDrag,
  CollectedRequests,
  DragRule,
  DragValue,
  EffectBehavior,
  EffectSettings,
  GlidingBehavior,
  GravitySpec,
  MotionOwner,
  MotionPriority,
  MotionSituation,
} from "./types";
import { mul, scale, vec } from "./vec";

/**
 * 重力方向・重力・抗力の解決（純粋関数）。
 * - 段階は ambient < active。高いほうの段階の要求だけが効く。
 * - 重力方向・重力：同じ段階なら、一番新しく出し始めたもの（since が大きい）。同じなら後から来たもの（order が大きい）。
 * - 抗力：同じ段階なら、世界の軸ごとに抵抗が少ないほう（d が大きいほう）。
 * - バニラの重力・抗力は、エフェクト解決後の PlayerMedium から求めたモデルを基準にする。
 */

const PRIORITY_RANK: Record<MotionPriority, number> = { ambient: 0, active: 1 };
const VANILLA_GRAVITY_DIR: Vector3 = { x: 0, y: -1, z: 0 };

/** その tick の物質によるシチュエーション（優先の高い順に判定する。エフェクトは含めない） */
export function getMotionSituation(medium: PlayerMedium, onGround: boolean): MotionSituation {
  if (medium.surrounding === "cobweb") return "cobweb";
  if (medium.surrounding === "powder_snow") return "powder_snow";
  if (medium.surrounding === "lava") return "lava";
  if (medium.inWater) return "water";
  if (medium.surrounding === "ladder") return "ladder";
  if (medium.gliding) return "gliding";
  if (onGround && medium.floor === "ice") return "ice";
  if (onGround && medium.floor === "blue_ice") return "blue_ice";
  if (onGround) return "ground";
  return "air";
}

export interface ResolvedGravityDirection {
  dir: Vector3;
  vanilla: boolean;
  owner: MotionOwner | null;
}

/** 重力方向を解決する（未指定時は { x: 0, y: -1, z: 0 }） */
export function resolveGravityDirection(
  requests: CollectedRequests["gravityDirections"],
): ResolvedGravityDirection {
  if (requests.length === 0) {
    return { dir: { ...VANILLA_GRAVITY_DIR }, vanilla: true, owner: null };
  }
  const top = Math.max(...requests.map((r) => PRIORITY_RANK[r.priority]));
  let chosen: CollectedRequests["gravityDirections"][number] | null = null;
  for (const r of requests) {
    if (PRIORITY_RANK[r.priority] !== top) continue;
    if (!chosen || r.since > chosen.since || (r.since === chosen.since && r.order >= chosen.order)) {
      chosen = r;
    }
  }
  if (!chosen) return { dir: { ...VANILLA_GRAVITY_DIR }, vanilla: true, owner: null };
  const len = Math.hypot(chosen.dir.x, chosen.dir.y, chosen.dir.z);
  if (len <= VECTOR_NORMALIZE_EPS) {
    return { dir: { ...VANILLA_GRAVITY_DIR }, vanilla: true, owner: chosen.owner };
  }
  const dir = scale(chosen.dir, 1 / len);
  const isVanilla =
    Math.abs(dir.x - VANILLA_GRAVITY_DIR.x) <= VECTOR_NORMALIZE_EPS &&
    Math.abs(dir.y - VANILLA_GRAVITY_DIR.y) <= VECTOR_NORMALIZE_EPS &&
    Math.abs(dir.z - VANILLA_GRAVITY_DIR.z) <= VECTOR_NORMALIZE_EPS;
  return { dir, vanilla: isVanilla, owner: chosen.owner };
}

interface EffectResolution<Rule> {
  effectiveMedium: PlayerMedium;
  effectsIgnored: boolean;
  overrideRule: Rule | null;
}

function isRuleObject<Rule>(b: EffectBehavior<Rule>): b is Rule {
  return typeof b === "object" && b !== null;
}

/**
 * 外部エフェクト（既定 "apply"）とシステム付与エフェクト（既定 "ignore"）の指定を解決し、
 * 目標計算用の PlayerMedium と、エフェクト上書きルールを返します。
 */
function resolveEffectsForSpec<Rule>(
  medium: PlayerMedium,
  effects?: EffectSettings<Rule>,
  systemEffects?: EffectSettings<Rule>,
): EffectResolution<Rule> {
  const effectiveMedium: PlayerMedium = { ...medium };
  let effectsIgnored = false;
  let overrideRule: Rule | null = null;

  // 誰が付けたか（effectSource）を読むのはここだけ。外部の効果は既定 "apply"、システムが付けた効果は既定 "ignore"
  const source = medium.effectSource ?? {};
  const behaviorFor = (key: "levitation" | "slowFalling"): EffectBehavior<Rule> =>
    source[key] === "system" ? (systemEffects?.[key] ?? "ignore") : (effects?.[key] ?? "apply");

  // 浮遊
  if ((medium.levitation ?? 0) > 0) {
    const b = behaviorFor("levitation");
    if (b === "ignore") {
      delete effectiveMedium.levitation;
      effectsIgnored = true;
    } else if (isRuleObject(b)) {
      overrideRule = b;
    }
  }

  // 低速落下
  if (medium.slowFalling) {
    const b = behaviorFor("slowFalling");
    if (b === "ignore") {
      effectiveMedium.slowFalling = false;
      effectsIgnored = true;
    } else if (isRuleObject(b) && !overrideRule) {
      overrideRule = b;
    }
  }

  return { effectiveMedium, effectsIgnored, overrideRule };
}

/** 世界の軸ごとの抗力に直す */
export function axisDragToVector(
  drag: AxisDrag,
  gravityDir: Vector3 = VANILLA_GRAVITY_DIR,
  worldAxis = false,
): Vector3 {
  if ("along" in drag) {
    const a = drag.axis;
    return {
      x: Math.abs(a.x) > ALONG ? drag.along : drag.across,
      y: Math.abs(a.y) > ALONG ? drag.along : drag.across,
      z: Math.abs(a.z) > ALONG ? drag.along : drag.across,
    };
  }
  if ("xz" in drag) {
    if (worldAxis) return vec(drag.xz, drag.y, drag.xz);
    return vec(
      drag.xz + (drag.y - drag.xz) * (gravityDir.x * gravityDir.x),
      drag.xz + (drag.y - drag.xz) * (gravityDir.y * gravityDir.y),
      drag.xz + (drag.y - drag.xz) * (gravityDir.z * gravityDir.z),
    );
  }
  return vec(drag.x, drag.y, drag.z);
}

// ---- 空気を基準にした換算（method "relative"） ----

/** 媒質ごとの、重力に沿った抗力・横の抗力・重力の大きさ */
interface MediumFrame {
  along: number;
  across: number;
  gravity: number;
}

/** 換算に使う媒質だけを残す（エフェクト・滑空・足元は外す。それらは換算しない） */
function mediumForConversion(medium: PlayerMedium): PlayerMedium {
  const m: PlayerMedium = { inWater: medium.inWater, slowFalling: false };
  if (medium.surrounding) m.surrounding = medium.surrounding;
  return m;
}

function mediumFrame(medium: PlayerMedium): MediumFrame {
  const { horizontal, vertical } = getPlayerStep(medium, 0, false);
  return {
    along: vertical.drag,
    across: horizontal.drag,
    gravity: vertical.drag === 0 ? -vertical.offset : -(vertical.offset / vertical.drag),
  };
}

const AIR_FRAME: MediumFrame = mediumFrame({ inWater: false, slowFalling: false });

/**
 * 空気中での抗力 d を、媒質の抗力に換算する。失う割合（1 − d）を、媒質と空気で失う割合の比で掛ける。
 * 結果は 0〜1 に収める（空気中で d を返す。1 を超えて毎 tick 速くなることはない）。
 */
function convertDragFromAir(d: number, mediumDrag: number, airDrag: number): number {
  if (airDrag >= 1) return d;
  const loss = ((1 - mediumDrag) * (1 - d)) / (1 - airDrag);
  return Math.min(1, Math.max(0, 1 - loss));
}

/**
 * 空気中での抗力（世界の軸ごと）を、今の媒質での抗力に換算します（method "relative"）。
 * 媒質の抗力は重力の向き gravityDir を縦として見る（重力を横に向けたときも、重力に沿った軸どうし・横の軸どうしで比べる）。
 * 見るのは媒質だけ（水・溶岩・クモの巣など）。エフェクト・接地・滑空は換算しない。
 */
export function relativeDragFromAir(
  airDrag: Vector3,
  medium: PlayerMedium,
  gravityDir: Vector3 = VANILLA_GRAVITY_DIR,
): Vector3 {
  const frame = mediumFrame(mediumForConversion(medium));
  if (frame.along === AIR_FRAME.along && frame.across === AIR_FRAME.across) return { ...airDrag };
  const cur = axisDragToVector({ y: frame.along, xz: frame.across }, gravityDir);
  const air = axisDragToVector({ y: AIR_FRAME.along, xz: AIR_FRAME.across }, gravityDir);
  return vec(
    convertDragFromAir(airDrag.x, cur.x, air.x),
    convertDragFromAir(airDrag.y, cur.y, air.y),
    convertDragFromAir(airDrag.z, cur.z, air.z),
  );
}

/**
 * 空気中での重力の大きさを、今の媒質での大きさに換算します（method "relative"。媒質と空気の重力の比で掛ける）。
 * 見るのは媒質だけ。エフェクト・接地・滑空は換算しない。
 */
export function relativeGravityFromAir(airGravity: number, medium: PlayerMedium): number {
  const frame = mediumFrame(mediumForConversion(medium));
  if (AIR_FRAME.gravity === 0) return airGravity;
  return airGravity * (frame.gravity / AIR_FRAME.gravity);
}

/**
 * 速度が毎 tick 0 に戻る状態（クモの巣・粉雪）での、力の効き（世界の軸ごとの倍率）。それ以外は null。
 * これらの中では v' = 倍率 ×（I + 重力）で、抗力（0）を力に掛けると、加速度がまったく効かなくなる
 * （反重力の自前の移動で動けなくなった。2026-12-13）
 */
export function stuckForceScale(medium: PlayerMedium): Vector3 | null {
  const m = getStuckMultiplier(medium);
  return m ? vec(m.horizontal, m.vertical, m.horizontal) : null;
}

function engineDrag(engine: PlayerAxisModels): Vector3 {
  return vec(engine.x.drag, engine.y.drag, engine.z.drag);
}

function dragValueToVector(
  value: DragValue,
  vanillaDrag: Vector3,
  gravityDir: Vector3,
  worldAxis: boolean,
): Vector3 {
  if (value === "vanilla") return vanillaDrag;
  if (value === "immovable") return vec(0, 0, 0);
  if (typeof value === "number") return vec(value, value, value);
  return axisDragToVector(value, gravityDir, worldAxis);
}

function applyDragRule(
  rule: DragRule,
  vanillaDrag: Vector3,
  gravityDir: Vector3,
  medium: PlayerMedium,
): { drag: Vector3; isVanillaValue: boolean } {
  const method = rule.method ?? "relative";
  if (rule.value === "vanilla") {
    return { drag: vanillaDrag, isVanillaValue: true };
  }
  const target = dragValueToVector(rule.value, vanillaDrag, gravityDir, rule.worldAxis ?? false);
  switch (method) {
    case "relative":
      return { drag: relativeDragFromAir(target, medium, gravityDir), isVanillaValue: false };
    case "override":
      return { drag: target, isVanillaValue: false };
    case "multiply":
      return { drag: mul(vanillaDrag, target), isVanillaValue: false };
    case "min":
      return {
        drag: vec(
          Math.min(vanillaDrag.x, target.x),
          Math.min(vanillaDrag.y, target.y),
          Math.min(vanillaDrag.z, target.z),
        ),
        isVanillaValue: false,
      };
    case "max":
      return {
        drag: vec(
          Math.max(vanillaDrag.x, target.x),
          Math.max(vanillaDrag.y, target.y),
          Math.max(vanillaDrag.z, target.z),
        ),
        isVanillaValue: false,
      };
  }
}

export interface ResolvedDrag {
  drag: Vector3;
  /**
   * 加速度（addAcceleration）が次の速度に効く割合（世界の軸ごと。v' = d⊙v + offset + forceScale⊙Σ加速度）。
   * ふつうは drag と同じ。クモの巣・粉雪では、drag が 0 の軸だけバニラの倍率（stuckForceScale。"immovable" は 0 のまま）。
   * relative・vanilla は全軸 drag 0 なのでバニラの倍率、override で空気の抵抗を指定した軸は空気と同じ（v' = d·(v + a)）
   */
  forceScale: Vector3;
  /** 軸ごとに、エフェクト無視なしのバニラそのままか */
  vanilla: { x: boolean; y: boolean; z: boolean };
  owners: { x: MotionOwner | null; y: MotionOwner | null; z: MotionOwner | null };
  /** 滑空中の空力を残すか打ち消すか */
  gliding: GlidingBehavior;
}

/**
 * 抗力を解決します。
 */
export function resolveDrag(
  requests: CollectedRequests["drag"],
  situation: MotionSituation,
  medium: PlayerMedium,
  onGround: boolean,
  velocityY: number,
  gravityDir: Vector3 = VANILLA_GRAVITY_DIR,
): ResolvedDrag {
  if (requests.length === 0) {
    const eff = resolveEffectsForSpec(medium, undefined, undefined);
    const engine = getPlayerAxisModels(eff.effectiveMedium, velocityY, onGround, { holdGravityBias: 0 });
    const d = engineDrag(engine);
    const v = !eff.effectsIgnored;
    return {
      drag: d,
      forceScale: stuckForceScale(medium) ?? d,
      vanilla: { x: v, y: v, z: v },
      owners: { x: null, y: null, z: null },
      gliding: "apply",
    };
  }

  const top = Math.max(...requests.map((r) => PRIORITY_RANK[r.priority]));
  const stuck = stuckForceScale(medium);
  const result: ResolvedDrag = {
    drag: { x: -Infinity, y: -Infinity, z: -Infinity },
    forceScale: { x: 0, y: 0, z: 0 },
    vanilla: { x: false, y: false, z: false },
    owners: { x: null, y: null, z: null },
    gliding: "apply",
  };
  const axisGliding: { x: GlidingBehavior; y: GlidingBehavior; z: GlidingBehavior } = {
    x: "apply",
    y: "apply",
    z: "apply",
  };
  for (const r of requests) {
    if (PRIORITY_RANK[r.priority] !== top) continue;
    const eff = resolveEffectsForSpec(medium, r.spec.effects, r.spec.systemEffects);
    const engine = getPlayerAxisModels(eff.effectiveMedium, velocityY, onGround, { holdGravityBias: 0 });
    const vanillaDrag = engineDrag(engine);
    const rule = eff.overrideRule ?? r.spec.situation?.[situation] ?? r.spec;
    const { drag: value, isVanillaValue } = applyDragRule(rule, vanillaDrag, gravityDir, medium);
    const isVanilla = isVanillaValue && !eff.effectsIgnored;
    // 0 に戻る状態で抗力が 0 の軸は、力はバニラの倍率で効く（抗力 0 を掛けると動けなくなる）。止める（immovable）は止めたまま
    const force =
      stuck && rule.value !== "immovable"
        ? vec(value.x || stuck.x, value.y || stuck.y, value.z || stuck.z)
        : value;
    const ruleGliding: GlidingBehavior = rule.value === "immovable" || rule.gliding === "cancel" ? "cancel" : "apply";
    for (const axis of ["x", "y", "z"] as const) {
      const d = value[axis];
      // 抵抗が少ないほう（d が大きいほう）。同じなら後から来たもの
      if (d >= result.drag[axis]) {
        result.drag[axis] = d;
        result.forceScale[axis] = force[axis];
        result.vanilla[axis] = isVanilla;
        result.owners[axis] = r.owner;
        axisGliding[axis] = ruleGliding;
      }
    }
  }
  if (axisGliding.x === "cancel" || axisGliding.y === "cancel" || axisGliding.z === "cancel") {
    result.gliding = "cancel";
  }
  return result;
}

export interface ResolvedGravity {
  /** 1 tick の加速度（ctx.gravity に渡す） */
  gravity: Vector3;
  /** 抗力の後の 1 tick の速度の変化（v' = d·v + offset の offset） */
  offset: Vector3;
  /** エフェクト無視なしのバニラのままか */
  vanilla: boolean;
  owner: MotionOwner | null;
  /** 滑空中の空力を残すか打ち消すか */
  gliding: GlidingBehavior;
  /** 滑空式（ElytraModelParams.gravity）に渡す基本重力 */
  elytraGravity: number;
  /** 滑空式（ElytraModelParams.levitationLevel）に渡す浮遊レベル */
  elytraLevitation: number;
}

const DEFAULT_GRAVITY_SPEC: GravitySpec = { value: "vanilla" };

/**
 * 重力を解決します（抗力・重力方向を先に解決してから呼ぶ）。
 */
export function resolveGravity(
  requests: CollectedRequests["gravity"],
  situation: MotionSituation,
  medium: PlayerMedium,
  onGround: boolean,
  velocityY: number,
  drag: Vector3,
  gravityDir: Vector3 = VANILLA_GRAVITY_DIR,
): ResolvedGravity {
  let chosen: CollectedRequests["gravity"][number] | null = null;
  if (requests.length > 0) {
    const top = Math.max(...requests.map((r) => PRIORITY_RANK[r.priority]));
    for (const r of requests) {
      if (PRIORITY_RANK[r.priority] !== top) continue;
      if (!chosen || r.since > chosen.since || (r.since === chosen.since && r.order >= chosen.order)) {
        chosen = r;
      }
    }
  }

  const spec = chosen ? chosen.spec : DEFAULT_GRAVITY_SPEC;
  const eff = resolveEffectsForSpec(medium, spec.effects, spec.systemEffects);
  const engine = getPlayerAxisModels(eff.effectiveMedium, velocityY, onGround, { holdGravityBias: 0 });
  const rule = eff.overrideRule ?? spec.situation?.[situation] ?? spec;
  const method = rule.method ?? "relative";
  const dir = rule.worldAxis ? VANILLA_GRAVITY_DIR : gravityDir;

  // バニラ基準（下向きを正とする大きさ。浮遊等で上向きなら負になる）
  const e = engine.y;
  const vanillaMag = e.drag === 0 ? -e.offset : -(e.offset / e.drag);

  let mag: number;
  let isVanillaValue = false;
  const effSlow = eff.effectiveMedium.slowFalling;
  const effLev = eff.effectiveMedium.levitation ?? 0;
  const baseElytraG = effSlow ? GLIDE_SLOW_FALLING_GRAVITY : JAVA_ELYTRA_PARAMS.gravity;
  let elytraGravity: number;
  if (rule.value === "vanilla") {
    mag = vanillaMag;
    elytraGravity = baseElytraG;
    isVanillaValue = true;
  } else if (rule.value === "zero") {
    mag = method === "add" ? vanillaMag : 0;
    elytraGravity = method === "add" ? baseElytraG : 0;
  } else {
    switch (method) {
      case "relative":
        mag = relativeGravityFromAir(rule.value, medium);
        // 滑空の式は空気中のものなので、換算しない（媒質の中では滑空しない）
        elytraGravity = rule.value;
        break;
      case "override":
        mag = rule.value;
        elytraGravity = rule.value;
        break;
      case "scale":
        mag = vanillaMag * rule.value;
        elytraGravity = baseElytraG * rule.value;
        break;
      case "add":
        mag = vanillaMag + rule.value;
        elytraGravity = baseElytraG + rule.value;
        break;
    }
  }

  const gravityVec = scale(dir, mag);
  // クモの巣・粉雪（速度が毎 tick 0 に戻る）では、バニラの重力の大きさ（vanillaMag）も relative の換算も、
  // 倍率を掛けた後の 1 tick の変化になっている。抗力（0）を掛けずにそのまま使う（掛けると重力がまったく効かない）。
  // override は空気の値の指定なので、これまでどおり抗力を掛ける
  const offset =
    getStuckMultiplier(medium) && method !== "override"
      ? gravityVec
      : mul(drag, gravityVec);

  const isVanillaDir =
    Math.abs(dir.x - VANILLA_GRAVITY_DIR.x) <= VECTOR_NORMALIZE_EPS &&
    Math.abs(dir.y - VANILLA_GRAVITY_DIR.y) <= VECTOR_NORMALIZE_EPS &&
    Math.abs(dir.z - VANILLA_GRAVITY_DIR.z) <= VECTOR_NORMALIZE_EPS;

  return {
    gravity: gravityVec,
    offset,
    vanilla: isVanillaValue && !eff.effectsIgnored && isVanillaDir,
    owner: chosen ? chosen.owner : null,
    gliding: rule.gliding === "cancel" ? "cancel" : "apply",
    elytraGravity,
    elytraLevitation: effLev,
  };
}
