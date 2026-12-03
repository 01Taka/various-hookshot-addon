import type { Vector3 } from "@minecraft/server";
import {
  calculateHoldImpulse,
  DEFAULT_HOLD_CONFIG,
  HoldConfig,
  predictHoldVelocity,
} from "./hold";
import { PlayerMedium } from "./player-physics";

/**
 * 状態を持つ点保持。古い読み取りを予測で置き換えてから calculateHoldImpulse を呼びます。
 *
 * サーバーがクライアントの位置を受け取れなかった tick は、位置がまったく変わらず、
 * 速度も前と同じ値が読めます。そのまま補正すると、すでに加えたのと同じ補正をもう一度かけてしまい、
 * 行きすぎ → 押し戻し → … のばねのような揺れになります。読み取りの遅れが 2 tick 以上続くと増幅します。
 *
 * そこで、前回の推定と、前回加えたインパルスから今の状態を予測し、
 * 読み取りが古いと判定した tick は予測を使います。
 *
 *   予測の速度 = drag·前回の速度 + offset + efficiency·前回のインパルス
 *   予測の位置 = 前回の位置 + 予測の速度
 *
 * 古い読み取りとみなす条件：位置が前回の読み取りとまったく同じで、速度の読み取りは動いている
 * （|v| > STALE_MIN_SPEED）。壁や地面で本当に止まっているときは、速度の読み取りも 0 になるので当てはまりません。
 * 接地中（onGround）は予測しません。サーバーが接地中も速度を 0 以外で報告することがあるためです。
 * それでも予測が外れ続けないよう、連続して予測を使うのは maxPredictTicks tick までにし、
 * 上限に達したら、新しい読み取り（位置が変わった tick）が来るまで予測しません。
 */

export interface HoldControllerConfig extends HoldConfig {
  /** 古い読み取りを予測で置き換える最大の連続 tick 数 */
  maxPredictTicks: number;
}

export const DEFAULT_HOLD_CONTROLLER_CONFIG: HoldControllerConfig = {
  ...DEFAULT_HOLD_CONFIG,
  maxPredictTicks: 5,
};

/** 速度の読み取りがこれより大きいのに位置が変わらなければ、古い読み取りとみなす (blocks/tick) */
const STALE_MIN_SPEED = 0.001;

export interface HoldUpdateParams {
  /** 今 tick 読んだ位置 */
  position: Vector3;
  /** 今 tick 読んだ速度 */
  velocity: Vector3;
  target: Vector3;
  medium: PlayerMedium;
  /** 接地しているか。true の tick は予測しない（省略時 false） */
  onGround?: boolean;
}

export interface HoldUpdateResult {
  /** 今 tick 加えるインパルス */
  impulse: Vector3;
  /** 今 tick の読み取りを古いとみなし、予測を使ったか */
  predicted: boolean;
  /** 制御に使った位置（予測を使ったときは予測の位置） */
  position: Vector3;
  /** 制御に使った速度（予測を使ったときは予測の速度） */
  velocity: Vector3;
}

function sameVector(a: Vector3, b: Vector3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

export class HoldController {
  private readonly config: HoldControllerConfig;
  /** 前回の生の読み取り（古いかどうかの判定に使う） */
  private lastRawPosition: Vector3 | null = null;
  /** 前回、制御に使った状態（予測の出発点） */
  private lastPosition: Vector3 | null = null;
  private lastVelocity: Vector3 | null = null;
  private lastImpulse: Vector3 | null = null;
  private lastMedium: PlayerMedium | null = null;
  private predictRun = 0;

  constructor(config?: Partial<HoldControllerConfig>) {
    this.config = { ...DEFAULT_HOLD_CONTROLLER_CONFIG, ...config };
  }

  /** 保持をやめた・目標から大きく外れたときなど、状態を捨てて読み取りからやり直します。 */
  reset(): void {
    this.lastRawPosition = null;
    this.lastPosition = null;
    this.lastVelocity = null;
    this.lastImpulse = null;
    this.lastMedium = null;
    this.predictRun = 0;
  }

  /** 1 tick 分の読み取りを受け取り、加えるインパルスを返します。毎 tick 1 回呼んでください。 */
  update({
    position,
    velocity,
    target,
    medium,
    onGround = false,
  }: HoldUpdateParams): HoldUpdateResult {
    const stale =
      !onGround &&
      this.lastRawPosition !== null &&
      sameVector(position, this.lastRawPosition) &&
      Math.hypot(velocity.x, velocity.y, velocity.z) > STALE_MIN_SPEED;

    let usePosition = position;
    let useVelocity = velocity;
    let predicted = false;
    if (
      stale &&
      this.predictRun < this.config.maxPredictTicks &&
      this.lastPosition &&
      this.lastVelocity &&
      this.lastImpulse &&
      this.lastMedium
    ) {
      useVelocity = predictHoldVelocity(
        this.lastVelocity,
        this.lastImpulse,
        this.lastMedium,
        this.config,
      );
      usePosition = {
        x: this.lastPosition.x + useVelocity.x,
        y: this.lastPosition.y + useVelocity.y,
        z: this.lastPosition.z + useVelocity.z,
      };
      predicted = true;
      this.predictRun++;
    } else if (!stale) {
      // 新しい読み取りが来たときだけ、連続予測の回数を戻す
      this.predictRun = 0;
    }

    const impulse = calculateHoldImpulse({
      position: usePosition,
      velocity: useVelocity,
      target,
      medium,
      config: this.config,
    });

    this.lastRawPosition = { ...position };
    this.lastPosition = usePosition;
    this.lastVelocity = useVelocity;
    this.lastImpulse = impulse;
    this.lastMedium = medium;

    return { impulse, predicted, position: usePosition, velocity: useVelocity };
  }
}
