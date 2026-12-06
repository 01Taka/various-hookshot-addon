/**
 * 計測で確かめたプレイヤーの縦の物理（Bedrock）。
 *
 * インパルスを加えない自由落下で、1 tick の速度の変化は v' = drag·v + offset になる。
 * 計測コマンド /various_hookshot_addon:gravity で、どれも 2 回以上・残差 0.0001 以下で一致した
 * （詳細は note/docs/hold-control/physics.md）。
 *
 * MINECRAFT_DRAG（physics.constants.ts）は計測前の仮の値なので、ここでは使わない。
 *
 * 水平の抗力とインパルスの効きは physscan で計測した（空中・空中＋低速落下・水中・水中＋低速落下、各 38 回）。
 * - 水平の抗力：空中 0.91（低速落下でも同じ）、水中 0.8。地面 0.546 はマグネットの吸着の MagTrace（十数組）
 * - インパルスの効き：どの状態でも、縦・水平とも 1（v' = drag·v + offset + I。各 77〜105 回のキックで 1.000 ±0.001）
 * （止まっているときの空中の重力の打ち消しは 0.0816 のほうが合う。physscan verify で、毎 tick 続けて
 * インパルスを加えたときだけ 1 tick に約 0.003 失われるためと分かった。hold.ts の holdGravityBias を参照）
 *
 * 状態ごとの値（physscan new・check・effects・verify、2026-12-04）：
 * - 氷・氷塊の上 0.8918（0.98 × 0.91）、青氷 0.90（0.989 × 0.91）
 * - 溶岩：水平 0.5、縦 0.5·v − 0.02
 * - クモの巣・粉雪：速度は毎 tick 0 に戻り、v' = 倍率 ×（I + 重力）。倍率は クモの巣 水平 0.25・縦 0.05、
 *   粉雪 水平 0.9・縦 1.5。0 に戻るので drag 0、offset = 縦の倍率 × 重力、efficiency = 倍率 として表す
 * - はしご：空中と同じで、縦の落下は −0.2 まで（minVelocity）
 * - 浮遊（レベル 1）：空中 0.784·v + 0.0098（= 0.98 × (0.8·v + 0.01)）、水中 約 0.63·v + 0.01、溶岩 0.4·v + 0.01、
 *   クモの巣・粉雪では重力の代わりに +0.01。レベル 2 以上は計測していないので、上向きの分を 0.01 × レベルとする
 * - 低速落下は、溶岩・クモの巣・粉雪・地面では効かない。浮遊があると浮遊が優先される
 * - インパルスの効きは、クモの巣・粉雪以外の状態で 1
 */

import type { Vector3 } from "@minecraft/server";
import { elytraOverridesForMedium, predictElytraStep } from "./glide-physics";

/** 自由落下の 1 tick の更新 v' = drag·v + offset */
export interface VerticalStep {
  /** 抗力（1 tick で速度が何倍になるか） */
  drag: number;
  /** 重力による 1 tick あたりの速度変化（下向きが負） */
  offset: number;
}

/** 体が入っているブロック（水以外）。物理が空中と違うもの */
export type PlayerSurrounding = "lava" | "cobweb" | "powder_snow" | "ladder";

/** 足元のブロック（地面の摩擦が違うもの） */
export type PlayerFloor = "ice" | "blue_ice";

/** プレイヤーがいる媒質と、重力に効く効果 */
export interface PlayerMedium {
  inWater: boolean;
  /** 外部（ポーション等）から付与された低速落下 */
  slowFalling: boolean;
  /** 外部（シュルカー等）から付与された浮遊のレベル（amplifier + 1）。省略・0 ならなし */
  levitation?: number;
  /** システムが付与した低速落下（落下ダメージリセット等） */
  systemSlowFalling?: boolean;
  /** システムが付与した浮遊のレベル（ジッター対策等） */
  systemLevitation?: number;
  /** 体が入っているブロック。省略なら空中（または水中） */
  surrounding?: PlayerSurrounding;
  /** 足元のブロック。省略なら普通の地面 */
  floor?: PlayerFloor;
  /** エリトラ滑空中（pitch / yaw は度数法、player.getRotation() と同じ） */
  gliding?: { pitch: number; yaw: number };
}

