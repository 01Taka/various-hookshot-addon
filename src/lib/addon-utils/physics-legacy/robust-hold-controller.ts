import type { Vector3 } from "@minecraft/server";
import { STALE_READING_MIN_SPEED as STALE_MIN_SPEED } from "../../../core/physics/correction.constants";
import { getPlayerVerticalStep, PlayerMedium } from "../../../core/physics/player-physics";

/**
 * ラグに強い点保持。読み取りの乱れで激しく動くより、小さな揺れが続くほうを選ぶ設計です。
 * 根拠と仮説は note/docs/hold-control/physics.md の「計測結果のまとめと仮説」。
 *
 * - 1 tick の更新は v' = drag·v + offset + bias + efficiency·I。efficiency は 1（physscan で、どの状態でも
 *   インパルスはそのまま効いた）。以前は 0.9604（= 0.98²）にしていた。rholdscan では efficiency 1 だと
 *   bias が毎回約 −0.003 になったので、止まっているときはその分を bias として推定して打ち消す。
 * - 状態は推定値（位置・速度）として持ち、自分が送ったインパルスでモデルどおりに毎 tick 進める。
 *   古い読み取り（位置が前と同じ）の tick は推定だけで進むので、同じ補正を 2 回出すことはない。
 * - 新しい読み取りは、差が jumpGate 未満なら推定に混ぜる（既定は置き換え）。差が jumpGate 以上なら使わない。
 *   - 同じ向きの外れが confirmReadings 回続いたら、ずれが残ったとみなし、推定を読み取りに合わせる。
 *     打ち消しは一度にはせず、ふつうの補正に任せる。
 *   - 途中で差が消えたら、外れは捨てる（rejected）。
 *   インパルスが隣の tick どうしで 2 回分と 0 回分にずれ、合計は合う（H6）ことがあるため。
 *   1 回目の外れに反応して打ち消すと、次の tick の抜けと重なってずれを倍にし、それをまた打ち消す揺れになる
 *   （ゲーム内の rholdscan で、打ち消しが多い回ほど大きく揺れた）。
 * - モデルで説明できない一定の加速（H3 の −0.005 の段差の平均など）は bias として推定する。
 *   乱れのない新しい読み取りの速度の差だけで更新し、位置の誤差は見ないので、位置の揺れから正のループにならない。
 * - 補正は低いゲイン（velocityGain）で行う。落下中に止めるときなどの大きな速度の差は、
 *   fastThreshold を超えた分だけ fastGain で速く詰める。大きな速度のまま向きが変わったら（行きすぎたら）、
 *   速度が小さい状態が fastRearmTicks 続くまで fastGain を使わない。1 tick の大きさは maxCorrection まで。
 *   位置の誤差は deadband だけ差し引く。
 * - 直近 stormWindow tick のうち古い読み取りが stormStaleRatio を超えたとき、または推定の縦の速度が
 *   大きいまま oscillationWindow tick に oscillationFlips 回以上向きを変えたとき（遅れた読み取りでの行き来）、
 *   ゲインを stormGainScale 倍に下げる。
 */

