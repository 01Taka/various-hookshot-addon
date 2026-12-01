import {
  EntityDamageCause,
  Player,
  system,
  world,
} from "@minecraft/server";
import { cycloneHookshotConfig } from "./config";

/**
 * 一時的なデバッグ: 受け止めサイクロンの各段階（発生・突入・離脱・成功・着地）と、
 * その後の落下ダメージ・死亡がどの段階で起きたかをチャットに表示する。
 */

type Stage =
  | "beforeEnter"
  | "braking"
  | "exited"
  | "succeeded"
  | "groundedFail"
  | "expired"
  | "fizzled";

interface FallBrakeDebugRecord {
  startTick: number;
  originY: number;
  stage: Stage;
  stageTick: number;
  successY?: number;
}

const records = new Map<string, FallBrakeDebugRecord>();
/** 記録を残す最大tick（これを過ぎたら落下ダメージ・死亡をサイクロンと結びつけない） */
const RECORD_MAX_TICKS = 300;

function enabled(): boolean {
  return cycloneHookshotConfig.debug.fallBrakeReadout;
}

function f(n: number, digits = 2): string {
  return n.toFixed(digits);
}

function send(player: Player, text: string): void {
  try {
    player.sendMessage(`§7[受止 ${system.currentTick}] §r${text}`);
  } catch {}
}

function getRecord(player: Player): FallBrakeDebugRecord | undefined {
  const rec = records.get(player.id);
  if (rec && system.currentTick - rec.startTick > RECORD_MAX_TICKS) {
    records.delete(player.id);
    return undefined;
  }
  return rec;
}

function setStage(player: Player, stage: Stage): void {
  const rec = getRecord(player);
  if (!rec) return;
  rec.stage = stage;
  rec.stageTick = system.currentTick;
}

function describeStage(rec: FallBrakeDebugRecord): string {
  const since = system.currentTick - rec.stageTick;
  switch (rec.stage) {
    case "beforeEnter":
      return `§cサイクロンに入る前§r（発生から${system.currentTick - rec.startTick}tick）`;
    case "braking":
      return `§c減速中§r（突入から${since}tick）`;
    case "exited":
      return `§c減速しきる前に底より下へ抜けた後§r（${since}tick後）`;
    case "fizzled":
      return `§cアンカーが高く不発だった後§r（${since}tick後）`;
    case "succeeded":
      return `§e成功の後§r（成功時の高さ 底+${f(
        (rec.successY ?? 0) - rec.originY,
      )} から落ち直した分。${since}tick後）`;
    case "groundedFail":
      return `§c減速しきる前に着地§r`;
    case "expired":
      return `§cサイクロンが消えた後§r（${since}tick後）`;
  }
}

export function debugFallBrakeStart(
  player: Player,
  originY: number,
  vy: number,
  fizzle: boolean,
): void {
  if (!enabled()) return;
  records.set(player.id, {
    startTick: system.currentTick,
    originY,
    stage: fizzle ? "fizzled" : "beforeEnter",
    stageTick: system.currentTick,
  });
  send(
    player,
    `強制解除・発生${fizzle ? "§c（アンカーが高く不発）§r" : ""} vy=${f(vy)} 足元=底+${f(
      player.location.y - originY,
    )}`,
  );
}

interface BrakeInfo {
  h: number;
  vy: number;
}

export function debugFallBrakeEnter(player: Player, info: BrakeInfo): void {
  if (!enabled()) return;
  setStage(player, "braking");
  send(player, `減速開始 底+${f(info.h)} vy=${f(info.vy)}`);
}

export function debugFallBrakeExit(player: Player, info: BrakeInfo): void {
  if (!enabled()) return;
  setStage(player, "exited");
  send(
    player,
    `§c底より下へ抜けた（減速しきれず）§r 底+${f(info.h)} vy=${f(info.vy)}`,
  );
}

export function debugFallBrakeSuccess(
  player: Player,
  info: { h: number; vy: number; insideTicks: number },
): void {
  if (!enabled()) return;
  const rec = getRecord(player);
  if (rec) rec.successY = player.location.y;
  setStage(player, "succeeded");
  let hasEffect = false;
  try {
    hasEffect = player.getEffect("slow_falling") !== undefined;
  } catch {}
  send(
    player,
    `§a成功§r 底+${f(info.h)} vy=${f(info.vy)} 中にいた=${info.insideTicks}tick 低速落下=${
      hasEffect ? "§a確認" : "§c確認できず"
    }`,
  );
}

export function debugFallBrakeGrounded(
  player: Player,
  originY: number,
  insideTicks: number,
): void {
  if (!enabled()) return;
  setStage(player, "groundedFail");
  send(
    player,
    `§c減速しきる前に着地§r 足元=底+${f(player.location.y - originY)} 中にいた=${insideTicks}tick`,
  );
}

export function debugFallBrakeExpired(player: Player, originY: number): void {
  if (!enabled()) return;
  setStage(player, "expired");
  send(
    player,
    `§cサイクロンが時間切れで消滅§r 足元=底+${f(player.location.y - originY)}`,
  );
}

let initialized = false;

/** 落下ダメージと死亡を、直近の受け止めサイクロンの段階と結びつけて表示する */
export function initFallBrakeDebug(): void {
  if (initialized) return;
  initialized = true;

  world.afterEvents.entityHurt.subscribe((ev) => {
    if (!enabled()) return;
    const player = ev.hurtEntity;
    if (!(player instanceof Player)) return;
    if (ev.damageSource.cause !== EntityDamageCause.fall) return;
    const rec = getRecord(player);
    if (!rec) return;
    send(player, `落下ダメージ ${f(ev.damage, 1)} … ${describeStage(rec)}`);
  });

  world.afterEvents.entityDie.subscribe((ev) => {
    if (!enabled()) return;
    const player = ev.deadEntity;
    if (!(player instanceof Player)) return;
    const rec = getRecord(player);
    if (!rec) return;
    send(
      player,
      `§4死亡§r 原因=${ev.damageSource.cause} … ${describeStage(rec)}`,
    );
    records.delete(player.id);
  });
}
