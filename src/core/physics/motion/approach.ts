import type { Vector3 } from "@minecraft/server";
import { HOLD_MAX_SPEED, HOLD_POSITION_GAIN, HOLD_VELOCITY_GAIN } from "../tuning.constants";
import type { ApproachContext, ApproachFn } from "./types";
import { add, dot, length, mul, normalize, scale, sub } from "./vec";

/**
 * 到達の仕方（approach）の共通のパターン（コールバックを作る関数）と修飾（コールバックを包む関数）。
 * どれも「制御する軸の、次の tick の速度」を返す。重力の打ち消し・エンジンの逆算はシステムがする。
 *
 * 位置の目標のパターンは、重力を全部打ち消した上で（free0 = 抗力 ⊙ 速度 から）近づける。点保持
 * （calculateHoldImpulse）と同じ考え方。
 */

/** 名前を付ける（Probe・計測で、どのフックのどの動きか分かるように） */
export function named(label: string, fn: (ctx: ApproachContext) => Vector3): ApproachFn {
  const f = ((ctx: ApproachContext) => fn(ctx)) as ApproachFn;
  f.label = label;
  return f;
}

function withLabel(label: string, inner: ApproachFn | undefined, fn: (ctx: ApproachContext) => Vector3): ApproachFn {
  return named(inner?.label ? `${label}(${inner.label})` : label, fn);
}

/** 重力を打ち消した、抗力だけの次の速度 */
function dragOnly(ctx: ApproachContext): Vector3 {
  return mul(ctx.drag, ctx.velocity);
}

function clampLength(v: Vector3, max: number): Vector3 {
  const l = length(v);
  return l > max && l > 0 ? scale(v, max / l) : v;
}

export interface ProportionalOptions {
  /** 位置の誤差 1 ブロックあたり、何ブロック/tick の速度で戻すか（省略時 0.2） */
  gain?: number;
  /** 戻る速度の上限（省略時 0.5） */
  maxSpeed?: number;
  /** 目標速度との差を 1 tick で詰める割合（省略時 0.5） */
  velocityGain?: number;
}

/**
 * 戻る速度 v_des = clamp(gain·誤差, maxSpeed) に、velocityGain の割合で近づく（今の点保持 calculateHoldImpulse と同じ）。
 */
export function proportional(target: Vector3, options: ProportionalOptions = {}): ApproachFn {
  const gain = options.gain ?? HOLD_POSITION_GAIN;
  const maxSpeed = options.maxSpeed ?? HOLD_MAX_SPEED;
  const velocityGain = options.velocityGain ?? HOLD_VELOCITY_GAIN;
  return named("proportional", (ctx) => {
    const desired = clampLength(scale(sub(target, ctx.position), gain), maxSpeed);
    const free = dragOnly(ctx);
    return add(free, scale(sub(desired, free), velocityGain));
  });
}

export interface ArriveOptions {
  /** 減速の上限 (blocks/tick²) */
  maxAccel: number;
  /** 速さの上限（省略時は制限なし） */
  maxSpeed?: number;
  /** 目標速度との差を 1 tick で詰める割合（省略時 1） */
  velocityGain?: number;
}

/** v_des = √(2·maxAccel·距離)（最大の減速でちょうど止まれる速さ）で近づく。行きすぎない */
export function arrive(target: Vector3, options: ArriveOptions): ApproachFn {
  const velocityGain = options.velocityGain ?? 1;
  return named("arrive", (ctx) => {
    const error = sub(target, ctx.position);
    const distance = length(error);
    let speed = Math.sqrt(2 * options.maxAccel * distance);
    if (options.maxSpeed !== undefined) speed = Math.min(speed, options.maxSpeed);
    // 1 tick で行きすぎないように
    speed = Math.min(speed, distance);
    const desired = distance > 0 ? scale(error, speed / distance) : error;
    const free = dragOnly(ctx);
    return add(free, scale(sub(desired, free), velocityGain));
  });
}

export interface SpringOptions {
  /** 固有角振動数 (rad/tick) */
  frequency: number;
  /** 減衰比（1 で臨界減衰。行きすぎない） */
  damping: number;
}

/** 減衰ばね：a = ω²·誤差 − 2ζω·v */
export function spring(target: Vector3, options: SpringOptions): ApproachFn {
  const w = options.frequency;
  const z = options.damping;
  return named("spring", (ctx) => {
    const accel = sub(scale(sub(target, ctx.position), w * w), scale(ctx.velocity, 2 * z * w));
    return add(dragOnly(ctx), accel);
  });
}

