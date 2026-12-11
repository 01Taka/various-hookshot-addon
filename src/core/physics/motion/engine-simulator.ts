import type { Vector3 } from "@minecraft/server";
import { HORIZONTAL_CONSECUTIVE_LOSS, VERTICAL_CONSECUTIVE_LOSS, WATER_CONSECUTIVE_GAIN } from "../correction.constants";
import { elytraOverridesForMedium, predictElytraStepWithImpulse } from "../glide-physics";
import { hasLevitation, hasVerticalConsecutiveLoss } from "../player-axis-model";
import { getPlayerStep, PlayerMedium } from "../player-physics";
import type { RawReading } from "./predict";
import { add } from "./vec";

/**
 * エンジンのシミュレーター（試験の道具。純粋。@minecraft/server を読み込まない）。
 *
 * 計測したプレイヤーの物理（player-physics.ts の getPlayerStep。媒質ごとの抗力・重力・インパルスの効き・
 * はしごの落下の上限）で、1 tick ずつ動かす。ゲーム内で見えた性質も真似できる：
 * - 続けて加えたときの損失：前の tick にもその軸へインパルスを加えていたら、インパルスが consecutiveLoss だけ
 *   弱くなる（計測：空中の縦で約 0.003・水平で約 0.0023。間をあけて加えると失われない）
 * - 古い読み取り：stale(tick) が true の tick は、前の読み取り（位置・速度）をそのまま返す。staleModel が "skip" なら、
 *   その tick は物理を進めず、加えたインパルスは次に進める tick にまとめて効く（"show" なら物理は進む）
 * - 乱れ：disturbance(tick) を速度に足す
 * - 床：floorY より下に行かない（着いたら縦の速度 0、接地）
 *
 * 計測で定数が変わったら、player-physics.ts を直す（シミュレーターも同じ値を使う）。
 */

export interface EngineSimulatorOptions {
  position?: Vector3;
  velocity?: Vector3;
  medium?: PlayerMedium;
  /** 続けて加えたときに失われる量（軸ごと。省略時 縦 0.0032・水平 0.0023。水平は空中だけ） */
  consecutiveLoss?: Vector3;
  stale?: (tick: number) => boolean;
  /** 古い読み取りの tick に物理を進めるか（"show"、既定）、進めないか（"skip"） */
  staleModel?: "skip" | "show";
  disturbance?: (tick: number) => Vector3 | null;
  floorY?: number;
}

export class EngineSimulator {
  position: Vector3;
  velocity: Vector3;
  medium: PlayerMedium;
  onGround = false;
  tick = 0;
  private lastImpulse: Vector3 = { x: 0, y: 0, z: 0 };
  /** "skip" の古い読み取りの tick に加えられ、まだ効いていないインパルス */
  private pending: Vector3 = { x: 0, y: 0, z: 0 };
  private lastReading: RawReading | null = null;
  private readonly options: EngineSimulatorOptions;

  constructor(options: EngineSimulatorOptions = {}) {
    this.options = options;
    this.position = { ...(options.position ?? { x: 0, y: 0, z: 0 }) };
    this.velocity = { ...(options.velocity ?? { x: 0, y: 0, z: 0 }) };
    this.medium = options.medium ?? { inWater: false, slowFalling: false };
    this.updateGround();
  }

  /** この tick の読み取り（古い読み取りの tick は前と同じ値） */
  read(): RawReading {
    if (this.lastReading && this.options.stale?.(this.tick)) {
      return { location: { ...this.lastReading.location }, velocity: { ...this.lastReading.velocity }, onGround: this.lastReading.onGround };
    }
    this.lastReading = { location: { ...this.position }, velocity: { ...this.velocity }, onGround: this.onGround };
    return { location: { ...this.position }, velocity: { ...this.velocity }, onGround: this.onGround };
  }

  /** インパルスを加えて 1 tick 進める */
  step(applied: Vector3): void {
    if (this.options.staleModel === "skip" && this.lastReading && this.options.stale?.(this.tick)) {
      this.pending = add(this.pending, applied);
      this.tick++;
      return;
    }
    const impulse = add(applied, this.pending);
    this.pending = { x: 0, y: 0, z: 0 };
    let next: Vector3;
    if (this.medium.gliding && !this.medium.inWater && !this.medium.surrounding) {
      next = predictElytraStepWithImpulse(
        this.velocity,
        impulse,
        this.medium.gliding.pitch,
        this.medium.gliding.yaw,
        elytraOverridesForMedium(this.medium),
      );
    } else {
      const { horizontal: h, vertical: v } = getPlayerStep(this.medium, this.velocity.y, this.onGround);
      const airH = !this.medium.inWater && !this.medium.surrounding && !hasLevitation(this.medium) && !this.onGround;
      // 縦の損失は、solver の補正と同じ媒質（空中・はしごで、低速落下・浮遊・滑空なし）だけで起きるとする
      const airV = hasVerticalConsecutiveLoss(this.medium);
      const h0 = airH ? HORIZONTAL_CONSECUTIVE_LOSS : 0;
      // 水中は損失ではなく強くなる（負の損失）
      const water = this.medium.inWater && !this.onGround;
      const loss =
        this.options.consecutiveLoss ??
        (water
          ? { x: -WATER_CONSECUTIVE_GAIN, y: -WATER_CONSECUTIVE_GAIN, z: -WATER_CONSECUTIVE_GAIN }
          : { x: h0, y: airV ? VERTICAL_CONSECUTIVE_LOSS : 0, z: h0 });
      const effective = (axis: "x" | "y" | "z") => {
        const i = impulse[axis];
        if (i === 0 || this.lastImpulse[axis] === 0) return i;
        const l = loss[axis];
        // 縦（水中以外）：前の tick に加えた向きに逆らう
        if (axis === "y" && !water) return i - Math.sign(this.lastImpulse.y) * l;
        return Math.abs(i) <= l ? 0 : i - Math.sign(i) * l;
      };
      next = {
        x: h.drag * this.velocity.x + h.offset + h.efficiency * effective("x"),
        y: v.drag * this.velocity.y + v.offset + v.efficiency * effective("y"),
        z: h.drag * this.velocity.z + h.offset + h.efficiency * effective("z"),
      };
      if (v.minVelocity !== undefined) next.y = Math.max(v.minVelocity, next.y);
    }
    const kick = this.options.disturbance?.(this.tick);
    if (kick) next = add(next, kick);
    this.lastImpulse = { ...impulse };
    this.velocity = next;
    this.position = add(this.position, next);
    this.updateGround();
    this.tick++;
  }

  private updateGround(): void {
    const floor = this.options.floorY;
    if (floor !== undefined && this.position.y <= floor) {
      this.position = { ...this.position, y: floor };
      if (this.velocity.y < 0) this.velocity = { ...this.velocity, y: 0 };
      this.onGround = true;
    } else {
      this.onGround = false;
    }
  }
}
