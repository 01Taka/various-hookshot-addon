import type { Vector3 } from "@minecraft/server";
import {
  calculateHoldImpulse,
  DEFAULT_HOLD_CONFIG,
  HoldConfig,
  predictHoldVelocity,
} from "./hold";
import { STALE_READING_MIN_SPEED as STALE_MIN_SPEED } from "../../../core/physics/correction.constants";
import { PlayerMedium } from "../../../core/physics/player-physics";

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
 * 接地中（onGround）は、縦の軸を判定と予測から外し、水平の軸だけで判定します。サーバーが接地中も
 * 縦の速度を 0 以外で報告することがあるためです（以前は接地中は予測しなかったが、地面で古い読み取りが来たとき
 * 同じ打ち消しを 2 回かけて、吸着が 2 m ほど飛ばされた）。
 * それでも予測が外れ続けないよう、連続して予測を使うのは maxPredictTicks tick までにし、
 * 上限に達したら、新しい読み取り（位置が変わった tick）が来るまで予測しません。
 *
 * 大きくなっていく揺れのガード：読み取りが遅れ続けると、補正が行きすぎ → 戻りすぎ…と、揺れが半周期ごとに
 * 大きくなる（正のループ）。制御に使う縦の速度の向きが変わるたびに、終わった半周期の山（|v| の最大）を
 * 前の山と比べ、guardGrowth 倍以上に育つことが guardGrowthCount 回続いたら（山が guardMinPeak 以上のときだけ）、
 * velocityGain・positionGain を guardGainScale 倍に下げる。縦の速度が guardMinPeak 以下の状態が
 * guardHoldTicks 続いたら戻す。
 * ゆっくり育つ揺れ（読み取りが常に 2 tick 遅れるときなど）のために、|v| が guardSpeed を超えたまま
 * 直近 guardWindow tick に guardFlips 回以上向きが変わったときも、同じようにゲインを下げる。
 * ラグで起きるインパルスのずれ（±0.04 前後の H6 のずれ）は、続けて大きくなっていかないので反応しない。
 * （向きの変わる回数だけで判定する版は、速く育つ揺れでは気づいたときに数 m になっていた。
 * ゲインをさらに下げていく版は、止まる位置のずれが大きくなり、かえって揺れが長引いた）
 *
 * 届かない目標（contactError）：目標をブロックの中に置くと、面に垂直な軸は位置の誤差に比例した速さで
 * 面へ押し続ける（どの面かを指定しなくても押し付けになる）。誤差が contactError より大きく、位置が
 * 変わらず、速度の読み取りもほぼ 0 の軸を、面に当たっているとみなし、古い読み取りの判定と予測から外す
 * （速度が残っていれば、面ではなく古い読み取りとして扱う）。
 * （以前は軸ごとに一定の速さで押し付ける press もあったが、目標をブロックの中に置くほうが天井で揺れが
 * 小さかったので削除した）
 *
 * 水平の抗力：接地中は地面の摩擦（groundHorizontalDrag）、それ以外は空中のもので計算する。
 * ただし brake の tick は、接地の読み取りにかかわらず地面の摩擦で計算する。実際の摩擦は動いた後に地面に
 * いるかで決まるらしく、地面と空中が入れ替わる tick は読み取りと外れる。地面の摩擦で打ち消せば、外れても
 * 速度が 36% 残って同じ向きへ進むだけで、逆向きに弾かれない（空中の摩擦で打ち消して実際は地面だと、
 * 36% 逆向きに戻される。以前の空中だけのモデルでは、地面で 55% 逆向きに弾かれ、数 m 飛ばされた）。
 */