/** 残りの誤差 ÷ 残りの tick 数（目標を出し始めてから ticks tick で着く） */
export function timed(target: Vector3, ticks: number): ApproachFn {
  return named("timed", (ctx) => {
    const remaining = Math.max(1, ticks - ctx.ticks);
    return scale(sub(target, ctx.position), 1 / remaining);
  });
}

/** 1 tick で到達（速度 = 誤差） */
export function instant(target: Vector3): ApproachFn {
  return named("instant", (ctx) => sub(target, ctx.position));
}

export interface TrackOptions {
  /** 今の目標との誤差 1 ブロックあたり、何ブロック/tick の速度で詰めるか（省略時 1） */
  gain?: number;
  /** 速さの上限（省略時は制限なし） */
  maxSpeed?: number;
}

/**
 * 動く目標を追う：目標の次の tick の移動量（nextTarget − target）を先読みとして足し、
 * 今の誤差を gain で詰める。v = (nextTarget − target) + gain·(target − 位置)。
 * gain = 1 なら次の tick にちょうど nextTarget に届く速度になる（遅れなし）。
 */
export function track(target: Vector3, nextTarget: Vector3, options: TrackOptions = {}): ApproachFn {
  const gain = options.gain ?? 1;
  const feedforward = sub(nextTarget, target);
  return named("track", (ctx) => {
    const v = add(feedforward, scale(sub(target, ctx.position), gain));
    return options.maxSpeed !== undefined ? clampLength(v, options.maxSpeed) : v;
  });
}

export interface RampVelocityOptions {
  /** 1 tick に変えられる速度の上限（省略時は制限なし） */
  maxAccel?: number;
  /** 0〜1。一次遅れの割合（省略時 1 = 1 tick で） */
  lag?: number;
}

/** 速度の目標 v へ近づく（今の速度から、変える量に上限・一次遅れ） */
export function rampVelocity(v: Vector3, options: RampVelocityOptions = {}): ApproachFn {
  return named("rampVelocity", (ctx) => {
    let delta = scale(sub(v, ctx.velocity), options.lag ?? 1);
    if (options.maxAccel !== undefined) delta = clampLength(delta, options.maxAccel);
    return add(ctx.velocity, delta);
  });
}

// ---- 修飾 ----

export interface LimitOptions {
  /** 返す速度の大きさの上限 */
  maxSpeed?: number;
  /** free からどれだけ変えてよいか（1 tick の加速度の上限） */
  maxAccel?: number;
}

export function limit(fn: ApproachFn, options: LimitOptions): ApproachFn {
  return withLabel("limit", fn, (ctx) => {
    let out = fn(ctx);
    if (options.maxAccel !== undefined) out = add(ctx.free, clampLength(sub(out, ctx.free), options.maxAccel));
    if (options.maxSpeed !== undefined) out = clampLength(out, options.maxSpeed);
    return out;
  });
}

/** free より dir の向きにだけ変える（押す向きだけ。dir と逆向きの変化は捨てる） */
export function oneSided(fn: ApproachFn, dir: Vector3): ApproachFn {
  const d = normalize(dir);
  return withLabel("oneSided", fn, (ctx) => {
    const out = fn(ctx);
    const change = sub(out, ctx.free);
    const along = dot(change, d);
    return along < 0 ? sub(out, scale(d, along)) : out;
  });
}

/**
 * dir の向きには減速しない：今その向きに動いていれば、その向きの速さを free より小さくしない
 * （マグネットの吸着の keepToward と同じ考え方。移すときに HoldController と比べて合わせる）。
 */
export function keepToward(dir: Vector3, fn: ApproachFn): ApproachFn {
  const d = normalize(dir);
  return withLabel("keepToward", fn, (ctx) => {
    const out = fn(ctx);
    if (dot(ctx.velocity, d) <= 0) return out;
    const minAlong = Math.max(0, dot(ctx.free, d));
    const along = dot(out, d);
    return along < minAlong ? add(out, scale(d, minAlong - along)) : out;
  });
}

/** 0〜1 で free と混ぜる（効き始め・効き終わり） */
export function blend(fn: ApproachFn, strength: number): ApproachFn {
  return withLabel("blend", fn, (ctx) => {
    const out = fn(ctx);
    return add(ctx.free, scale(sub(out, ctx.free), strength));
  });
}