export const MEASURED_PLAYER_VERTICAL = {
  /** 空中: 0.98 × (v − 0.08) */
  air: { drag: 0.98, offset: -0.0784 },
  /** 低速落下で、tick の開始時の速度が 0 以下のとき: 0.98 × (v − 0.01) */
  slowFallingDescending: { drag: 0.98, offset: -0.0098 },
  /** 水中: 0.8 × v − 0.005（上昇中・落下中とも。低速落下は効かない） */
  water: { drag: 0.8, offset: -0.005 },
  /** 溶岩: 0.5 × v − 0.02（低速落下は効かない） */
  lava: { drag: 0.5, offset: -0.02 },
  /** 浮遊（レベル 1）の空中: 0.98 × (0.8·v + 0.01) */
  levitationAir: { drag: 0.784, offset: 0.0098 },
  /** 浮遊（レベル 1）の水中: 0.8 × (0.8·v + 0.01) = 0.64·v + 0.008（終端 0.01·L / 0.36 に一致） */
  levitationWater: { drag: 0.64, offset: 0.01 },
  /** 浮遊（レベル 1）の溶岩: 0.5 × 0.8·v + 0.01 */
  levitationLava: { drag: 0.4, offset: 0.01 },
} as const satisfies Record<string, VerticalStep>;

/** 速度が毎 tick 0 に戻る状態の倍率（v' = 倍率 ×（I + 重力）） */
export const MEASURED_PLAYER_STUCK = {
  cobweb: { horizontal: 0.25, vertical: 0.05 },
  powder_snow: { horizontal: 0.9, vertical: 1.5 },
} as const;

/** 浮遊のレベル 1 あたりの、0 に戻る状態での上向きの分（重力の代わり） */
const LEVITATION_LIFT = 0.01;
/** はしごの落下の上限 */
export const MEASURED_LADDER_MIN_VY = -0.2;

/**
 * その tick の縦の物理を返します。
 * 低速落下は、tick の開始時の速度 vy が 0 以下のときだけ効きます（上昇中は空中と同じ）。
 * vy がちょうど 0 のときの扱いは未確認で、ここでは落下中として扱います。
 */
export function getPlayerVerticalStep(
  medium: PlayerMedium,
  vy: number,
): VerticalStep {
  const { drag, offset } = getPlayerStep(medium, vy, false).vertical;
  return { drag, offset };
}

function effectiveLevitation(medium: PlayerMedium): number {
  return Math.max(medium.levitation ?? 0, medium.systemLevitation ?? 0);
}

function effectiveSlowFalling(medium: PlayerMedium): boolean {
  return medium.slowFalling || !!medium.systemSlowFalling;
}

/** 0 に戻る状態以外の、縦の抗力と重力（浮遊・液体・低速落下で切り替える） */
function verticalFreeStep(medium: PlayerMedium, vy: number): VerticalStep {
  const level = effectiveLevitation(medium);
  if (level > 0) {
    const base =
      medium.surrounding === "lava"
        ? MEASURED_PLAYER_VERTICAL.levitationLava
        : medium.inWater
          ? MEASURED_PLAYER_VERTICAL.levitationWater
          : MEASURED_PLAYER_VERTICAL.levitationAir;
    return { drag: base.drag, offset: base.offset * level };
  }
  if (medium.surrounding === "lava") return MEASURED_PLAYER_VERTICAL.lava;
  if (medium.inWater) return MEASURED_PLAYER_VERTICAL.water;
  if (effectiveSlowFalling(medium) && vy <= 0) {
    return MEASURED_PLAYER_VERTICAL.slowFallingDescending;
  }
  return MEASURED_PLAYER_VERTICAL.air;
}

/** 計測した水平の物理（水中以外） */
export const MEASURED_PLAYER_HORIZONTAL = {
  /** 空中の抗力 */
  airDrag: 0.91,
  /** 地面の抗力（摩擦 0.6 × 0.91）。どちらになるかは、動いた後に地面にいるかで決まるらしい */
  groundDrag: 0.546,
  /** 氷・氷塊の上の抗力（0.98 × 0.91） */
  iceDrag: 0.8918,
  /** 青氷の上の抗力（0.989 × 0.91） */
  blueIceDrag: 0.9,
  /** 溶岩の抗力 */
  lavaDrag: 0.5,
  /** 水中の抗力（低速落下でも同じ） */
  waterDrag: 0.8,
  /** インパルスの効き */
  impulseEfficiency: 1,
} as const;

