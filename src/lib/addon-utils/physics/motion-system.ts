import { Player, system, world } from "@minecraft/server";
import { createProbe } from "../debug/probe";
import { MotionContributor, MotionCore, MotionTickResult } from "./motion/core";
import type { RawReading } from "./motion/predict";
import type { MotionOwner, MotionSolveOptions } from "./motion/types";
import { readPlayerMedium } from "./player-velocity";

/**
 * 重力・抗力・インパルスを一元管理するシステム（実行の部分）。解く部分は motion/ の純粋関数。
 *
 * - 機能は motionSystem.register(owner, { order, contribute }) で登録する。毎 tick、プレイヤーごとに
 *   contribute が呼ばれるので、その tick の要求（重力・抗力・追加の速度・目標・制約）を出す。
 * - 1 tick に 1 回だけ、位置・速度・接地・（必要なら）媒質を読み、介入するときだけインパルスを加える。
 * - 登録がなければ runInterval を回さない（最初の登録で始める）。
 *
 * 計測は motionProbe を subscribe する（機能の側から計測を import しない）。
 */

export interface MotionProbeSample {
  player: Player;
  tick: number;
  result: MotionTickResult;
}

export const motionProbe = createProbe<MotionProbeSample>();

export class MotionSystem {
  private readonly core: MotionCore<Player>;
  private intervalId: number | null = null;
  private eventsSubscribed = false;
  private tick = 0;

  constructor(options: MotionSolveOptions = {}) {
    this.core = new MotionCore<Player>(options);
  }

  register(owner: MotionOwner, contributor: MotionContributor<Player>): () => void {
    const unregister = this.core.register(owner, contributor);
    this.start();
    return () => {
      unregister();
      if (!this.core.hasContributors) this.stop();
    };
  }

  private start(): void {
    this.subscribeEvents();
    if (this.intervalId !== null) return;
    this.intervalId = system.runInterval(() => this.runTick(), 1);
  }

  private stop(): void {
    if (this.intervalId === null) return;
    system.clearRun(this.intervalId);
    this.intervalId = null;
  }

  private subscribeEvents(): void {
    if (this.eventsSubscribed) return;
    this.eventsSubscribed = true;
    try {
      world.afterEvents.playerLeave.subscribe((event) => this.core.forget(event.playerId));
      world.afterEvents.entityDie.subscribe((event) => {
        if (event.deadEntity.typeId === "minecraft:player") this.core.forget(event.deadEntity.id);
      });
      world.afterEvents.playerDimensionChange.subscribe((event) => this.core.forget(event.player.id));
    } catch (e) {
      console.warn("[MotionSystem] Failed to subscribe events:", e);
    }
  }

  private runTick(): void {
    this.tick++;
    this.core.beginTick();
    for (const player of world.getAllPlayers()) {
      if (!player.isValid) continue;
      let result: MotionTickResult;
      try {
        result = tickMotionPlayer(this.core, player).result;
      } catch (e) {
        console.warn("[MotionSystem] tick failed:", e);
        continue;
      }
      if (motionProbe.active) motionProbe.emit({ player, tick: this.tick, result });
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
