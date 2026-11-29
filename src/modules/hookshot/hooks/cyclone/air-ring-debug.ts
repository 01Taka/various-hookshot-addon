import {
  EntityDamageCause,
  Player,
  system,
  world,
} from "@minecraft/server";
import { cycloneHookshotConfig } from "./config";

/**
 * 一時的なデバッグ: 空気の輪で落下死する原因（判定の前か後か、低速落下が入った前か後か）を調べるため、
 * 輪の各段階と落下ダメージ・死亡をチャットに表示する。
 */

interface AirRingDebugRecord {
  startTick: number;
  startY: number;
  originY: number;
  /** 輪の判定（上から下回った）tick */
  crossTick?: number;
  /** 低速落下を与えた tick と、その時の足元の高さ */
  rescueTick?: number;
  rescueY?: number;
  /** 判定が済んで、輪が消えた（判定・期限切れ・無効）か */
  ringEnded: boolean;
  /** 着地を表示済みか */
  landedReported: boolean;
}

const records = new Map<string, AirRingDebugRecord>();
/** 記録を残す最大tick（これを過ぎたら落下ダメージ・死亡を輪と結びつけない） */
const RECORD_MAX_TICKS = 200;

function enabled(): boolean {
  return cycloneHookshotConfig.debug.airRingReadout;
}

function f(n: number, digits = 2): string {
  return n.toFixed(digits);
}

function send(player: Player, text: string): void {
  try {
    player.sendMessage(`§7[輪 ${system.currentTick}] §r${text}`);
  } catch {}
}

function getRecord(player: Player): AirRingDebugRecord | undefined {
  const rec = records.get(player.id);
  if (rec && system.currentTick - rec.startTick > RECORD_MAX_TICKS) {
    records.delete(player.id);
    return undefined;
  }
  return rec;
}

function describeTiming(rec: AirRingDebugRecord): string {
  const now = system.currentTick;
  if (rec.rescueTick !== undefined) {
    return `§a低速落下の後§r（${now - rec.rescueTick}tick後、付与時の高さ 底+${f(
      (rec.rescueY ?? 0) - rec.originY,
    )}）`;
  }
  if (rec.crossTick !== undefined) {
    return `§e判定の後・低速落下なし§r（範囲外か無効。判定から${now - rec.crossTick}tick後）`;
  }
  if (!rec.ringEnded) {
    return `§c判定の前§r（強制解除から${now - rec.startTick}tick、輪はまだ上昇中か待機中）`;
  }
  return `§c輪が消えた後§r（強制解除から${now - rec.startTick}tick）`;
}

export function debugAirRingStart(
  player: Player,
  originY: number,
  vy: number,
): void {
  if (!enabled()) return;
  const y = player.location.y;
  records.set(player.id, {
    startTick: system.currentTick,
    startY: y,
    originY,
    ringEnded: false,
    landedReported: false,
  });
  send(
    player,
    `強制解除 vy=${f(vy)} 足元=底+${f(y - originY)}`,
  );
}

export function debugAirRingRiseStart(player: Player, originY: number): void {
  if (!enabled()) return;
  send(player, `上昇開始 足元=底+${f(player.location.y - originY)}`);
}

export function debugAirRingCross(
  player: Player,
  info: {
    ringHeight: number;
    horizDist: number;
    radius: number;
    wasAbove: boolean;
  },
): void {
  if (!enabled()) return;
  const rec = getRecord(player);
  if (rec) {
    rec.crossTick = system.currentTick;
    rec.ringEnded = true;
  }
  const inRange = info.horizDist <= info.radius;
  const verdict = !info.wasAbove
    ? "§c無効（最初から輪より下）"
    : inRange
      ? "§a範囲内"
      : "§c範囲外";
  send(
    player,
    `通過判定 ${verdict}§r 水平=${f(info.horizDist)}/${f(info.radius)} 輪=底+${f(
      info.ringHeight,
    )} vy=${f(player.getVelocity().y)} 接地=${player.isOnGround}`,
  );
}

export function debugAirRingRescue(
  player: Player,
  originY: number,
  early: boolean,
): void {
  if (!enabled()) return;
  const rec = getRecord(player);
  const y = player.location.y;
  if (rec) {
    rec.rescueTick = system.currentTick;
    rec.rescueY = y;
  }
  let hasEffect = false;
  try {
    hasEffect = player.getEffect("slow_falling") !== undefined;
  } catch {}
  send(
    player,
    `低速落下${early ? "（先行: 次tickに着地予測）" : ""} ${hasEffect ? "§a付与を確認" : "§c付与を確認できず"}§r 足元=底+${f(
      y - originY,
    )}（ここから再び落下する高さの目安）`,
  );
}

export function debugAirRingExpired(player: Player, originY: number): void {
  if (!enabled()) return;
  const rec = getRecord(player);
  if (rec) rec.ringEnded = true;
  send(
    player,
    `§c輪が上限に達して消滅§r 足元=底+${f(player.location.y - originY)}`,
  );
}

/** 輪が有効な間（判定の前）に接地したら表示する */
export function debugAirRingGroundedBeforeCross(
  player: Player,
  riseTicks: number,
  ringHeight: number,
): void {
  if (!enabled()) return;
  const rec = getRecord(player);
  if (!rec || rec.landedReported) return;
  rec.landedReported = true;
  send(
    player,
    `§c判定の前に接地§r ${riseTicks < 0 ? `待機中（あと${-riseTicks}tick）` : `上昇${riseTicks}tick目`} 輪=底+${f(
      ringHeight,
    )}`,
  );
}

let initialized = false;

/** 落下ダメージと死亡を、直近の輪の記録と結びつけて表示する */
export function initAirRingDebug(): void {
  if (initialized) return;
  initialized = true;

  world.afterEvents.entityHurt.subscribe((ev) => {
    if (!enabled()) return;
    const player = ev.hurtEntity;
    if (!(player instanceof Player)) return;
    if (ev.damageSource.cause !== EntityDamageCause.fall) return;
    const rec = getRecord(player);
    if (!rec) return;
    send(player, `落下ダメージ ${f(ev.damage, 1)} … ${describeTiming(rec)}`);
  });

  world.afterEvents.entityDie.subscribe((ev) => {
    if (!enabled()) return;
    const player = ev.deadEntity;
    if (!(player instanceof Player)) return;
    const rec = getRecord(player);
    if (!rec) return;
    send(
      player,
      `§4死亡§r 原因=${ev.damageSource.cause} … ${describeTiming(rec)}`,
    );
    records.delete(player.id);
  });
}