export interface HoldControllerConfig extends HoldConfig {
  /** 古い読み取りを予測で置き換える最大の連続 tick 数 */
  maxPredictTicks: number;
  /** 揺れの山として数える |v| の下限。また、これ以下が続いたらゲインを戻す (blocks/tick) */
  guardMinPeak: number;
  /** 山が前の山のこの倍以上なら「育った」とみなす */
  guardGrowth: number;
  /** 育った山がこの回数続いたら、ゲインを下げる */
  guardGrowthCount: number;
  /** 大きな揺れとして数える |v| (blocks/tick) */
  guardSpeed: number;
  /** 大きな揺れの向きの変わる回数を数える直近の tick 数 */
  guardWindow: number;
  /** 大きな揺れの向きがこの回数以上変わったら、ゲインを下げる */
  guardFlips: number;
  /** ゲインを下げるときの倍率 */
  guardGainScale: number;
  /** 縦の速度が guardMinPeak 以下の状態がこの tick 数続いたら、ゲインを戻す */
  guardHoldTicks: number;
}

export const DEFAULT_HOLD_CONTROLLER_CONFIG: HoldControllerConfig = {
  ...DEFAULT_HOLD_CONFIG,
  maxPredictTicks: 5,
  guardMinPeak: 0.03,
  guardGrowth: 1.5,
  guardGrowthCount: 2,
  guardSpeed: 0.1,
  guardWindow: 30,
  guardFlips: 3,
  guardGainScale: 0.5,
  guardHoldTicks: 60,
};

export interface HoldUpdateParams {
  /** 今 tick 読んだ位置 */
  position: Vector3;
  /** 今 tick 読んだ速度 */
  velocity: Vector3;
  target: Vector3;
  medium: PlayerMedium;
  /** 接地しているか。水平の抗力を地面のものにし、古い読み取りは水平の軸だけで判定する（省略時 false） */
  onGround?: boolean;
  /**
   * true の tick だけ、位置を見ずに速度を 0 に合わせる（velocityGain 1・positionGain 0。水平は地面の摩擦で計算）。
   * 速い動きから保持に入る最初の 1 tick に使う（毎 tick 使うと、古い読み取りで同じ打ち消しを
   * 繰り返すので使わない）。加えたインパルスは記録されるので、次の tick の予測にも反映される。
   */
  brake?: boolean;
  /**
   * 面がある向き（軸に沿った単位ベクトル）。この向きへ進んでいる軸は減速しない（brake の tick も含む）。
   * 面にぶつけて止めてもらう。面にぶつかるのと同じ tick に減速のインパルスを加えると、面で止まった後に
   * その分だけが残り、面から弾き返される（ゲーム内で、面へ 1 blocks/tick 以上で入ると 1.5〜3 m）ため。
   * 面へ向かって加速する分（押し付け）はそのまま加える。
   */
  keepToward?: Vector3;
  /**
   * 目標が面の向こう（ブロックの中など）にあって届かない軸を見つけるための、位置の誤差のしきい値 (blocks)。
   * 目標との差がこれより大きく、位置が前の tick とまったく同じで、速度の読み取りもほぼ 0 の軸は
   * 「面に当たっている」とみなし、古い読み取りの判定と予測から外す（省略時は見つけない）。
   */
  contactError?: number;
}

export interface HoldUpdateResult {
  /** 今 tick 加えるインパルス */
  impulse: Vector3;
  /** 今 tick の読み取りを古いとみなし、予測を使ったか */
  predicted: boolean;
  /** 大きな揺れとみなしてゲインを下げたか */
  guarded: boolean;
  /** contactError で、面に当たっている軸を見つけたか */
  contact: boolean;
  /** 制御に使った位置（予測を使ったときは予測の位置） */
  position: Vector3;
  /** 制御に使った速度（予測を使ったときは予測の速度） */
  velocity: Vector3;
}

/** 面に当たっている軸（届かない目標の軸）。古い読み取りの判定と予測から外す */
interface ContactAxes {
  x: boolean;
  y: boolean;
  z: boolean;
}

