import { Player, system, Vector3, world } from "@minecraft/server";
import { createProbe } from "../../lib/addon-utils/debug/probe";
import { MotionContributor, MotionCore, MotionTickResult } from "./motion/core";
import type { RawReading } from "./motion/predict";
import { LagLevel, motionOwner, MotionOwner, MotionSolveOptions } from "./motion/types";
import { readPlayerMedium } from "./player-velocity";

/**
 * 重力・抗力・インパルスを一元管理するシステム（実行の部分）。解く部分は motion/ の純粋関数。
 *
 * - 機能は motionSystem.register(owner, { order, contribute }) で登録する。毎 tick、プレイヤーごとに
 *   contribute が呼ばれるので、その tick の要求（重力・抗力・追加の速度・目標・制約）を出す。
 * - 1 tick に 1 回だけ、位置・速度・接地・（必要なら）媒質を読み、介入するときだけインパルスを加える。
 * - 登録がなければ runInterval を回さない（最初の登録で始める）。
 * - 出来事で 1 回だけ加えるインパルスは addImpulse、テレポートは teleported で知らせる（直接 applyImpulse を呼ばない）。
 *
 * 計測は motionProbe を subscribe する（機能の側から計測を import しない）。
 */

export interface MotionProbeSample {
  player: Player;
  tick: number;
  result: MotionTickResult;
}

export interface MotionSystemOptions {
  /** false で、計算だけしてインパルスを加えない（裏で回す shadow。今の計算と比べるため） */
  apply?: boolean;
}

/** システムの外から、出来事で加えるインパルス・テレポートを受ける owner */
const PENDING_OWNER = motionOwner("motion-system/pending");

interface PendingEntry {
  raw: { owner: MotionOwner; impulse: Vector3 }[];
  /** この tick から効かせる、1 回だけの速度の目標（テレポートの後の初速） */
  velocity: { owner: MotionOwner; value: Vector3; tick: number } | null;
}

export class MotionSystem {
  private readonly core: MotionCore<Player>;
  private readonly apply: boolean;
  /** tick ごとの結果（計測は subscribe するだけ） */
  readonly probe = createProbe<MotionProbeSample>();
  private intervalId: number | null = null;
  private startRunId: number | null = null;
  private eventsSubscribed = false;
  private tick = 0;
  /** 最後にシステムの tick を回したゲームの tick */
  private lastRunTick = -1;
  private readonly pending = new Map<string, PendingEntry>();
  private pendingRegistered = false;
  /** システムの tick の後に来て、その場で加えたインパルスの数（tick の順番の確認用） */
  lateImpulses = 0;

  constructor(options: MotionSolveOptions = {}, systemOptions: MotionSystemOptions = {}) {
    this.core = new MotionCore<Player>(options);
    this.apply = systemOptions.apply ?? true;
  }

  /**
   * プレイヤーの現在のラグ段階（0〜4）を返します。
   */
  getLagLevel(player: Player): LagLevel {
    return this.core.getLagLevel(player.id);
  }

  register(owner: MotionOwner, contributor: MotionContributor<Player>): () => void {
    const unregister = this.core.register(owner, contributor);
    this.start();
    return () => {
      unregister();
      if (!this.core.hasContributors) this.stop();
    };
  }

  /**
   * 出来事で 1 回だけインパルスを加える（直接の applyImpulse の代わり）。
   * この tick のシステムの計算がまだなら、そのインパルスに生のインパルスとして足して、1 回で加える。
   * もう計算した後なら、その場で加えて、前の tick に加えたかの判定に入れる（late。tick が 1 つずれないように）。
   */
  addImpulse(player: Player, owner: MotionOwner, impulse: Vector3): void {
    if (!isFinite(impulse.x) || !isFinite(impulse.y) || !isFinite(impulse.z)) return;
    if (impulse.x === 0 && impulse.y === 0 && impulse.z === 0) return;
    if (!this.apply) return;
    // この tick のシステムの計算が済んでいる（または、まだ回っていない）なら、その場で加える
    if (this.lastRunTick === system.currentTick || this.intervalId === null) {
      this.ensurePendingContributor();
      this.lateImpulses++;
      try {
        player.applyImpulse(impulse);
      } catch {
        return;
      }
      this.core.noteLateImpulse(player.id, impulse);
      return;
    }
    this.pendingOf(player.id).raw.push({ owner, impulse: { ...impulse } });
    this.ensurePendingContributor();
  }

