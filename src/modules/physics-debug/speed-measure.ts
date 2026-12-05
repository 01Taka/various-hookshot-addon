import { Vector3Utils } from "@minecraft/math";
import {
  EntityDamageCause,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import { PlayerStateManager } from "../../lib/addon-utils";
import { HookshotId, HookshotSystem, TICKS_PER_SECOND } from "../hookshot";
import { HookshotHudSystem } from "../hud";
import { AeroVestSystem, BurstChargeSystem } from "../sub-items";
import { CHAT_BODY, CHAT_HEAD, fmt, fmtVec } from "./chat-format";

/** 計測トリガーとなるアイテムID */
const MEASURE_ITEM_ID = "minecraft:clock";

/** カウントダウン秒数 */
const COUNTDOWN_SECONDS = 3;

/** カウントダウン tick 数 */
const COUNTDOWN_TICKS = COUNTDOWN_SECONDS * TICKS_PER_SECOND;

/** 右クリック連打・多重発火防止のデバウンス (ticks) */
const USE_DEBOUNCE_TICKS = 4;

/** 瞬間最高速度を算出するスライディングウィンドウ幅 (ticks = 1秒) */
const PEAK_WINDOW_TICKS = TICKS_PER_SECOND;

/** バニラのスプリント（ダッシュ）水平速度 (m/s) */
const VANILLA_SPRINT_SPEED_MPS = 5.612;

/** 低速移動判定のダッシュ速度に対する倍率マージン */
const LOW_SPEED_MARGIN = 1.2;

/** 低速移動とみなす水平速度しきい値 (m/s) */
const LOW_SPEED_THRESHOLD_MPS = VANILLA_SPRINT_SPEED_MPS * LOW_SPEED_MARGIN;

/** 低速移動とみなす水平速度しきい値 (blocks/tick) */
const LOW_SPEED_THRESHOLD_BPT = LOW_SPEED_THRESHOLD_MPS / TICKS_PER_SECOND;

const SESSION_KEY = "speedMeasureSession";
const LAST_USE_TICK_KEY = "speedMeasureLastUseTick";

type DurabilityConsumeSource = "hookshot" | "aero_vest";

type SpeedMeasureSession =
  | {
      phase: "countdown";
      startCountdownTick: number;
      lastAnnouncedSecond: number;
    }
  | {
      phase: "measuring";
      startTick: number;
      startLocation: Vector3;
      dimensionId: string;
      lastLocation: Vector3;
      pathDistance: number;
      maxTickSpeed: number;
      totalTicks: number;
      airTicks: number;
      lowSpeedTicks: number;
      recentSteps3D: number[];
      recentStepsXZ: number[];
      windowSum3D: number;
      windowSumXZ: number;
      max20TickSpeed3D: number | null;
      max20TickSpeedXZ: number | null;
      hookShots: number;
      hookHits: number;
      usedHookshots: HookshotId[];
      hookDurabilityConsumed: number;
      vestDurabilityConsumed: number;
      burstChargesConsumed: number;
      burstChargesTriggered: number;
      totalDamage: number;
      fallDamage: number;
    };

let isInitialized = false;

/**
 * 時計右クリックによる移動速度計測機能を初期化します。
 * - 1回目の右クリック: 3秒のカウントダウン開始
 * - カウントダウン終了時: その時点の座標・時刻から計測開始
 * - 2回目の右クリック: 開始地点からの距離・経過時間・速度を算出してチャットに出力
 */
export function initSpeedMeasure(): void {
  if (isInitialized) return;
  isInitialized = true;

  world.afterEvents.itemUse.subscribe((event) => {
    const player = event.source;
    if (!player || player.typeId !== "minecraft:player") return;
    if (event.itemStack.typeId !== MEASURE_ITEM_ID) return;

    handleClockUse(player as Player);
  });

  system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
      tickPlayerSession(player);
    }
  }, 1);

  world.afterEvents.entityHurt.subscribe(
    (event) => {
      const entity = event.hurtEntity;
      if (!entity || entity.typeId !== "minecraft:player") return;
      const session = getMeasuringSession(entity as Player);
      if (!session) return;

      session.totalDamage += event.damage;
      if (event.damageSource.cause === EntityDamageCause.fall) {
        session.fallDamage += event.damage;
      }
    },
    { entityTypes: ["minecraft:player"] },
  );

  world.afterEvents.entityDie.subscribe(
    (event) => {
      const entity = event.deadEntity;
      if (!entity || entity.typeId !== "minecraft:player") return;
      handlePlayerDeath(entity as Player);
    },
    { entityTypes: ["minecraft:player"] },
  );

  HookshotSystem.registerShotListener(recordMeasureHookShot);
  HookshotSystem.registerAttachListener(recordMeasureHookHit);
  HookshotSystem.registerDurabilityConsumeListener((player, amount) => {
    recordMeasureDurabilityConsumed(player, "hookshot", amount);
  });
  AeroVestSystem.registerDurabilityConsumeListener((player, amount) => {
    recordMeasureDurabilityConsumed(player, "aero_vest", amount);
  });
  BurstChargeSystem.registerUseListener((player, count, actuallyConsumed) => {
    recordMeasureBurstChargeUsed(player, count, actuallyConsumed);
  });
  HookshotHudSystem.registerStatusProvider(getSpeedMeasureHudStatus);
}

