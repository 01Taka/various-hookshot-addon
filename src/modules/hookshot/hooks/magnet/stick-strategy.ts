import type { Player, Vector3 } from "@minecraft/server";

/**
 * 吸着の差し替え口。マグネットの吸着は center（hold-stick.ts の点保持）だけを持つ。
 * 比べるための別の方式（今までの legacy など）は計測の側（physics-debug）に置き、ここから差し替える。
 * 差し替えがなければ center で吸着する。差し替えは、次にくっついたときから効く（吸着中の方式は変えない）。
 */
export interface MagnetStickStrategy {
  /** 計測の報告に使う名前 */
  readonly name: string;
  /** くっついた tick に呼ぶ */
  start(player: Player, anchor: Vector3, contactDir: Vector3): void;
  /**
   * くっついた次の tick から、吸着中の毎 tick 呼ぶ（インパルスの計算より前）。
   * 吸着をやめるときは理由（away など）を返す
   */
  tick(player: Player, context: MagnetStickTickContext): string | null;
  /** 吸着中に加えるインパルス */
  impulse(player: Player): Vector3;
  /** 吸着が終わったときに呼ぶ */
  end(player: Player): void;
}

export interface MagnetStickTickContext {
  /** 胸の位置（足元 + PLAYER_CHEST_HEIGHT_OFFSET） */
  chestPos: Vector3;
  anchor: Vector3;
  /** 今の位置でくっつく条件を満たすか */
  canStick(): boolean;
}

let override: MagnetStickStrategy | null = null;
/** 吸着中のプレイヤーが使っている差し替え（center なら入れない） */
const active = new Map<string, MagnetStickStrategy>();

/** 次にくっついたときから使う方式を差し替える（null で center に戻す） */
export function setMagnetStickStrategy(strategy: MagnetStickStrategy | null): void {
  override = strategy;
}

export function getMagnetStickStrategyName(): string {
  return override?.name ?? "center";
}

/** くっついた tick に呼び、このプレイヤーの吸着に使う差し替えを決める（center なら null） */
export function beginMagnetStickStrategy(player: Player): MagnetStickStrategy | null {
  if (override) active.set(player.id, override);
  else active.delete(player.id);
  return override;
}

/** 吸着中のプレイヤーが使っている差し替え（center なら null） */
export function magnetStickStrategyOf(player: Player): MagnetStickStrategy | null {
  return active.get(player.id) ?? null;
}

/** 吸着が終わったときに呼ぶ */
export function finishMagnetStickStrategy(player: Player): void {
  const strategy = active.get(player.id);
  active.delete(player.id);
  strategy?.end(player);
}
