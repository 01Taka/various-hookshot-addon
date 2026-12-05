import { Vector3Utils } from "@minecraft/math";
import { MolangVariableMap, Player, Vector3 } from "@minecraft/server";
import {
  MotionOwner,
  motionSystem,
  resetFallDistance,
} from "../../../lib/addon-utils";
import { MOTION_OWNERS } from "../../motion-owners";
import { HookRenderManager, WireColor, WireStyle } from "../../render";
import { EPSILON } from "../constants";
import {
  AnchorPosition,
  BaseHookshotState,
  HookshotContext,
  HookshotId,
  UnhookOptions,
} from "../types";
import { playSoundSafe } from "./active-state";
import { registerAfterEffect, startAfterEffect } from "./after-effect";

/** 折れた後に動径方向の速度を抑える余韻エフェクトのID */
export const POLE_SNAP_BRAKE_EFFECT_ID = "core.poleSnapBrake";

/**
 * 棒・竹のように「刺した瞬間に動径方向の速度を受け止めてしまう」ポール系フックの、
 * 高速着弾で折れる挙動の設定。
 */
export interface PoleSnapConfig {
  /**
   * 判定時（rod は着弾時、bamboo は底打ち時）のアンカーへ近づく向きの動径方向の速さ (blocks/tick) が
   * この値以上なら折れる。遠ざかる向きの速さでは折れない。2.75 ≒ 約100ブロックの自由落下の速さ
   */
  radialSpeedThreshold: number;
  /**
   * 水平方向（真横）で刺したときの実効速度倍率 (0〜1, 省略時 1.0)。
   * 下向き度合い max(0, -dir.y) に応じて horizontalWeight〜1.0 で線形補間される。
   */
  horizontalWeight?: number;
  /** 折れた後のクールタイム (ticks) */
  cooldownTicks: number;
  /** 折れた時の効果音（アイテムが壊れる音。解除音の代わりに鳴らす） */
  breakSoundId: string;
  /** 折れた時に重ねて鳴らす素材の効果音 */
  materialSoundId?: string;
  /** 破片パーティクル */
  fragment: {
    particleId: string;
    /** 破片の色 (0〜1) */
    color: { r: number; g: number; b: number };
    /** 破片を出す最大の長さ（プレイヤー側から測る, blocks） */
    maxLength: number;
    /** 1ブロックあたりの破片の数 */
    perBlock: number;
  };
  /**
   * 折れた瞬間からアンカーへ近づく向きの速度を抑える設定（折れるほどの力を受けた印象を出す）。
   * 着弾時の近づく速さに ratioPerTick を掛けた量を、ticks 回に分けて毎tick差し引く
   * （一度に大きなインパルスを与えないため）。省略時は抑えない。
   */
  brake?: {
    ticks: number;
    ratioPerTick: number;
  };
  /** 閾値の一定割合以上で着弾したときの警告（効果音＋変色）設定 */
  stressWarning?: {
    /** 警告・変色を開始する閾値に対する割合 (0〜1, 例: 0.5) */
    minRatio: number;
    /** 限界（ratio = 1.0）時の色 */
    criticalColor: WireColor;
    /** criticalColor へ寄せる最大割合 (0〜1, 省略時 1.0)。1未満にすると元の色が残る */
    maxColorWeight?: number;
    /** 元の色へ戻るまでのフェード時間 (ticks, 例: 8 = 0.4秒) */
    fadeTicks?: number;
    /** 警告開始時に鳴らす効果音ID */
    soundId: string;
    minPitch?: number;
    maxPitch?: number;
    volume?: number;
  };
}

/** 折れた後の減速（余韻エフェクト core.poleSnapBrake）の data */
interface PoleSnapBrakeData {
  /** 折れた瞬間のプレイヤーからアンカーへの向き（単位ベクトル。減速の間は固定） */
  dir: Vector3;
  /** 1tickで差し引く速さ (blocks/tick) */
  step: number;
  /** 残りの減速回数 */
  remaining: number;
  /** MotionSystem へインパルスを加える owner（折れたフックのもの） */
  owner: MotionOwner;
}

/** 折れる判定を持つフックの状態 */
export interface PoleSnapState {
  /** 突入時に破損閾値を超えており、しなり切ったら折れる予約状態 */
  willSnap?: boolean;
  /** 折れることが確定した（shouldDetach で解除する） */
  snapped?: boolean;
  /** 着弾時の負荷率（radialSpeed / radialSpeedThreshold）。警告閾値以上かつ未破損時に記録 */
  stressRatio?: number;
  /** 変色フェードアウトの残り tick 数 */
  stressFadeTicks?: number;
}