function handlePlayerDeath(player: Player): void {
  const session = PlayerStateManager.get<SpeedMeasureSession | null>(
    player.id,
    SESSION_KEY,
    null,
  );
  if (!session) return;

  if (session.phase === "countdown") {
    cancelMeasurement(player, "死亡したため計測をキャンセルしました。");
    return;
  }

  finishMeasurement(player, session, system.currentTick, { died: true });
}

function getMeasuringSession(
  player: Player,
): Extract<SpeedMeasureSession, { phase: "measuring" }> | null {
  const session = PlayerStateManager.get<SpeedMeasureSession | null>(
    player.id,
    SESSION_KEY,
    null,
  );
  if (!session || session.phase !== "measuring") return null;
  return session;
}

function recordUsedHookshot(
  session: Extract<SpeedMeasureSession, { phase: "measuring" }>,
  hookshotId: HookshotId,
): void {
  if (!session.usedHookshots.includes(hookshotId)) {
    session.usedHookshots.push(hookshotId);
  }
}

function recordMeasureHookShot(player: Player, hookshotId: HookshotId): void {
  const session = getMeasuringSession(player);
  if (session) {
    session.hookShots += 1;
    recordUsedHookshot(session, hookshotId);
  }
}

function recordMeasureHookHit(player: Player, hookshotId: HookshotId): void {
  const session = getMeasuringSession(player);
  if (session) {
    session.hookHits += 1;
    recordUsedHookshot(session, hookshotId);
  }
}

function recordMeasureDurabilityConsumed(
  player: Player,
  source: DurabilityConsumeSource,
  amount = 1,
): void {
  const session = getMeasuringSession(player);
  if (!session) return;
  if (source === "hookshot") {
    session.hookDurabilityConsumed += amount;
  } else {
    session.vestDurabilityConsumed += amount;
  }
}

function recordMeasureBurstChargeUsed(
  player: Player,
  count: number,
  actuallyConsumed: boolean,
): void {
  const session = getMeasuringSession(player);
  if (!session) return;
  session.burstChargesTriggered += count;
  if (actuallyConsumed) {
    session.burstChargesConsumed += count;
  }
}

function getSpeedMeasureHudStatus(player: Player): string | null {
  const session = PlayerStateManager.get<SpeedMeasureSession | null>(
    player.id,
    SESSION_KEY,
    null,
  );
  if (!session) return null;

  if (session.phase === "countdown") {
    const remainingTicks = Math.max(
      0,
      COUNTDOWN_TICKS - (system.currentTick - session.startCountdownTick),
    );
    const remainingSec = Math.ceil(remainingTicks / TICKS_PER_SECOND);
    return `§e計測待機 ${remainingSec}s§r`;
  }

  const elapsedSec =
    (system.currentTick - session.startTick) / TICKS_PER_SECOND;
  const dist =
    player.dimension.id === session.dimensionId
      ? Vector3Utils.distance(session.startLocation, player.location)
      : 0;
  return `§a計測中 ${elapsedSec.toFixed(2)}s / ${dist.toFixed(1)}m§r`;
}

