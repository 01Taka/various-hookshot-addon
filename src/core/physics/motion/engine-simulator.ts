import type { Vector3 } from "@minecraft/server";
import { elytraOverridesForMedium, predictElytraStepWithImpulse } from "../glide-physics";
import { type ConsecutiveLoss, getPlayerStep, type PlayerMedium } from "../player-physics";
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
  /**
   * 続けて加えたときに失われる量の上書き（軸ごと。正：縦は前の向きに逆らう・水平は弱くなる、負：強くなる、0：なし）。
   * 省略時は getPlayerStep の consecutiveLoss（媒質ごとの計測値。solver の補正と同じ）
   */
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
      // 続けて加えたときのずれは、solver の補正と同じ getPlayerStep の consecutiveLoss から起こす（条件を別に書かない）
      const override = this.options.consecutiveLoss;
      const lossFor = (axis: "x" | "y" | "z"): ConsecutiveLoss | undefined => {
        if (!override) return axis === "y" ? v.consecutiveLoss : h.consecutiveLoss;
        const l = override[axis];
        if (l === 0) return undefined;
        if (l < 0) return { kind: "strengthen", amount: -l };
        return { kind: axis === "y" ? "opposePrevious" : "weaken", amount: l };
      };
      const effective = (axis: "x" | "y" | "z") => {
        const i = impulse[axis];
        if (i === 0 || this.lastImpulse[axis] === 0) return i;
        const loss = lossFor(axis);
        if (!loss) return i;
        switch (loss.kind) {
          case "opposePrevious":
            return i - Math.sign(this.lastImpulse[axis]) * loss.amount;
          case "weaken":
            return Math.abs(i) <= loss.amount ? 0 : i - Math.sign(i) * loss.amount;
          case "strengthen":
            return i + Math.sign(i) * loss.amount;
        }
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