/**
 * アンカーへ近づく向きの動径方向の速さを返します（遠ざかる向きなら 0）。
 * 遠ざかる向き（上に刺して吊られる形）は円周上を振れて高度が下がるため、もともと落下のリスクがあり、
 * 「突き刺さって折れる」表現にも合わないので折れる判定に含めない。
 */
export function getInwardRadialSpeed(
  player: Player,
  anchor: Vector3,
  horizontalWeight = 1.0,
): number {
  const toAnchor = Vector3Utils.subtract(anchor, player.location);
  const dist = Vector3Utils.magnitude(toAnchor);
  if (dist < EPSILON) return 0;
  const dir = Vector3Utils.scale(toAnchor, 1 / dist);
  const rawSpeed = Math.max(0, Vector3Utils.dot(player.getVelocity(), dir));
  if (horizontalWeight >= 1.0) return rawSpeed;

  const downFactor = Math.max(0, -dir.y);
  const weight = horizontalWeight + (1 - horizontalWeight) * downFactor;
  return rawSpeed * weight;
}

/**
 * アンカーへ近づく速さが閾値以上なら折れたことを記録し、true を返します。
 * 解除そのものは shouldDetach（getPoleSnapDetach）で行う。
 * onAttach から呼ぶ場合も、onAttach の中では解除しない（onAttach の後にコアが状態を保存し直すため）。
 */
export function markPoleSnap(
  player: Player,
  state: BaseHookshotState & PoleSnapState,
  config: PoleSnapConfig,
): boolean {
  if (
    getInwardRadialSpeed(player, state.anchor, config.horizontalWeight) >=
    config.radialSpeedThreshold
  ) {
    state.snapped = true;
  }
  return !!state.snapped;
}

/**
 * 突入時の速さが閾値以上なら、しなり切ったタイミングで折れるよう予約します（willSnap = true）。
 */
export function schedulePoleSnap(
  player: Player,
  state: BaseHookshotState & PoleSnapState,
  config: PoleSnapConfig,
): boolean {
  if (
    getInwardRadialSpeed(player, state.anchor, config.horizontalWeight) >=
    config.radialSpeedThreshold
  ) {
    state.willSnap = true;
  }
  return !!state.willSnap;
}

/**
 * 着弾時の動径方向速度が折れる閾値の stressWarning.minRatio 以上（かつ未破損）なら、
 * 負荷率を記録して警告効果音を鳴らします。
 */
export function recordPoleStress(
  player: Player,
  state: BaseHookshotState & PoleSnapState,
  config: PoleSnapConfig,
): void {
  const warning = config.stressWarning;
  if (!warning || state.snapped) return;

  const speed = getInwardRadialSpeed(
    player,
    state.anchor,
    config.horizontalWeight,
  );
  const rawRatio = speed / Math.max(EPSILON, config.radialSpeedThreshold);
  if (rawRatio < warning.minRatio) return;

  const ratio = Math.min(1, rawRatio);
  state.stressRatio = ratio;
  state.stressFadeTicks = warning.fadeTicks;

  const span = Math.max(EPSILON, 1 - warning.minRatio);
  const t = Math.max(0, Math.min(1, (ratio - warning.minRatio) / span));
  const minPitch = warning.minPitch ?? 1.0;
  const maxPitch = warning.maxPitch ?? minPitch;
  const pitch = minPitch + (maxPitch - minPitch) * t;
  try {
    player.playSound(warning.soundId, {
      pitch,
      volume: warning.volume ?? 1.0,
    });
  } catch {}
}

/**
 * 定義が PoleSnapConfig (`snap`) を持っていれば返します。
 */
export function getPoleSnapConfig(def: object): PoleSnapConfig | null {
  if (!("snap" in def)) return null;
  const candidate = (def as { snap?: PoleSnapConfig }).snap;
  return candidate && typeof candidate.radialSpeedThreshold === "number"
    ? candidate
    : null;
}

/**
 * 現在の速度で state.anchor 方向へ着弾した場合の、破損閾値に対する負荷率 (0〜) を返します。
 */
export function getPoleSnapStressRatio(
  player: Player,
  state: BaseHookshotState,
  config: PoleSnapConfig,
): number {
  const speed = getInwardRadialSpeed(
    player,
    state.anchor,
    config.horizontalWeight,
  );
  return speed / Math.max(EPSILON, config.radialSpeedThreshold);
}

