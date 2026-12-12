import type { Vector3 } from "@minecraft/server";
import type { PlayerMedium } from "../player-physics";
import { nextPredictState, predictReading, RawReading, MotionPredictState } from "./predict";
import { getMotionSituation } from "./resolve";
import { chooseTarget, solveMotion } from "./solver";
import {
  CollectedRequests,
  emptyRequests,
  LagLevel,
  MotionOutput,
  MotionOwner,
  MotionSituation,
  MotionOwnerResult,
  MotionSnapshot,
  MotionSolveOptions,
  MotionSolveResult,
} from "./types";
import { STALE_SKIP_WEIGHT } from "../correction.constants";
import { add, length, scale, sub, ZERO } from "./vec";

/**
 * MotionSystem の中身（純粋。@minecraft/server を読み込まない）。プレイヤーの読み取りとインパルスの付与は
 * 外（motion-system.ts、または EngineSimulator）がする。
 *
 * - 機能は register で contribute を登録する。毎 tick、order の小さい順（同じなら登録した順）に呼ぶ。
 * - 要求はすべて毎 tick 出し直す。「後から来たもの」は、その tick に後で出した要求。
 * - 重力は、owner ごとに続けて出し始めた tick（since）を覚え、一番新しく出し始めたものが効く。
 * - 目標の ticks・state は、同じ owner が続けて目標を出している間だけ持ち越す。
 * - 要求の結果（目標が効いたか・到達・張力・上書き）は、次の tick の snapshot.last で返す。
 */

export interface ContributeSnapshot extends MotionSnapshot {
  /** 前の tick の、この owner の結果 */
  last: MotionOwnerResult;
}

export interface MotionContributor<P> {
  /** 呼ぶ順番（小さい順。同じなら登録した順） */
  order: number;
  contribute(player: P, snapshot: ContributeSnapshot, out: MotionOutput): void;
}

interface Registered<P> {
  owner: MotionOwner;
  contributor: MotionContributor<P>;
  index: number;
}

interface PlayerState {
  predict: MotionPredictState | null;
  /** 読み取りを作った tick にクライアントが使ったインパルス */
  lastImpulse: Vector3;
  /** 前の新しい読み取りの後に加えた（まだクライアントで効いていないかもしれない）インパルス */
  queued: Vector3;
  gravityDirectionSince: Map<MotionOwner, number>;
  gravitySince: Map<MotionOwner, number>;
  targets: Map<MotionOwner, { ticks: number; state: Record<string, unknown> }>;
  arrival: Map<MotionOwner, number>;
  results: Map<MotionOwner, MotionOwnerResult>;
  staleHistory: boolean[];
  lagLevel: LagLevel;
  /** contributor が指定した古い読み取りの見方の重み（未指定なら null で既定値） */
  staleSkipWeight: number | null;
}

export interface MotionTickResult {
  /** 加えるインパルス（intervened が false なら加えない） */
  impulse: Vector3;
  intervened: boolean;
  snapshot: MotionSnapshot;
  solve: MotionSolveResult | null;
  /** 要求を出した owner */
  owners: MotionOwner[];
}

const STALE_HISTORY_WINDOW = 40;
const LAG_LONG_WINDOW = 60;
const LAG_SHORT_WINDOW = 10;

function countTailTrue(history: readonly boolean[], window: number): number {
  const start = Math.max(0, history.length - window);
  let count = 0;
  for (let i = start; i < history.length; i++) {
    if (history[i]) count++;
  }
  return count;
}

export function computeLagLevel(staleHistory: readonly boolean[]): LagLevel {
  const longCount = countTailTrue(staleHistory, LAG_LONG_WINDOW);
  if (longCount === 0) return 0;
  const shortCount = countTailTrue(staleHistory, LAG_SHORT_WINDOW);
  if (longCount >= 20 || shortCount >= 5) return 4;
  if (longCount >= 9 || shortCount >= 3) return 3;
  if (longCount >= 3 || shortCount >= 1) return 2;
  return 1;
}

const EMPTY_RESULT: MotionOwnerResult = Object.freeze({
  targetApplied: false,
  arrived: false,
  constraintImpulse: ZERO,
  constraintOverridden: false,
}) as MotionOwnerResult;

export class MotionCore<P> {
  private readonly contributors: Registered<P>[] = [];
  private readonly players = new Map<string, PlayerState>();
  private nextIndex = 0;
  private tickCount = 0;

  constructor(private readonly options: MotionSolveOptions = {}) {}

  get hasContributors(): boolean {
    return this.contributors.length > 0;
  }

  /** 機能を登録します。戻り値を呼ぶと登録をやめる */
  register(owner: MotionOwner, contributor: MotionContributor<P>): () => void {
    const entry: Registered<P> = { owner, contributor, index: this.nextIndex++ };
    this.contributors.push(entry);
    this.contributors.sort((a, b) => a.contributor.order - b.contributor.order || a.index - b.index);
    return () => {
      const i = this.contributors.indexOf(entry);
      if (i >= 0) this.contributors.splice(i, 1);
    };
  }