export interface RobustHoldConfig {
  /** 位置の誤差 1 ブロックあたり、何ブロック/tick の速度で戻すか */
  positionGain: number;
  /** 目標速度との差を 1 tick で詰める割合 */
  velocityGain: number;
  /** 戻る速度の上限 (blocks/tick) */
  maxSpeed: number;
  /**
   * 速度の差のうち fastThreshold を超えた分に使うゲイン。落下中に止めるときなど、大きな差を速く詰める。
   * 小さな差（乱れ）には velocityGain だけが効くので、遅れのある読み取りでも揺れが増えない
   */
  fastGain: number;
  /** fastGain を使い始める速度の差 (blocks/tick) */
  fastThreshold: number;
  /**
   * 速度が fastThreshold を超えたまま向きが変わったら（速く止めようとして行きすぎたら）、
   * 速度が小さい状態がこの tick 数続くまで fastGain を使わない。遅れた読み取りで大きく揺れ続けるのを防ぐ
   */
  fastRearmTicks: number;
  /** 1 tick の補正（重力・bias の打ち消しを除く）の上限 (blocks/tick) */
  maxCorrection: number;
  /** 位置の誤差から差し引く幅 (blocks)。この内側では位置の補正をしない */
  deadband: number;
  /** インパルスの効き。physscan では 1 */
  impulseEfficiency: number;
  /** 空中の水平方向の抗力（physscan で 0.91） */
  horizontalDrag: number;
  /** 新しい読み取りを推定に混ぜる割合（速度） */
  velocityBlend: number;
  /** 新しい読み取りを推定に混ぜる割合（位置） */
  positionBlend: number;
  /** bias の更新の割合 */
  biasRate: number;
  /** |bias| の上限 (blocks/tick) */
  maxBias: number;
  /** 速度の差がこれ以上なら、飛びの候補として扱う (blocks/tick) */
  jumpGate: number;
  /** 同じ向きの外れがこの回数続いたら、推定を読み取りに合わせる */
  confirmReadings: number;
  /**
   * 確定する前の外れを、推定にこの割合だけ混ぜる。0 なら使わない。
   * 外れが「次の tick で戻るずれ（H6）」か「残るずれ（H4）」かは 1 回では分からないので、半分ほど反応しておく
   */
  jumpBlend: number;
  /** 位置の差がこれ以上なら、推定を捨てて読み取りからやり直す (blocks) */
  resetDistance: number;
  /** ラグの判定に使う直近の tick 数 */
  stormWindow: number;
  /** 古い読み取りがこの割合を超えたらゲインを下げる */
  stormStaleRatio: number;
  /** ラグのときのゲインの倍率 */
  stormGainScale: number;
  /** 揺れの判定に使う直近の tick 数 */
  oscillationWindow: number;
  /** 推定速度の向きがこの大きさを超えたまま変わったら、1 回の折り返しと数える (blocks/tick) */
  oscillationSpeed: number;
  /** 直近 oscillationWindow tick の折り返しがこの回数以上なら、ゲインを stormGainScale 倍に下げる */
  oscillationFlips: number;
}

export const DEFAULT_ROBUST_HOLD_CONFIG: RobustHoldConfig = {
  positionGain: 0.12,
  velocityGain: 0.3,
  maxSpeed: 0.3,
  fastGain: 0.6,
  fastThreshold: 0.2,
  fastRearmTicks: 10,
  maxCorrection: 0.5,
  deadband: 0.005,
  impulseEfficiency: 1,
  horizontalDrag: 0.91,
  velocityBlend: 1,
  positionBlend: 1,
  biasRate: 0.05,
  maxBias: 0.01,
  jumpGate: 0.02,
  confirmReadings: 2,
  jumpBlend: 0.5,
  resetDistance: 1.0,
  stormWindow: 20,
  stormStaleRatio: 0.5,
  stormGainScale: 0.5,
  oscillationWindow: 30,
  oscillationSpeed: 0.02,
  oscillationFlips: 3,
};

export interface RobustHoldUpdateParams {
  position: Vector3;
  velocity: Vector3;
  target: Vector3;
  medium: PlayerMedium;
  onGround?: boolean;
}

/** その tick に起きたこと（軸のうち最も目立つもの） */
export type RobustHoldEvent =
  | "none"
  | "pending"
  | "confirmed"
  | "rejected"
  | "reset";

export interface RobustHoldUpdateResult {
  impulse: Vector3;
  /** 今 tick の読み取りを古いとみなしたか */
  stale: boolean;
  /** ラグ（古い読み取りが多い）か揺れ（速度の向きが何度も変わる）とみなしてゲインを下げたか */
  storm: boolean;
  event: RobustHoldEvent;
  /** 制御に使った推定 */
  position: Vector3;
  velocity: Vector3;
  bias: Vector3;
}

type Axis = "x" | "y" | "z";
const AXES: Axis[] = ["x", "y", "z"];


const EVENT_RANK: Record<RobustHoldEvent, number> = {
  none: 0,
  rejected: 1,
  pending: 2,
  confirmed: 3,
  reset: 4,
};

function clamp(v: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, v));
}

function zero(): Vector3 {
  return { x: 0, y: 0, z: 0 };
}