/**
 * HUD 表示用の負荷率テキスト（例: `負荷 85%`）を整形します。
 */
export function formatPoleSnapStressText(
  player: Player,
  state: BaseHookshotState,
  config: PoleSnapConfig,
): string {
  const ratio = getPoleSnapStressRatio(player, state, config);
  const pct = Math.round(ratio * 100);
  const warnRatio = config.stressWarning?.minRatio ?? 0.5;
  const color = ratio >= 1.0 ? "§c" : ratio >= warnRatio ? "§e" : "§7";
  return `${color}負荷 ${pct}%§r`;
}

/**
 * stressWarning.fadeTicks が設定されている場合、残り tick を進めてフェードアウトさせます。
 */
export function tickPoleStress(
  player: Player,
  state: BaseHookshotState & PoleSnapState,
  config: PoleSnapConfig,
  ctx: HookshotContext,
): void {
  const fadeTicks = config.stressWarning?.fadeTicks;
  if (!fadeTicks || fadeTicks <= 0 || state.stressRatio === undefined) return;

  const next = (state.stressFadeTicks ?? 0) - 1;
  if (next > 0) {
    state.stressFadeTicks = next;
  } else {
    state.stressRatio = undefined;
    state.stressFadeTicks = undefined;
  }
  ctx.setActiveState(player, state);
}

function lerpPoleColor(
  base: { r: number; g: number; b: number },
  crit: WireColor,
  t: number,
): WireColor {
  return {
    r: base.r + (crit.r - base.r) * t,
    g: base.g + (crit.g - base.g) * t,
    b: base.b + (crit.b - base.b) * t,
    a: 1.0,
  };
}

/**
 * 記録された負荷率に応じて、元の色（fragment.color）から criticalColor へ補間した色を返します。
 */
export function getPoleStressColor(
  state: PoleSnapState,
  config: PoleSnapConfig,
): WireColor | undefined {
  const warning = config.stressWarning;
  if (!warning || state.stressRatio === undefined) return undefined;

  const fadeScale =
    warning.fadeTicks && warning.fadeTicks > 0
      ? Math.max(0, Math.min(1, (state.stressFadeTicks ?? 0) / warning.fadeTicks))
      : 1;
  if (fadeScale <= 0) return undefined;

  const maxWeight = Math.max(0, Math.min(1, warning.maxColorWeight ?? 1.0));
  const t = Math.max(0, Math.min(1, state.stressRatio)) * maxWeight * fadeScale;
  return lerpPoleColor(config.fragment.color, warning.criticalColor, t);
}

/**
 * 着弾中のポールを描画します（負荷率に応じた変色に対応）。
 */
export function renderPoleWire(
  player: Player,
  state: BaseHookshotState & PoleSnapState,
  config: { id: HookshotId; wireStyle: WireStyle; snap: PoleSnapConfig },
): void {
  HookRenderManager.renderHookshot(
    player,
    state.anchor,
    config.id,
    config.wireStyle,
    state.currentLength,
    state.normal,
    undefined,
    undefined,
    getPoleStressColor(state, config.snap),
  );
}

/** shouldDetach 用: 折れていれば、格納アニメーションなしで解除する指定を返します。 */
export function getPoleSnapDetach(
  state: PoleSnapState,
  config: PoleSnapConfig,
): { detach: true; options: UnhookOptions } | null {
  if (!state.snapped) return null;
  return {
    detach: true,
    options: { overrideSoundId: config.breakSoundId, skipRetract: true },
  };
}

const fragmentVarsCache = new Map<string, MolangVariableMap>();

function getFragmentVars(config: PoleSnapConfig): MolangVariableMap {
  const warning = config.stressWarning;
  const { r, g, b } = warning
    ? lerpPoleColor(
        config.fragment.color,
        warning.criticalColor,
        Math.max(0, Math.min(1, warning.maxColorWeight ?? 1.0)),
      )
    : config.fragment.color;
  const key = `${r},${g},${b}`;
  const cached = fragmentVarsCache.get(key);
  if (cached) return cached;
  const vars = new MolangVariableMap();
  vars.setFloat("variable.color_r", r);
  vars.setFloat("variable.color_g", g);
  vars.setFloat("variable.color_b", b);
  vars.setFloat("variable.color_a", 1);
  fragmentVarsCache.set(key, vars);
  return vars;
}