  /** プレイヤーの現在のラグ段階（0〜4）を返す */
  getLagLevel(playerId: string): LagLevel {
    return this.players.get(playerId)?.lagLevel ?? 0;
  }

  /** プレイヤーの状態を消す（ログアウト・死亡・ディメンションの移動） */
  forget(playerId: string): void {
    this.players.delete(playerId);
  }

  /** 予測の状態を捨てる（テレポートした後。次の読み取りを古い読み取りとみなさない） */
  resetPrediction(playerId: string): void {
    const state = this.players.get(playerId);
    if (state) state.predict = null;
  }

  /**
   * システムの tick の後に、外で加えたインパルスを知らせる（前の tick に加えたかの判定に入れ、予測はやめる）。
   */
  noteLateImpulse(playerId: string, impulse: Vector3): void {
    const state = this.players.get(playerId);
    if (!state) return;
    // この tick に加えた分（次の tick の始めに lastImpulse になる）
    state.queued = add(state.queued, impulse);
    if (state.predict) state.predict = { ...state.predict, nextVelocity: null };
  }

  /** tick の始めに 1 回呼ぶ（重力の since に使う） */
  beginTick(): void {
    this.tickCount++;
  }

  /**
   * 1 人分の 1 tick。raw は生の読み取り、readMedium は媒質の読み取り（必要になったときに 1 回だけ呼ぶ）。
   */
  tickPlayer(playerId: string, player: P, raw: RawReading, readMedium: () => PlayerMedium): MotionTickResult {
    let state = this.players.get(playerId);
    if (!state) {
      state = {
        predict: null,
        lastImpulse: { ...ZERO },
        queued: { ...ZERO },
        gravityDirectionSince: new Map(),
        gravitySince: new Map(),
        targets: new Map(),
        arrival: new Map(),
        results: new Map(),
        staleHistory: [],
        lagLevel: 0,
        staleSkipWeight: null,
      };
      this.players.set(playerId, state);
    }
    const skipWeight = state.staleSkipWeight ?? this.options.staleSkipWeight ?? STALE_SKIP_WEIGHT;
    const reading = predictReading(raw, state.predict, undefined, skipWeight);
    state.staleHistory.push(reading.predicted);
    if (state.staleHistory.length > LAG_LONG_WINDOW) {
      state.staleHistory.shift();
    }
    const staleWindowLen = Math.min(state.staleHistory.length, STALE_HISTORY_WINDOW);
    const staleRatio =
      staleWindowLen > 0 ? countTailTrue(state.staleHistory, STALE_HISTORY_WINDOW) / staleWindowLen : 0;
    const lagLevel = computeLagLevel(state.staleHistory);
    state.lagLevel = lagLevel;
    // skip の見方：古い読み取りなら、クライアントはまだ queued を使っていない。新しい読み取りなら、queued を使って進んだ
    const pending = skipWeight > 0 && reading.predicted;
    if (!pending) {
      state.lastImpulse = { ...state.queued };
      state.queued = { ...ZERO };
    }
    let medium: PlayerMedium | null = null;
    let situation: MotionSituation | null = null;
    const snapshot: MotionSnapshot = {
      position: reading.position,
      velocity: reading.velocity,
      predicted: reading.predicted,
      staleRatio,
      lagLevel,
      get medium() {
        if (!medium) medium = readMedium();
        return medium;
      },
      onGround: raw.onGround,
      get situation() {
        if (!situation) situation = getMotionSituation(this.medium, this.onGround);
        return situation;
      },
      lastImpulse: { ...state.lastImpulse },
      pendingImpulse: pending ? scale(state.queued, skipWeight) : undefined,
    };

    const requests = emptyRequests();
    const owners = new Set<MotionOwner>();
    let sequence = 0;
    let requestedSkipWeight: number | null = null;
    const st = state;
    for (const entry of this.contributors) {
      const owner = entry.owner;
      const out = this.createOutput(
        owner,
        requests,
        st,
        () => sequence++,
        () => owners.add(owner),
        (w) => {
          requestedSkipWeight = Math.max(0, Math.min(1, w));
        },
      );
      const snap: ContributeSnapshot = Object.create(snapshot, {
        last: { value: st.results.get(owner) ?? EMPTY_RESULT, enumerable: true },
      });
      try {
        entry.contributor.contribute(player, snap, out);
      } catch {
        // 1 つの機能の失敗で、ほかの機能を止めない
      }
    }
    st.staleSkipWeight = requestedSkipWeight;

    // 重力方向・重力の since：続けて出していない owner は忘れる
    const dirOwners = new Set(requests.gravityDirections.map((d) => d.owner));
    for (const owner of [...st.gravityDirectionSince.keys()]) if (!dirOwners.has(owner)) st.gravityDirectionSince.delete(owner);
    const gravityOwners = new Set(requests.gravity.map((g) => g.owner));
    for (const owner of [...st.gravitySince.keys()]) if (!gravityOwners.has(owner)) st.gravitySince.delete(owner);
    // 目標の ticks・state：続けて出していない owner は忘れる
    const targetOwners = new Set(requests.targets.map((t) => t.owner));
    for (const owner of [...st.targets.keys()]) if (!targetOwners.has(owner)) st.targets.delete(owner);

    if (owners.size === 0) {
      st.results.clear();
      st.arrival.clear();
      st.predict = nextPredictState(raw, reading, null, st.predict);
      return { impulse: { ...ZERO }, intervened: false, snapshot, solve: null, owners: [] };
    }

    const solve = solveMotion(snapshot, requests, this.options);

    // 結果（次の tick の snapshot.last）
    const chosen = chooseTarget(requests.targets);
    const results = new Map<MotionOwner, MotionOwnerResult>();
    for (const owner of owners) {
      const constraint = solve.constraintResults.get(owner);
      results.set(owner, {
        targetApplied: solve.targetOwner === owner,
        arrived: false,
        constraintImpulse: constraint ? constraint.impulse : { ...ZERO },
        constraintOverridden: constraint ? constraint.overridden : false,
      });
    }
    // 到達：効いた目標の arrival だけ数える
    for (const owner of [...st.arrival.keys()]) if (solve.targetOwner !== owner) st.arrival.delete(owner);
    if (chosen && solve.targetOwner === chosen.owner && chosen.request.arrival) {
      const a = chosen.request.arrival;
      const errorOk = !a.point || length(sub(a.point, snapshot.position)) <= a.error;
      const speedOk = length(snapshot.velocity) <= a.speed;
      const count = errorOk && speedOk ? (st.arrival.get(chosen.owner) ?? 0) + 1 : 0;
      st.arrival.set(chosen.owner, count);
      const r = results.get(chosen.owner);
      if (r) r.arrived = count >= a.ticks;
    }
    st.results = results;
    if (solve.intervened) st.queued = add(st.queued, solve.impulse);
    st.predict = nextPredictState(raw, reading, solve.intervened ? solve.nextVelocity : null, st.predict);
    return { impulse: solve.impulse, intervened: solve.intervened, snapshot, solve, owners: [...owners] };
  }