/** 縦のインパルスの効き（どの状態でも 1） */
export const MEASURED_PLAYER_VERTICAL_IMPULSE_EFFICIENCY = 1;

/** 1 軸の 1 tick の更新 v' = drag·v + offset + efficiency·I（minVelocity があれば、それより小さくならない） */
export interface PlayerAxisStep {
  drag: number;
  offset: number;
  efficiency: number;
  /** 速度の下限（はしごの落下の上限） */
  minVelocity?: number;
}

/** その tick の 1 tick の更新（水平と縦） */
export interface PlayerStep {
  horizontal: PlayerAxisStep;
  vertical: PlayerAxisStep;
}

/**
 * その tick の 1 tick の更新を返します。
 * @param vy tick の開始時の縦の速度（低速落下が効くかの判定に使う）
 * @param onGround 地面の摩擦にするか（ふつうは player.isOnGround。地面と空中が入れ替わる tick は外れることがある）
 */
export function getPlayerStep(
  medium: PlayerMedium,
  vy: number,
  onGround: boolean,
): PlayerStep {
  const efficiency = MEASURED_PLAYER_HORIZONTAL.impulseEfficiency;
  // クモの巣・粉雪：速度は毎 tick 0 に戻る
  if (medium.surrounding === "cobweb" || medium.surrounding === "powder_snow") {
    const m = MEASURED_PLAYER_STUCK[medium.surrounding];
    const level = effectiveLevitation(medium);
    const pull = level > 0 ? LEVITATION_LIFT * level : MEASURED_PLAYER_VERTICAL.air.offset / MEASURED_PLAYER_VERTICAL.air.drag;
    return {
      horizontal: { drag: 0, offset: 0, efficiency: m.horizontal },
      vertical: { drag: 0, offset: m.vertical * pull, efficiency: m.vertical },
    };
  }
  const v = verticalFreeStep(medium, vy);
  const vertical: PlayerAxisStep = {
    drag: v.drag,
    offset: v.offset,
    efficiency: MEASURED_PLAYER_VERTICAL_IMPULSE_EFFICIENCY,
  };
  if (medium.surrounding === "ladder" && !medium.inWater) vertical.minVelocity = MEASURED_LADDER_MIN_VY;
  let drag: number;
  if (medium.surrounding === "lava") drag = MEASURED_PLAYER_HORIZONTAL.lavaDrag;
  else if (medium.inWater) drag = MEASURED_PLAYER_HORIZONTAL.waterDrag;
  else if (!onGround) drag = MEASURED_PLAYER_HORIZONTAL.airDrag;
  else if (medium.floor === "ice") drag = MEASURED_PLAYER_HORIZONTAL.iceDrag;
  else if (medium.floor === "blue_ice") drag = MEASURED_PLAYER_HORIZONTAL.blueIceDrag;
  else drag = MEASURED_PLAYER_HORIZONTAL.groundDrag;
  return { horizontal: { drag, offset: 0, efficiency }, vertical };
}

/**
 * インパルスを加えないときの、次の tick の速度（抗力と重力だけ）を返します。
 */
export function predictPlayerFreeVelocity(
  velocity: Vector3,
  medium: PlayerMedium,
  onGround: boolean,
): Vector3 {
  if (medium.gliding && !medium.inWater && !medium.surrounding) {
    return predictElytraStep(
      velocity,
      medium.gliding.pitch,
      medium.gliding.yaw,
      elytraOverridesForMedium(medium),
    );
  }
  const { horizontal: h, vertical: v } = getPlayerStep(medium, velocity.y, onGround);
  const y = v.drag * velocity.y + v.offset;
  return {
    x: h.drag * velocity.x,
    y: v.minVelocity === undefined ? y : Math.max(v.minVelocity, y),
    z: h.drag * velocity.z,
  };
}