function handleClockUse(player: Player): void {
  if (!player.isValid) return;

  const now = system.currentTick;
  const lastUseTick = PlayerStateManager.get<number>(
    player.id,
    LAST_USE_TICK_KEY,
    -USE_DEBOUNCE_TICKS,
  );
  if (now - lastUseTick < USE_DEBOUNCE_TICKS) return;
  PlayerStateManager.set(player.id, LAST_USE_TICK_KEY, now);

  const session = PlayerStateManager.get<SpeedMeasureSession | null>(
    player.id,
    SESSION_KEY,
    null,
  );

  if (!session) {
    startCountdown(player, now);
    return;
  }

  if (session.phase === "countdown") {
    cancelMeasurement(player, "計測をキャンセルしました。");
    return;
  }

  finishMeasurement(player, session, now);
}

function startCountdown(player: Player, now: number): void {
  const session: SpeedMeasureSession = {
    phase: "countdown",
    startCountdownTick: now,
    lastAnnouncedSecond: COUNTDOWN_SECONDS,
  };
  PlayerStateManager.set(player.id, SESSION_KEY, session);

  showCountdownCue(player, COUNTDOWN_SECONDS);
  player.sendMessage(
    `${CHAT_HEAD}[Speed] ${CHAT_BODY}${COUNTDOWN_SECONDS}秒後に計測を開始します（もう一度時計を右クリックでキャンセル）`,
  );
}

function cancelMeasurement(player: Player, reason: string): void {
  PlayerStateManager.delete(player.id, SESSION_KEY);
  try {
    player.onScreenDisplay.setTitle("§cキャンセル", {
      subtitle: "",
      fadeInDuration: 0,
      stayDuration: 20,
      fadeOutDuration: 10,
    });
    player.playSound("random.click", { pitch: 0.8, volume: 0.8 });
  } catch {
    // 切断時などのエラー抑止
  }
  player.sendMessage(`${CHAT_HEAD}[Speed] ${CHAT_BODY}${reason}`);
}

function tickPlayerSession(player: Player): void {
  if (!player.isValid) return;

  const session = PlayerStateManager.get<SpeedMeasureSession | null>(
    player.id,
    SESSION_KEY,
    null,
  );
  if (!session) return;

  const now = system.currentTick;

  if (session.phase === "countdown") {
    const elapsed = now - session.startCountdownTick;
    const remainingTicks = COUNTDOWN_TICKS - elapsed;

    if (remainingTicks <= 0) {
      beginMeasuring(player, now);
      return;
    }

    const remainingSeconds = Math.ceil(remainingTicks / TICKS_PER_SECOND);
    if (remainingSeconds < session.lastAnnouncedSecond) {
      session.lastAnnouncedSecond = remainingSeconds;
      showCountdownCue(player, remainingSeconds);
    }
    return;
  }

  // measuring phase
  if (player.dimension.id !== session.dimensionId) {
    cancelMeasurement(
      player,
      "ディメンションが切り替わったため計測をキャンセルしました。",
    );
    return;
  }

  const currentLocation = player.location;
  const stepDx = currentLocation.x - session.lastLocation.x;
  const stepDy = currentLocation.y - session.lastLocation.y;
  const stepDz = currentLocation.z - session.lastLocation.z;
  const stepDist3D = Math.hypot(stepDx, stepDy, stepDz);
  const stepDistXZ = Math.hypot(stepDx, stepDz);

  session.pathDistance += stepDist3D;
  if (stepDist3D > session.maxTickSpeed) {
    session.maxTickSpeed = stepDist3D;
  }
  session.lastLocation = { ...currentLocation };
  session.totalTicks += 1;
  if (!player.isOnGround) {
    session.airTicks += 1;
  }
  if (stepDistXZ <= LOW_SPEED_THRESHOLD_BPT) {
    session.lowSpeedTicks += 1;
  }

  session.recentSteps3D.push(stepDist3D);
  session.recentStepsXZ.push(stepDistXZ);
  session.windowSum3D += stepDist3D;
  session.windowSumXZ += stepDistXZ;
  if (session.recentSteps3D.length > PEAK_WINDOW_TICKS) {
    session.windowSum3D -= session.recentSteps3D.shift() ?? 0;
    session.windowSumXZ -= session.recentStepsXZ.shift() ?? 0;
  }
  if (session.recentSteps3D.length === PEAK_WINDOW_TICKS) {
    if (
      session.max20TickSpeed3D === null ||
      session.windowSum3D > session.max20TickSpeed3D
    ) {
      session.max20TickSpeed3D = session.windowSum3D;
    }
    if (
      session.max20TickSpeedXZ === null ||
      session.windowSumXZ > session.max20TickSpeedXZ
    ) {
      session.max20TickSpeedXZ = session.windowSumXZ;
    }
  }
}