export class RobustHoldController {
  private readonly config: RobustHoldConfig;
  private lastRawPosition: Vector3 | null = null;
  private estPosition: Vector3 | null = null;
  private estVelocity: Vector3 = zero();
  private bias: Vector3 = zero();
  /** 軸ごと：続いている外れの向きと回数 */
  private pending: Record<Axis, { sign: number; count: number }> = {
    x: { sign: 0, count: 0 },
    y: { sign: 0, count: 0 },
    z: { sign: 0, count: 0 },
  };
  private ticksSinceFresh = 0;
  private staleHistory: boolean[] = [];
  /** 揺れの判定：最後に大きかった縦の速度の向きと、折り返した tick の記録 */
  private oscSign = 0;
  private flipHistory: boolean[] = [];
  /** 軸ごと：fastGain を使えるか、最後に大きかった速度の向き、速度が小さい状態が続いた tick 数 */
  private fast: Record<Axis, { armed: boolean; sign: number; calm: number }> = {
    x: { armed: true, sign: 0, calm: 0 },
    y: { armed: true, sign: 0, calm: 0 },
    z: { armed: true, sign: 0, calm: 0 },
  };

  constructor(config?: Partial<RobustHoldConfig>) {
    this.config = { ...DEFAULT_ROBUST_HOLD_CONFIG, ...config };
  }

  reset(): void {
    this.lastRawPosition = null;
    this.estPosition = null;
    this.estVelocity = zero();
    this.bias = zero();
    this.clearPending();
    this.ticksSinceFresh = 0;
    this.staleHistory = [];
    this.oscSign = 0;
    this.flipHistory = [];
    for (const a of AXES) this.fast[a] = { armed: true, sign: 0, calm: 0 };
  }

  /** 大きな速度の向きが変わったら fastGain を止め、速度が小さい状態が続いたら戻す */
  private updateFast(a: Axis, v: number): boolean {
    const c = this.config;
    const f = this.fast[a];
    if (Math.abs(v) > c.fastThreshold) {
      const sign = Math.sign(v);
      if (f.sign !== 0 && sign !== f.sign) f.armed = false;
      f.sign = sign;
      f.calm = 0;
    } else if (++f.calm >= c.fastRearmTicks) {
      f.armed = true;
      f.sign = 0;
    }
    return f.armed;
  }

  private step(axis: Axis, v: number, medium: PlayerMedium): { drag: number; offset: number } {
    if (axis === "y") return getPlayerVerticalStep(medium, v);
    const drag = medium.inWater ? getPlayerVerticalStep(medium, v).drag : this.config.horizontalDrag;
    return { drag, offset: 0 };
  }

  private clearPending(): void {
    for (const a of AXES) this.pending[a] = { sign: 0, count: 0 };
  }

  private snap(position: Vector3, velocity: Vector3): void {
    this.estPosition = { ...position };
    this.estVelocity = { ...velocity };
    this.clearPending();
  }

