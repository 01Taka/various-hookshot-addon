import { Player, Vector3 } from "@minecraft/server";

/**
 * 物理の順序（移動 → 抵抗 か、抵抗 → 移動 か）を実機で確かめるための一時的なデバッグ表示。
 *
 * 毎tick、前の tick からの位置の変化（Δ）を、
 * - 前の tick に与えた速度（読み取った速度 ＋ インパルス）
 * - 今の tick に読み取った速度（エンジンが重力・空気抵抗をかけた後）
 * と比べ、一定 tick ごとに平均と比をチャットへ表示する。
 * Δ が「与えた速度」に近ければ「移動 → 抵抗」、「読み取った速度」に近ければ「抵抗 → 移動」の順。
 */

interface CyclonePhysicsSample {
  lastPos?: Vector3;
  lastApplied?: Vector3;
  ticks: number;
  sumMoveH: number;
  sumAppliedH: number;
  sumReadH: number;
  sumMoveY: number;
  sumAppliedY: number;
  sumReadY: number;
}

const samples = new Map<string, CyclonePhysicsSample>();

/** 比較に使う最低の速さ（これより遅い tick は誤差が大きいので数えない） */
const MIN_SPEED = 0.1;

function emptySample(): CyclonePhysicsSample {
  return {
    ticks: 0,
    sumMoveH: 0,
    sumAppliedH: 0,
    sumReadH: 0,
    sumMoveY: 0,
    sumAppliedY: 0,
    sumReadY: 0,
  };
}

function horizontal(v: Vector3): number {
  return Math.hypot(v.x, v.z);
}

function fmt(n: number): string {
  return n.toFixed(3);
}

function ratio(a: number, b: number): string {
  return Math.abs(b) > 1e-6 ? (a / b).toFixed(2) : "-";
}

/**
 * tick の最初（状態更新の前）に呼び、前の tick からの位置の変化を集計します。
 * 接続直後（ticksActive が 1 以下）は前回の記録を捨てて測り直す。
 */
export function sampleCyclonePhysics(
  player: Player,
  ticksActive: number,
  intervalTicks: number,
): void {
  const pos = player.location;
  let sample = samples.get(player.id);
  if (!sample || ticksActive <= 1) {
    sample = emptySample();
    samples.set(player.id, sample);
  }

  const read = player.getVelocity();
  if (sample.lastPos && sample.lastApplied) {
    const move: Vector3 = {
      x: pos.x - sample.lastPos.x,
      y: pos.y - sample.lastPos.y,
      z: pos.z - sample.lastPos.z,
    };
    const applied = sample.lastApplied;
    if (horizontal(applied) >= MIN_SPEED || Math.abs(applied.y) >= MIN_SPEED) {
      sample.ticks += 1;
      sample.sumMoveH += horizontal(move);
      sample.sumAppliedH += horizontal(applied);
      sample.sumReadH += horizontal(read);
      sample.sumMoveY += move.y;
      sample.sumAppliedY += applied.y;
      sample.sumReadY += read.y;
    }
  }
  sample.lastPos = { x: pos.x, y: pos.y, z: pos.z };

  if (sample.ticks >= intervalTicks) {
    const n = sample.ticks;
    const moveH = sample.sumMoveH / n;
    const appliedH = sample.sumAppliedH / n;
    const readH = sample.sumReadH / n;
    const moveY = sample.sumMoveY / n;
    const appliedY = sample.sumAppliedY / n;
    const readY = sample.sumReadY / n;
    const verdict =
      Math.abs(moveH / Math.max(1e-6, appliedH) - 1) <
      Math.abs(moveH / Math.max(1e-6, readH) - 1)
        ? "§a移動→抵抗"
        : "§e抵抗→移動";
    try {
      player.sendMessage(
        `§7[CY物理] 水平 Δ${fmt(moveH)} 与${fmt(appliedH)}(${ratio(moveH, appliedH)}) 読${fmt(readH)}(${ratio(moveH, readH)})` +
          ` §7| 上下 Δ${fmt(moveY)} 与${fmt(appliedY)}(${ratio(moveY, appliedY)}) 読${fmt(readY)}(${ratio(moveY, readY)})` +
          ` §7| ${verdict}`,
      );
    } catch {}
    const keepPos = sample.lastPos;
    const keepApplied = sample.lastApplied;
    sample = emptySample();
    sample.lastPos = keepPos;
    sample.lastApplied = keepApplied;
    samples.set(player.id, sample);
  }
}

/**
 * インパルスを計算した直後に呼び、この tick に与える速度（読み取った速度 ＋ インパルス）を記録します。
 */
export function recordCycloneApplied(
  player: Player,
  readVelocity: Vector3,
  impulse: Vector3,
): void {
  const sample = samples.get(player.id);
  if (!sample) return;
  sample.lastApplied = {
    x: readVelocity.x + impulse.x,
    y: readVelocity.y + impulse.y,
    z: readVelocity.z + impulse.z,
  };
}

// ---------------------------------------------------------------------------
// 大砲化までの時間の計測（一時的なデバッグ）
// ---------------------------------------------------------------------------

/**
 * Shift+Jump を押し続けた場合の、大砲化までの予測と実際のずれを確かめるための一時的なデバッグ表示。
 *
 * 旋回中に Shift+Jump が押されていて、目標半径が「目 × 開始倍率」以内になった tick から計測を始め、
 * そのまま押し続けた場合に何 tick で大砲化するかを、stepCycloneState と同じ順序で予測する
 * （Jump で目標半径を絞る → 目の判定 → 実際の半径がバネで目標へ近づく）。
 * 実際に大砲化したら、予測とのずれ・目標半径と実際の半径が目に届いた tick・
 * Jump を押しているのに半径が縮まなかった tick 数（壁との接触など）をチャットへ表示する。
 */