  /**
   * テレポートした（位置が飛んだ）ことを知らせる。予測の状態を捨てる。
   * velocity を渡すと、次の tick に次の速度がそれになるよう加える（テレポートと同じ tick に加えると打ち消されることがある）。
   */
  teleported(player: Player, owner: MotionOwner, options: { velocity?: Vector3 } = {}): void {
    this.core.resetPrediction(player.id);
    if (!options.velocity) return;
    this.pendingOf(player.id).velocity = { owner, value: { ...options.velocity }, tick: system.currentTick + 1 };
    this.ensurePendingContributor();
  }

  private pendingOf(playerId: string): PendingEntry {
    let entry = this.pending.get(playerId);
    if (!entry) {
      entry = { raw: [], velocity: null };
      this.pending.set(playerId, entry);
    }
    return entry;
  }

  /** 出来事のインパルス・初速を、システムの tick で出す contributor（最初に使ったときに登録する） */
  private ensurePendingContributor(): void {
    if (this.pendingRegistered) return;
    this.pendingRegistered = true;
    this.register(PENDING_OWNER, {
      order: -1000,
      contribute: (player, _snapshot, out) => {
        const entry = this.pending.get(player.id);
        if (!entry) return;
        for (const r of entry.raw) out.addImpulseRaw(r.impulse);
        entry.raw = [];
        const v = entry.velocity;
        if (v && system.currentTick >= v.tick) {
          out.target({ axes: "xyz", approach: () => v.value });
          entry.velocity = null;
        }
        if (!entry.velocity) this.pending.delete(player.id);
      },
    });
  }

  private start(): void {
    this.subscribeEvents();
    if (this.intervalId !== null || this.startRunId !== null) return;
    // 初期化時に登録された他の runInterval（HookshotSystem など）より後に回すため、次 tick で登録する
    this.startRunId = system.run(() => {
      this.startRunId = null;
      if (this.intervalId === null && this.core.hasContributors) {
        this.intervalId = system.runInterval(() => this.runTick(), 1);
      }
    });
  }

  private stop(): void {
    if (this.startRunId !== null) {
      system.clearRun(this.startRunId);
      this.startRunId = null;
    }
    if (this.intervalId === null) return;
    system.clearRun(this.intervalId);
    this.intervalId = null;
  }

  private subscribeEvents(): void {
    if (this.eventsSubscribed) return;
    this.eventsSubscribed = true;
    const forget = (id: string) => {
      this.core.forget(id);
      this.pending.delete(id);
    };
    try {
      world.afterEvents.playerLeave.subscribe((event) => forget(event.playerId));
      world.afterEvents.entityDie.subscribe((event) => {
        if (event.deadEntity.typeId === "minecraft:player") forget(event.deadEntity.id);
      });
      world.afterEvents.playerDimensionChange.subscribe((event) => forget(event.player.id));
    } catch (e) {
      console.warn("[MotionSystem] Failed to subscribe events:", e);
    }
  }

  private runTick(): void {
    this.tick++;
    this.lastRunTick = system.currentTick;
    this.core.beginTick();
    for (const player of world.getAllPlayers()) {
      if (!player.isValid) continue;
      let result: MotionTickResult;
      try {
        result = tickMotionPlayer(this.core, player, this.apply).result;
      } catch (e) {
        console.warn("[MotionSystem] tick failed:", e);
        continue;
      }
      if (this.probe.active) this.probe.emit({ player, tick: this.tick, result });
    }
  }
}

/**
 * 1 人分の 1 tick（読み取り → 解決 → 介入するときだけインパルスを加える）。motionSystem と、実機の検証
 * （physics-debug の motiontest）で同じ手順を使うために分けている。apply が false なら加えない（裏で回すとき）。
 * core.beginTick() は呼び出し側が tick の始めに 1 回呼ぶ。
 */
export function tickMotionPlayer(
  core: MotionCore<Player>,
  player: Player,
  apply = true,
): { raw: RawReading; result: MotionTickResult } {
  const raw: RawReading = {
    location: { ...player.location },
    velocity: { ...player.getVelocity() },
    onGround: player.isOnGround,
  };
  const result = core.tickPlayer(player.id, player, raw, () => readPlayerMedium(player));
  if (apply && result.intervened) {
    try {
      player.applyImpulse(result.impulse);
    } catch {
      // 付与できない状態（ロード中など）は飛ばす
    }
  }
  return { raw, result };
}

export const motionSystem = new MotionSystem();

/** motionSystem の tick ごとの結果 */
export const motionProbe = motionSystem.probe;

/**
 * 裏で回すだけのシステム（加えない）を作る。今の計算で動かしながら、移した後の要求を同じ tick に解いて比べる。
 * 結果は返したシステムの probe で受け取る。
 */
export function createShadowMotionSystem(options: MotionSolveOptions = {}): MotionSystem {
  return new MotionSystem(options, { apply: false });
}
