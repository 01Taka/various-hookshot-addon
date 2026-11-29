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