function showCountdownCue(player: Player, seconds: number): void {
  try {
    player.onScreenDisplay.setTitle(`§e${seconds}`, {
      subtitle: "§7速度計測カウントダウン...",
      fadeInDuration: 0,
      stayDuration: 20,
      fadeOutDuration: 5,
    });
    player.playSound("note.pling", { pitch: 1.0, volume: 0.8 });
  } catch {
    // 切断時などのエラー抑止
  }
}

function beginMeasuring(player: Player, now: number): void {
  const startLocation = { ...player.location };
  const session: SpeedMeasureSession = {
    phase: "measuring",
    startTick: now,
    startLocation,
    dimensionId: player.dimension.id,
    lastLocation: { ...startLocation },
    pathDistance: 0,
    maxTickSpeed: 0,
    totalTicks: 0,
    airTicks: 0,
    lowSpeedTicks: 0,
    recentSteps3D: [],
    recentStepsXZ: [],
    windowSum3D: 0,
    windowSumXZ: 0,
    max20TickSpeed3D: null,
    max20TickSpeedXZ: null,
    hookShots: 0,
    hookHits: 0,
    usedHookshots: [],
    hookDurabilityConsumed: 0,
    vestDurabilityConsumed: 0,
    burstChargesConsumed: 0,
    burstChargesTriggered: 0,
    totalDamage: 0,
    fallDamage: 0,
  };
  PlayerStateManager.set(player.id, SESSION_KEY, session);

  try {
    player.onScreenDisplay.setTitle("§aGO!", {
      subtitle: "§7計測中 - 時計を右クリックで終了",
      fadeInDuration: 0,
      stayDuration: 20,
      fadeOutDuration: 10,
    });
    player.playSound("note.pling", { pitch: 2.0, volume: 1.0 });
  } catch {
    // 切断時などのエラー抑止
  }

  player.sendMessage(
    `${CHAT_HEAD}[Speed] §a計測開始！ ${CHAT_BODY}${fmtVec(startLocation, 2)} から移動してください（もう一度時計で終了）`,
  );
}