  /** 1 tick 分の読み取りを受け取り、加えるインパルスを返します。毎 tick 1 回呼んでください。 */
  update({
    position,
    velocity,
    target,
    medium,
    onGround = false,
  }: RobustHoldUpdateParams): RobustHoldUpdateResult {
    const c = this.config;
    const stale =
      !onGround &&
      this.lastRawPosition !== null &&
      position.x === this.lastRawPosition.x &&
      position.y === this.lastRawPosition.y &&
      position.z === this.lastRawPosition.z &&
      Math.hypot(velocity.x, velocity.y, velocity.z) > STALE_MIN_SPEED;
    this.lastRawPosition = { ...position };

    this.staleHistory.push(stale);
    if (this.staleHistory.length > c.stormWindow) this.staleHistory.shift();
    const staleCount = this.staleHistory.filter((s) => s).length;
    const laggy =
      this.staleHistory.length >= c.stormWindow &&
      staleCount / this.staleHistory.length > c.stormStaleRatio;

    let event: RobustHoldEvent = "none";
    const raise = (e: RobustHoldEvent) => {
      if (EVENT_RANK[e] > EVENT_RANK[event]) event = e;
    };

    if (this.estPosition === null || onGround) {
      // 最初の tick・接地中は読み取りをそのまま使う（接地中は速度の読み取りが当てにならない）
      this.snap(position, velocity);
      this.ticksSinceFresh = 0;
    } else if (!stale) {
      const steps = this.ticksSinceFresh + 1;
      this.ticksSinceFresh = 0;
      const far = AXES.some(
        (a) => Math.abs(position[a] - (this.estPosition as Vector3)[a]) > c.resetDistance,
      );
      if (far) {
        this.snap(position, velocity);
        raise("reset");
      } else {
        for (const a of AXES) {
          const dv = velocity[a] - this.estVelocity[a];
          const dp = position[a] - (this.estPosition as Vector3)[a];
          const pend = this.pending[a];
          if (Math.abs(dv) < c.jumpGate) {
            if (pend.count > 0) raise("rejected");
            this.pending[a] = { sign: 0, count: 0 };
            this.estVelocity[a] += c.velocityBlend * dv;
            (this.estPosition as Vector3)[a] += c.positionBlend * dp;
            if (steps === 1) {
              this.bias[a] = clamp(this.bias[a] + c.biasRate * dv, c.maxBias);
            }
          } else {
            const sign = Math.sign(dv);
            const count = pend.sign === sign ? pend.count + 1 : 1;
            if (count >= c.confirmReadings) {
              // 同じ向きの外れが続いた：ずれが残ったとみなして推定を合わせる（打ち消しはふつうの補正に任せる）
              this.pending[a] = { sign: 0, count: 0 };
              this.estVelocity[a] = velocity[a];
              (this.estPosition as Vector3)[a] = position[a];
              raise("confirmed");
            } else {
              this.pending[a] = { sign, count };
              this.estVelocity[a] += c.jumpBlend * dv;
              (this.estPosition as Vector3)[a] += c.jumpBlend * dp;
              raise("pending");
            }
          }
        }
      }
    } else {
      this.ticksSinceFresh++;
    }

    // 揺れの判定：推定の縦の速度が、大きいまま何度も向きを変えていたら（遅れた読み取りで行き来している）
    let flipped = false;
    const vyEst = this.estVelocity.y;
    if (Math.abs(vyEst) > c.oscillationSpeed) {
      const sign = Math.sign(vyEst);
      flipped = this.oscSign !== 0 && sign !== this.oscSign;
      this.oscSign = sign;
    }
    this.flipHistory.push(flipped);
    if (this.flipHistory.length > c.oscillationWindow) this.flipHistory.shift();
    const oscillating = this.flipHistory.filter((f) => f).length >= c.oscillationFlips;
    const storm = laggy || oscillating;

    // 補正
    const scale = storm ? c.stormGainScale : 1;
    const est = this.estPosition as Vector3;
    const err: Vector3 = zero();
    for (const a of AXES) {
      const e = target[a] - est[a];
      err[a] = Math.abs(e) <= c.deadband ? 0 : e - Math.sign(e) * c.deadband;
    }
    let desired: Vector3 = {
      x: err.x * c.positionGain * scale,
      y: err.y * c.positionGain * scale,
      z: err.z * c.positionGain * scale,
    };
    const speed = Math.hypot(desired.x, desired.y, desired.z);
    if (speed > c.maxSpeed) {
      const k = c.maxSpeed / speed;
      desired = { x: desired.x * k, y: desired.y * k, z: desired.z * k };
    }

    const impulse: Vector3 = zero();
    const nextVelocity: Vector3 = zero();
    for (const a of AXES) {
      const v = this.estVelocity[a];
      const { drag, offset } = this.step(a, v, medium);
      const free = drag * v;
      const diff = desired[a] - free;
      const fastArmed = this.updateFast(a, v);
      const excess = fastArmed
        ? Math.max(0, Math.abs(diff) - c.fastThreshold) * Math.sign(diff)
        : 0;
      const correction = clamp(
          c.velocityGain * scale * diff + (c.fastGain - c.velocityGain) * scale * excess,
        c.maxCorrection,
      );
      // 次の速度 = free + correction になるように、重力と bias を打ち消す
      impulse[a] = (correction - offset - this.bias[a]) / c.impulseEfficiency;
      nextVelocity[a] = free + offset + this.bias[a] + c.impulseEfficiency * impulse[a];
    }

    const result: RobustHoldUpdateResult = {
      impulse,
      stale,
      storm,
      event,
      position: { ...est },
      velocity: { ...this.estVelocity },
      bias: { ...this.bias },
    };

    // 次の tick の推定へ進める
    this.estVelocity = nextVelocity;
    this.estPosition = {
      x: est.x + nextVelocity.x,
      y: est.y + nextVelocity.y,
      z: est.z + nextVelocity.z,
    };
    return result;
  }
}