  private createOutput(
    owner: MotionOwner,
    requests: CollectedRequests,
    state: PlayerState,
    nextOrder: () => number,
    mark: () => void,
    setSkipWeight: (weight: number) => void,
  ): MotionOutput {
    const tick = this.tickCount;
    return {
      gravityDirection: (dir, priority, options) => {
        mark();
        if (!state.gravityDirectionSince.has(owner)) state.gravityDirectionSince.set(owner, tick);
        requests.gravityDirections.push({
          owner,
          order: nextOrder(),
          priority,
          dir: { ...dir },
          since: state.gravityDirectionSince.get(owner)!,
          whenOnGround: options?.whenOnGround,
        });
      },
      gravity: (spec, priority, options) => {
        mark();
        if (!state.gravitySince.has(owner)) state.gravitySince.set(owner, tick);
        requests.gravity.push({
          owner,
          order: nextOrder(),
          priority,
          spec,
          since: state.gravitySince.get(owner)!,
          whenOnGround: options?.whenOnGround,
        });
      },
      drag: (spec, priority, options) => {
        mark();
        requests.drag.push({ owner, order: nextOrder(), priority, spec, whenOnGround: options?.whenOnGround });
      },
      addVelocity: (value, options) => {
        mark();
        requests.velocity.push({ owner, value: { ...value }, whenOnGround: options?.whenOnGround });
      },
      addAcceleration: (value, options) => {
        mark();
        requests.acceleration.push({ owner, value: { ...value }, whenOnGround: options?.whenOnGround });
      },
      addImpulseRaw: (value, options) => {
        mark();
        requests.raw.push({ owner, value: { ...value }, whenOnGround: options?.whenOnGround });
      },
      target: (request) => {
        mark();
        let t = state.targets.get(owner);
        if (!t) {
          t = { ticks: 0, state: {} };
          state.targets.set(owner, t);
        } else if (!requests.targets.some((x) => x.owner === owner)) {
          t.ticks++;
        }
        // 同じ owner が同じ tick に 2 回出したら、後のものだけ
        const i = requests.targets.findIndex((x) => x.owner === owner);
        if (i >= 0) requests.targets.splice(i, 1);
        requests.targets.push({ owner, order: nextOrder(), request, ticks: t.ticks, state: t.state });
      },
      constraint: (request) => {
        mark();
        requests.constraints.push({ owner, request });
      },
      staleSkipWeight: (weight) => {
        setSkipWeight(weight);
      },
    };
  }
}