function finishMeasurement(
  player: Player,
  session: Extract<SpeedMeasureSession, { phase: "measuring" }>,
  now: number,
  options?: { died?: boolean },
): void {
  PlayerStateManager.delete(player.id, SESSION_KEY);

  const died = options?.died ?? false;

  let currentDimensionId = session.dimensionId;
  let endLocation: Vector3 = { ...session.lastLocation };
  try {
    currentDimensionId = player.dimension.id;
    endLocation = { ...player.location };
  } catch {
    // 死亡直後などに座標取得できない場合は直前tickの位置を使用
  }

  if (!died && currentDimensionId !== session.dimensionId) {
    cancelMeasurement(
      player,
      "開始時と異なるディメンションにいるため計測をキャンセルしました。",
    );
    return;
  }

  const finalStepDist = Vector3Utils.distance(
    session.lastLocation,
    endLocation,
  );
  const pathDistance = session.pathDistance + finalStepDist;
  const maxTickSpeed = Math.max(session.maxTickSpeed, finalStepDist);

  const elapsedTicks = now - session.startTick;
  const elapsedSeconds = elapsedTicks / TICKS_PER_SECOND;

  const dx = endLocation.x - session.startLocation.x;
  const dy = endLocation.y - session.startLocation.y;
  const dz = endLocation.z - session.startLocation.z;

  const straightDistance = Math.hypot(dx, dy, dz);
  const horizontalDistance = Math.hypot(dx, dz);

  const speed3DMps =
    elapsedSeconds > 0 ? straightDistance / elapsedSeconds : 0;
  const speed3DBpt = elapsedTicks > 0 ? straightDistance / elapsedTicks : 0;
  const speedXZMps =
    elapsedSeconds > 0 ? horizontalDistance / elapsedSeconds : 0;
  const speedXZBpt = elapsedTicks > 0 ? horizontalDistance / elapsedTicks : 0;
  const pathSpeedMps = elapsedSeconds > 0 ? pathDistance / elapsedSeconds : 0;
  const maxSpeedMps = maxTickSpeed * TICKS_PER_SECOND;

  try {
    const titlePrefix = died ? "§c死亡終了 " : "§b";
    player.onScreenDisplay.setTitle(`${titlePrefix}${fmt(speed3DMps, 2)} m/s`, {
      subtitle: `§7${fmt(straightDistance, 2)}m / ${fmt(elapsedSeconds, 2)}s`,
      fadeInDuration: 0,
      stayDuration: 40,
      fadeOutDuration: 10,
    });
    player.playSound(died ? "random.break" : "random.orb", {
      pitch: 1.0,
      volume: 0.8,
    });
  } catch {
    // 切断時などのエラー抑止
  }

  const dySign = dy >= 0 ? "+" : "";
  const airRate =
    session.totalTicks > 0 ? (session.airTicks / session.totalTicks) * 100 : 0;
  const airSeconds = session.airTicks / TICKS_PER_SECOND;
  const lowSpeedRate =
    session.totalTicks > 0
      ? (session.lowSpeedTicks / session.totalTicks) * 100
      : 0;
  const lowSpeedSeconds = session.lowSpeedTicks / TICKS_PER_SECOND;
  const totalDurability =
    session.hookDurabilityConsumed + session.vestDurabilityConsumed;
  const peak20tText =
    session.max20TickSpeed3D !== null && session.max20TickSpeedXZ !== null
      ? `3D ${fmt(session.max20TickSpeed3D, 2)} m/s / 水平 ${fmt(session.max20TickSpeedXZ, 2)} m/s`
      : `- (${PEAK_WINDOW_TICKS}t未満)`;
  const statusSuffix = died ? " §c(死亡により終了)" : "";
  const usedHookshotsText =
    session.usedHookshots.length > 0
      ? session.usedHookshots.join(" -> ")
      : "なし";

  const burstChargeText =
    session.burstChargesConsumed === session.burstChargesTriggered
      ? `${session.burstChargesConsumed}個`
      : `${session.burstChargesConsumed}個 (発動 ${session.burstChargesTriggered}回)`;

  player.sendMessage(`${CHAT_HEAD}[Speed] 計測結果${statusSuffix}`);
  player.sendMessage(
    `${CHAT_BODY}時間: ${fmt(elapsedSeconds, 2)}s (${elapsedTicks}t) | 滞空率: ${fmt(airRate, 1)}% (${fmt(airSeconds, 2)}s) | 低速率: ${fmt(lowSpeedRate, 1)}% (${fmt(lowSpeedSeconds, 2)}s, <=${fmt(LOW_SPEED_THRESHOLD_MPS, 2)} m/s)`,
  );
  player.sendMessage(
    `${CHAT_BODY}直線距離: ${fmt(straightDistance, 2)}m (速度: ${fmt(speed3DMps, 2)} m/s / ${fmt(speed3DBpt, 3)} b/t)`,
  );
  player.sendMessage(
    `${CHAT_BODY}水平距離: ${fmt(horizontalDistance, 2)}m (速度: ${fmt(speedXZMps, 2)} m/s / ${fmt(speedXZBpt, 3)} b/t) | 高低差: ${dySign}${fmt(dy, 2)}m`,
  );
  player.sendMessage(
    `${CHAT_BODY}経路距離: ${fmt(pathDistance, 2)}m (平均: ${fmt(pathSpeedMps, 2)} m/s) | 1t最高: ${fmt(maxSpeedMps, 2)} m/s (${fmt(maxTickSpeed, 3)} b/t)`,
  );
  player.sendMessage(`${CHAT_BODY}20t最高速度: ${peak20tText}`);
  player.sendMessage(
    `${CHAT_BODY}フック: 発射 ${session.hookShots}回 / 着弾 ${session.hookHits}回 | 消費耐久: ${totalDurability} (フック ${session.hookDurabilityConsumed} / ベスト ${session.vestDurabilityConsumed}) | バースト: ${burstChargeText}`,
  );
  player.sendMessage(`${CHAT_BODY}使用フック: ${usedHookshotsText}`);
  player.sendMessage(
    `${CHAT_BODY}被ダメージ: ${fmt(session.totalDamage, 1)} (うち落下: ${fmt(session.fallDamage, 1)})`,
  );
  player.sendMessage(
    `${CHAT_BODY}位置: ${fmtVec(session.startLocation, 2)} -> ${fmtVec(endLocation, 2)}`,
  );
}