/** 面に当たっていない軸だけで、位置が同じか */
function sameFreeAxes(a: Vector3, b: Vector3, contact: ContactAxes): boolean {
  return (
    (contact.x || a.x === b.x) &&
    (contact.y || a.y === b.y) &&
    (contact.z || a.z === b.z)
  );
}

/** 面に当たっていない軸だけの速さ */
function freeSpeed(v: Vector3, contact: ContactAxes): number {
  return Math.hypot(
    contact.x ? 0 : v.x,
    contact.y ? 0 : v.y,
    contact.z ? 0 : v.z,
  );
}

/** 面に当たっている軸だけ、読み取りの値に戻す */
function keepContactAxes(
  used: Vector3,
  raw: Vector3,
  contact: ContactAxes,
): Vector3 {
  return {
    x: contact.x ? raw.x : used.x,
    y: contact.y ? raw.y : used.y,
    z: contact.z ? raw.z : used.z,
  };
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
  /** 前回のインパルスを地面の摩擦で計算したか（予測も同じモデルで行う） */
  private lastGroundModel = false;
  private predictRun = 0;
  /** 揺れのガード：今の半周期の向きと山、前の山、育った山が続いた回数、ゲインを下げたままにする残り tick */
  private guardSign = 0;
  private guardPeak = 0;
  private guardPrevPeak = 0;
  private guardGrowths = 0;
  private guardRemaining = 0;
  /** 大きな揺れ：最後に guardSpeed を超えた向きと、向きが変わった tick の記録 */
  private bigSign = 0;
  private bigFlips: boolean[] = [];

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
    this.lastGroundModel = false;
    this.predictRun = 0;
    this.guardSign = 0;
    this.guardPeak = 0;
    this.guardPrevPeak = 0;
    this.guardGrowths = 0;
    this.guardRemaining = 0;
    this.bigSign = 0;
    this.bigFlips = [];
  }

  /** 縦の速度の揺れが半周期ごとに大きくなっていたら、しばらくゲインを下げる */
  private updateGuard(vy: number): boolean {
    const c = this.config;
    const speed = Math.abs(vy);
    const sign = Math.sign(vy);
    if (sign !== 0 && this.guardSign !== 0 && sign !== this.guardSign) {
      // 半周期が終わった：山を前の山と比べる
      const grew =
        this.guardPeak >= c.guardMinPeak &&
        this.guardPrevPeak > 0 &&
        this.guardPeak >= c.guardGrowth * this.guardPrevPeak;
      this.guardGrowths = grew ? this.guardGrowths + 1 : 0;
      this.guardPrevPeak = this.guardPeak;
      this.guardPeak = speed;
      if (this.guardGrowths >= c.guardGrowthCount) {
        this.guardRemaining = c.guardHoldTicks;
        this.guardGrowths = 0;
      }
    } else {
      this.guardPeak = Math.max(this.guardPeak, speed);
    }
    if (sign !== 0) this.guardSign = sign;

    // ゆっくり育つ揺れ：大きな速度のまま何度も向きが変わる
    let bigFlip = false;
    if (speed > c.guardSpeed) {
      bigFlip = this.bigSign !== 0 && sign !== this.bigSign;
      this.bigSign = sign;
    }
    this.bigFlips.push(bigFlip);
    if (this.bigFlips.length > c.guardWindow) this.bigFlips.shift();
    if (bigFlip && this.bigFlips.filter((f) => f).length >= c.guardFlips) {
      this.guardRemaining = c.guardHoldTicks;
    }

    if (this.guardRemaining > 0) {
      // 速度が小さい状態が続くまで戻さない
      if (speed > c.guardMinPeak) this.guardRemaining = c.guardHoldTicks;
      else this.guardRemaining--;
    }
    return this.guardRemaining > 0;
  }

  /** 1 tick 分の読み取りを受け取り、加えるインパルスを返します。毎 tick 1 回呼んでください。 */
  update({
    position,
    velocity,
    target,
    medium,
    onGround = false,
    brake = false,
    keepToward,
    contactError,
  }: HoldUpdateParams): HoldUpdateResult {
    const last = this.lastRawPosition;
    // 面に当たっている軸は、位置が変わらず、速度の読み取りもほぼ 0（衝突で消える）。
    // 速度が残っていれば、面ではなく古い読み取りとみなす（面から離れた所で古い読み取りが来たとき、
    // 面に当たっていると間違えて、同じ打ち消しを繰り返さないため）。
    const touching = (axis: "x" | "y" | "z") =>
      last !== null &&
      position[axis] === last[axis] &&
      Math.abs(velocity[axis]) <= STALE_MIN_SPEED;
    const unreachable = (axis: "x" | "y" | "z") =>
      contactError !== undefined &&
      Math.abs(target[axis] - position[axis]) > contactError;
    const contact: ContactAxes = {
      x: touching("x") && unreachable("x"),
      y: touching("y") && unreachable("y"),
      z: touching("z") && unreachable("z"),
    };
    // 接地中は縦の軸を、面に当たっている軸と同じく判定と予測から外す
    const excluded: ContactAxes = onGround ? { ...contact, y: true } : contact;
    const stale =
      last !== null &&
      sameFreeAxes(position, last, excluded) &&
      freeSpeed(velocity, excluded) > STALE_MIN_SPEED;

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
      const predictedVelocity = predictHoldVelocity(
        this.lastVelocity,
        this.lastImpulse,
        this.lastMedium,
        this.config,
        this.lastGroundModel,
      );
      useVelocity = keepContactAxes(predictedVelocity, velocity, excluded);
      usePosition = keepContactAxes(
        {
          x: this.lastPosition.x + useVelocity.x,
          y: this.lastPosition.y + useVelocity.y,
          z: this.lastPosition.z + useVelocity.z,
        },
        position,
        excluded,
      );
      predicted = true;
      this.predictRun++;
    } else if (!stale) {
      // 新しい読み取りが来たときだけ、連続予測の回数を戻す
      this.predictRun = 0;
    }

    const guarded = this.updateGuard(useVelocity.y);
    const config = brake
      ? { ...this.config, velocityGain: 1, positionGain: 0 }
      : guarded
      ? {
          ...this.config,
          velocityGain: this.config.velocityGain * this.config.guardGainScale,
          positionGain: this.config.positionGain * this.config.guardGainScale,
        }
      : this.config;
    // brake の tick は、接地の読み取りが外れても逆向きに弾かないよう、地面の摩擦で計算する
    const groundModel = brake || onGround;
    let impulse = calculateHoldImpulse({
      position: usePosition,
      velocity: useVelocity,
      target,
      medium,
      onGround: groundModel,
      config,
    });
    if (keepToward) {
      // 面へ進んでいる軸は減速しない：何もしないとき（重力の打ち消しだけ）より面と反対向きのインパルスにしない
      const free = calculateHoldImpulse({
        position: usePosition,
        velocity: useVelocity,
        target,
        medium,
        onGround: groundModel,
        config: { ...this.config, velocityGain: 0, positionGain: 0 },
      });
      const keep = (axis: "x" | "y" | "z") => {
        const dir = keepToward[axis];
        if (dir === 0 || useVelocity[axis] * dir <= 0) return impulse[axis];
        return dir > 0 ? Math.max(impulse[axis], free[axis]) : Math.min(impulse[axis], free[axis]);
      };
      impulse = { x: keep("x"), y: keep("y"), z: keep("z") };
    }

    this.lastRawPosition = { ...position };
    this.lastPosition = usePosition;
    this.lastVelocity = useVelocity;
    this.lastImpulse = impulse;
    this.lastMedium = medium;
    this.lastGroundModel = groundModel;

    return {
      impulse,
      predicted,
      guarded,
      contact: contact.x || contact.y || contact.z,
      position: usePosition,
      velocity: useVelocity,
    };
  }
}