export interface CycloneTimingParams {
  shrinkRatio: number;
  minRadius: number;
  eyeEntryTolerance: number;
  radiusSpring: number;
  maxRadialSpeed: number;
}

interface CannonTimingSample {
  startTick: number;
  predictedTicks: number;
  startTargetRadius: number;
  startPerpDist: number;
  eyeRadius: number;
  targetReachedTick?: number;
  perpReachedTick?: number;
  stalledJumpTicks: number;
}

const cannonTimings = new Map<string, CannonTimingSample>();

/** 予測を打ち切る最大 tick 数 */
const MAX_PREDICT_TICKS = 400;

/**
 * Shift+Jump を押し続けた場合に、何 tick 目に大砲化するかを予測します（この tick を 1 tick 目とする）。
 */
export function predictCannonTicks(
  targetRadius: number,
  perpDist: number,
  eyeRadius: number,
  params: CycloneTimingParams,
): number {
  let R = targetRadius;
  let r = perpDist;
  for (let k = 1; k <= MAX_PREDICT_TICKS; k++) {
    R = Math.max(params.minRadius, R * (1 - params.shrinkRatio));
    if (R <= eyeRadius && r <= eyeRadius * params.eyeEntryTolerance) return k;
    const spring = Math.max(
      -params.maxRadialSpeed,
      Math.min(params.maxRadialSpeed, (R - r) * params.radiusSpring),
    );
    r = Math.max(0, r + spring);
  }
  return MAX_PREDICT_TICKS;
}

function sendTiming(player: Player, message: string): void {
  try {
    player.sendMessage(message);
  } catch {}
}

/**
 * 状態更新の前に呼び、計測の開始・継続・中断を判定します。
 */
export function updateCannonTiming(
  player: Player,
  currentTick: number,
  isSwirling: boolean,
  input: { jump: boolean; sneak: boolean },
  targetRadius: number,
  perpDist: number,
  eyeRadius: number,
  triggerRatio: number,
  params: CycloneTimingParams,
): void {
  const sample = cannonTimings.get(player.id);
  const holdingBoth = input.jump && input.sneak;

  if (sample) {
    if (!isSwirling || !holdingBoth) {
      sendTiming(
        player,
        `§7[CY発射] 計測中断（${currentTick - sample.startTick} tick 経過、${
          isSwirling ? "Shift+Jump が途切れた" : "旋回が終わった"
        }）`,
      );
      cannonTimings.delete(player.id);
    }
    return;
  }

  if (
    isSwirling &&
    holdingBoth &&
    targetRadius <= eyeRadius * triggerRatio
  ) {
    cannonTimings.set(player.id, {
      startTick: currentTick,
      predictedTicks: predictCannonTicks(targetRadius, perpDist, eyeRadius, params),
      startTargetRadius: targetRadius,
      startPerpDist: perpDist,
      eyeRadius,
      stalledJumpTicks: 0,
    });
  }
}

/**
 * 状態更新の後に呼び、目標半径・実際の半径が目に届いた tick と、Jump を押しているのに縮まなかった tick を記録します。
 */
export function trackCannonTiming(
  player: Player,
  currentTick: number,
  jumpHeld: boolean,
  targetBefore: number,
  targetAfter: number,
  perpDist: number,
  minRadius: number,
  eyeEntryTolerance: number,
): void {
  const sample = cannonTimings.get(player.id);
  if (!sample) return;
  if (jumpHeld && targetAfter >= targetBefore && targetBefore > minRadius) {
    sample.stalledJumpTicks += 1;
  }
  if (sample.targetReachedTick === undefined && targetAfter <= sample.eyeRadius) {
    sample.targetReachedTick = currentTick;
  }
  if (
    sample.perpReachedTick === undefined &&
    perpDist <= sample.eyeRadius * eyeEntryTolerance
  ) {
    sample.perpReachedTick = currentTick;
  }
}

/**
 * 大砲化以外で解除された時に呼び、計測を捨てます。
 */
export function clearCannonTiming(player: Player): void {
  cannonTimings.delete(player.id);
}

/**
 * 大砲化した tick に呼び、予測とのずれをチャットへ表示します。
 */
export function reportCannonFire(player: Player, currentTick: number): void {
  const sample = cannonTimings.get(player.id);
  if (!sample) return;
  cannonTimings.delete(player.id);

  const actual = currentTick - sample.startTick + 1;
  const lag = actual - sample.predictedTicks;
  const at = (tick?: number) =>
    tick === undefined ? "-" : `${tick - sample.startTick + 1}`;
  const lagColor = lag <= 1 ? "§a" : lag <= 5 ? "§e" : "§c";
  sendTiming(
    player,
    `§7[CY発射] 予測 ${sample.predictedTicks} tick / 実際 ${actual} tick / ずれ ${lagColor}${lag >= 0 ? "+" : ""}${lag} tick（${(lag / 20).toFixed(2)} 秒）` +
      `§7 | 目 ${sample.eyeRadius.toFixed(2)} 開始時 目標 ${sample.startTargetRadius.toFixed(2)} 実際 ${sample.startPerpDist.toFixed(2)}` +
      ` | 目標が目に到達 ${at(sample.targetReachedTick)} / 実際の半径が到達 ${at(sample.perpReachedTick)}` +
      ` | Jump 中に縮まなかった ${sample.stalledJumpTicks} tick`,
  );
}