/**
 * onBeforeDetach から呼び、折れていれば折れた時の処理を行います:
 * 破片の表現・素材の効果音、クールタイム、低速落下1tickによる落下ダメージの蓄積のリセット。
 */
export function applyPoleSnap(
  player: Player,
  state: BaseHookshotState & PoleSnapState,
  hookshotId: HookshotId,
  config: PoleSnapConfig,
  ctx: HookshotContext,
): void {
  if (!state.snapped) return;

  resetFallDistance(player);
  ctx.startCooldown(player, hookshotId, config.cooldownTicks);
  playSoundSafe(player, config.materialSoundId);
  spawnPoleFragments(player, state.anchor, config);
  startPoleSnapBrake(player, state.anchor, hookshotId, config);
}

/**
 * 折れた後の減速を余韻エフェクトとして登録します（HookshotSystem.init で呼ぶ）。
 * 着地・水中・ディメンション移動・新しいフックで終わる。
 */
export function registerPoleSnapBrakeEffect(): void {
  registerAfterEffect<PoleSnapBrakeData>({
    id: POLE_SNAP_BRAKE_EFFECT_ID,
    hookshotId: "core",
    onTick: (player, data) => stepPoleSnapBrake(player, data),
    endOn: { ground: true, water: true, dimension: true, newHook: true },
    onDuplicate: "replace",
  });
}

/** 1回目の減速は折れたTickにすぐ行い、残りを余韻エフェクトで毎tick行います。 */
function startPoleSnapBrake(
  player: Player,
  anchor: Vector3,
  hookshotId: HookshotId,
  config: PoleSnapConfig,
): void {
  const { brake } = config;
  if (!brake || brake.ticks <= 0 || brake.ratioPerTick <= 0) return;

  const toAnchor = Vector3Utils.subtract(anchor, player.location);
  const dist = Vector3Utils.magnitude(toAnchor);
  if (dist < EPSILON) return;
  const dir = Vector3Utils.scale(toAnchor, 1 / dist);
  const inward = Math.max(0, Vector3Utils.dot(player.getVelocity(), dir));
  const data: PoleSnapBrakeData = {
    dir,
    step: inward * brake.ratioPerTick,
    remaining: brake.ticks,
    owner:
      (MOTION_OWNERS as Record<string, MotionOwner>)[hookshotId] ??
      MOTION_OWNERS.hookshot,
  };
  if (data.step <= EPSILON) return;

  if (stepPoleSnapBrake(player, data) !== false) {
    startAfterEffect(player, POLE_SNAP_BRAKE_EFFECT_ID, data);
  }
}

/**
 * 近づく向きの速度を step だけ差し引きます（近づく速さが step より小さければ 0 まで）。
 * 最後の減速の後に落下ダメージの蓄積を改めてリセットし、false を返して終わります。
 */
function stepPoleSnapBrake(player: Player, data: PoleSnapBrakeData): boolean {
  const inward = Math.max(0, Vector3Utils.dot(player.getVelocity(), data.dir));
  const removal = Math.min(data.step, inward);
  if (removal > EPSILON) {
    motionSystem.addImpulse(
      player,
      data.owner,
      Vector3Utils.scale(data.dir, -removal),
    );
  }
  data.remaining -= 1;
  if (data.remaining > 0) return true;
  // 減速している間に落ちた分の蓄積も消す
  resetFallDistance(player);
  return false;
}

/** プレイヤーからアンカーへ向かうポールに沿って破片を散らします。 */
function spawnPoleFragments(
  player: Player,
  anchor: AnchorPosition,
  config: PoleSnapConfig,
): void {
  if (player.dimension.id !== anchor.dimensionId) return;
  const { fragment } = config;
  const start = Vector3Utils.add(player.location, { x: 0, y: 1, z: 0 });
  const toAnchor = Vector3Utils.subtract(anchor, start);
  const dist = Vector3Utils.magnitude(toAnchor);
  if (dist < EPSILON) return;
  const length = Math.min(dist, fragment.maxLength);
  const dir = Vector3Utils.scale(toAnchor, 1 / dist);
  const count = Math.max(1, Math.round(length * fragment.perBlock));
  const vars = getFragmentVars(config);

  for (let i = 0; i < count; i++) {
    const t = (i + Math.random()) / count;
    const pos = Vector3Utils.add(start, Vector3Utils.scale(dir, t * length));
    try {
      player.dimension.spawnParticle(fragment.particleId, pos, vars);
    } catch {}
  }
}
