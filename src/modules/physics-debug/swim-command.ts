import {
  BlockPermutation,
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Dimension,
  Player,
  system,
  Vector2,
  Vector3,
  world,
} from "@minecraft/server";
import { MOTION_OWNERS, motionSystem } from "../../core";
import { matchesExpectedInput } from "./airinput-analysis";
import { CHAT_BODY, CHAT_HEAD, fmt, sendSeriesDetail } from "./chat-format";
import { fitLinear1D, isSameLocation } from "./elytra-analysis";

/**
 * 水中泳ぎ（ダッシュ＋W）で視線ピッチ角を変えたときの速度・インパルスを計測するコマンド。
 *
 *   /various_hookshot_addon:swim [ticks] [detail]
 *
 * - ticks: 1 ピッチ角あたりの記録 tick 数（省略時 30、10〜100）
 * - detail: true で tick ごとの vy, vz, spd（x1000 単位）をチャットに出す
 *
 * y=185〜215 のガラス水槽を自動生成し、pitch = -60°, -30°, 0°, +30°, +60°（yaw=0°）で
 * ダッシュ＋W を押し続けたときの終端速度・(v' - 0.8·v)・1次近似を計測します。
 * 計測中にもう一度実行すると打ち切って元の位置・ブロックへ戻します。
 */

const COMMAND_NAME = "various_hookshot_addon:swim";
const TAG = "Swim";
const STRUCTURE_Y = 200;
const TANK_MIN_Y = STRUCTURE_Y - 15;
const TANK_MAX_Y = STRUCTURE_Y + 15;
const DEFAULT_TICKS = 30;
const MIN_TICKS = 10;
const MAX_TICKS = 100;
const PROMPT_WAIT_TICKS = 40;
const SETTLE_TICKS = 16;
const INPUT_WAIT_TIMEOUT = 100;
const INPUT_REMIND_TICK = 20;
const WATER_DRAG = 0.8;
const WATER_BREATHING_TICKS = 20000;
const RESISTANCE_TICKS = 100;

const PITCH_ANGLES = [-60, -30, 0, 30, 60] as const;

interface SavedBlock {
  location: Vector3;
  permutation: BlockPermutation;
}

interface SwimSample {
  tick: number;
  location: Vector3;
  velocity: Vector3;
  pitch: number;
  isInWater: boolean;
  isSwimming: boolean;
  isSprinting: boolean;
  isFlying: boolean;
  isGliding: boolean;
  inputY: number;
  lagLevel: number;
}

interface OriginState {
  location: Vector3;
  rotation: Vector2;
  dimension: Dimension;
}

interface Session {
  pitchIndex: number;
  totalTicks: number;
  detail: boolean;
  origin: OriginState;
  spawnPoint: Vector3;
  savedBlocks: SavedBlock[];
  phase: "prompt_wait" | "settle" | "wait_input" | "measure";
  phaseTicks: number;
  reminded: boolean;
  samples: SwimSample[];
  completedCount: number;
}

const sessions = new Map<string, Session>();
let initialized = false;

function buildTank(
  dimension: Dimension,
  origin: Vector3,
): { spawnPoint: Vector3; savedBlocks: SavedBlock[] } {
  const cx = Math.floor(origin.x);
  const cz = Math.floor(origin.z);
  const minX = cx - 2;
  const maxX = cx + 2;
  const minZ = cz - 2;
  const maxZ = cz + 16;
  const savedBlocks: SavedBlock[] = [];

  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) {
      const isWall = x === minX || x === maxX || z === minZ || z === maxZ;
      for (let y = TANK_MIN_Y; y <= TANK_MAX_Y; y++) {
        const isCap = y === TANK_MIN_Y || y === TANK_MAX_Y;
        const typeId = isWall || isCap ? "minecraft:glass" : "minecraft:water";
        try {
          const b = dimension.getBlock({ x, y, z });
          if (b) {
            savedBlocks.push({ location: { x, y, z }, permutation: b.permutation });
            b.setType(typeId);
          }
        } catch {}
      }
    }
  }

  return {
    spawnPoint: { x: cx + 0.5, y: STRUCTURE_Y, z: cz + 0.5 },
    savedBlocks,
  };
}

function restoreTank(dimension: Dimension, savedBlocks: SavedBlock[]): void {
  for (let i = savedBlocks.length - 1; i >= 0; i--) {
    const entry = savedBlocks[i];
    try {
      dimension.getBlock(entry.location)?.setPermutation(entry.permutation);
    } catch {}
  }
}

function teleportToTank(player: Player, origin: OriginState, spawnPoint: Vector3, pitch: number): boolean {
  try {
    player.teleport(spawnPoint, {
      dimension: origin.dimension,
      rotation: { x: pitch, y: 0 },
      keepVelocity: false,
      checkForBlocks: false,
    });
    motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
    try {
      player.clearVelocity();
    } catch {}
    try {
      player.setRotation({ x: pitch, y: 0 });
    } catch {}
    return true;
  } catch (e) {
    player.sendMessage(`${CHAT_HEAD}[${TAG}] TP失敗: ${String(e)}`);
    return false;
  }
}

function restoreOrigin(player: Player, origin: OriginState): void {
  try {
    player.teleport(origin.location, {
      dimension: origin.dimension,
      rotation: origin.rotation,
      keepVelocity: false,
    });
    motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
    try {
      player.clearVelocity();
    } catch {}
    player.addEffect("resistance", RESISTANCE_TICKS, { amplifier: 4, showParticles: false });
  } catch {}
}

function sendPrompt(player: Player, session: Session): void {
  const pitch = PITCH_ANGLES[session.pitchIndex];
  if (pitch === undefined) return;
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] (${session.pitchIndex + 1}/${PITCH_ANGLES.length}) ` +
      `pitch=${pitch}° で 【 ダッシュ＋W 】を押し続けてください → 2秒後にTPします`,
  );
}

function reportPitch(player: Player, pitchTarget: number, samples: SwimSample[], detail: boolean): void {
  const n = samples.length;
  const stale = samples.map((s, k) => k > 0 && isSameLocation(samples[k - 1].location, s.location));
  const suspect = samples.map(
    (_, k) => stale[k] || (k > 0 && stale[k - 1]) || (k + 1 < n && stale[k + 1]),
  );

  const ys0: number[] = [];
  const ys1: number[] = [];
  const zs0: number[] = [];
  const zs1: number[] = [];
  let iySum = 0;
  let izSum = 0;
  let iNormSum = 0;
  let dxSum = 0;
  let dxCount = 0;
  let stalePairs = 0;
  let swimTicks = 0;
  let spTicks = 0;
  let lagMin = Infinity;
  let lagMax = -Infinity;
  let lagNonZero = 0;
  let pitchSum = 0;

  for (const s of samples) {
    if (s.isSwimming) swimTicks++;
    if (s.isSprinting) spTicks++;
    if (s.lagLevel < lagMin) lagMin = s.lagLevel;
    if (s.lagLevel > lagMax) lagMax = s.lagLevel;
    if (s.lagLevel > 0) lagNonZero++;
    pitchSum += s.pitch;
  }

  for (let i = 0; i + 1 < n; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    if (!s0.isInWater || !s1.isInWater || s0.isFlying || s1.isFlying || s1.tick !== s0.tick + 1) continue;
    if (suspect[i] || suspect[i + 1]) {
      stalePairs++;
      continue;
    }
    ys0.push(s0.velocity.y);
    ys1.push(s1.velocity.y);
    zs0.push(s0.velocity.z);
    zs1.push(s1.velocity.z);
    const iy = s1.velocity.y - WATER_DRAG * s0.velocity.y;
    const iz = s1.velocity.z - WATER_DRAG * s0.velocity.z;
    iySum += iy;
    izSum += iz;
    iNormSum += Math.hypot(iy, iz);
    const spd1 = Math.hypot(s1.velocity.x, s1.velocity.y, s1.velocity.z);
    if (spd1 >= 0.02) {
      const dx = Math.hypot(
        s1.location.x - s0.location.x,
        s1.location.y - s0.location.y,
        s1.location.z - s0.location.z,
      );
      dxSum += dx / spd1;
      dxCount++;
    }
  }

  const count = ys0.length;
  if (count === 0) {
    player.sendMessage(`${CHAT_BODY}pitch=${pitchTarget}° 有効ペアなし (stale=${stalePairs})`);
    return;
  }

  const fitY = fitLinear1D(ys0, ys1);
  const fitZ = fitLinear1D(zs0, zs1);
  const last = samples[n - 1].velocity;
  const endVh = Math.hypot(last.x, last.z);
  const endSpd = Math.hypot(last.x, last.y, last.z);
  const meanPitch = pitchSum / n;

  const fitYStr = fitY ? `ay=${fmt(fitY.a, 4)},by=${fmt(fitY.b, 4)}` : "ay=-";
  const fitZStr = fitZ ? `az=${fmt(fitZ.a, 4)},bz=${fmt(fitZ.b, 4)}` : "az=-";
  const dxStr = dxCount > 0 ? ` dx/v=${fmt(dxSum / dxCount, 4)}` : "";
  const lagStr = `lag=${lagMin === Infinity ? 0 : lagMin}..${lagMax === -Infinity ? 0 : lagMax}(>${lagNonZero},st=${stalePairs})`;

  player.sendMessage(
    `${CHAT_BODY}pitch=${meanPitch.toFixed(1)}° n=${count} | ` +
      `end=(vh:${fmt(endVh, 3)},vy:${fmt(last.y, 3)},spd:${fmt(endSpd, 3)}) | ` +
      `I0.8=(y:${fmt(iySum / count, 4)},z:${fmt(izSum / count, 4)},|I|:${fmt(iNormSum / count, 4)}) | ` +
      `${fitYStr} ${fitZStr}${dxStr} sw=${swimTicks} sp=${spTicks} ${lagStr}`,
  );

  if (detail) {
    sendSeriesDetail(player, TAG, `pitch=${pitchTarget}° vy, vz, spd (x1000)`, [
      { label: "vy ", values: samples.map((s) => s.velocity.y) },
      { label: "vz ", values: samples.map((s) => s.velocity.z) },
      { label: "spd", values: samples.map((s) => Math.hypot(s.velocity.x, s.velocity.y, s.velocity.z)) },
    ]);
  }
}

function finishSession(player: Player, session: Session, reason?: string): void {
  sessions.delete(player.id);
  restoreOrigin(player, session.origin);
  restoreTank(session.origin.dimension, session.savedBlocks);
  try {
    player.removeEffect("water_breathing");
  } catch {}

  const head = reason ? `${CHAT_HEAD}[${TAG}] ${reason}` : `${CHAT_HEAD}[${TAG}] 計測完了`;
  if (reason && session.samples.length >= 2) {
    const pitch = PITCH_ANGLES[session.pitchIndex];
    if (pitch !== undefined) {
      reportPitch(player, pitch, session.samples, session.detail);
      session.completedCount++;
    }
  }
  player.sendMessage(`${head}: ${session.completedCount}/${PITCH_ANGLES.length} パターン完了`);
}

function advancePitch(player: Player, session: Session): void {
  const pitch = PITCH_ANGLES[session.pitchIndex];
  if (pitch !== undefined && session.samples.length >= 2) {
    reportPitch(player, pitch, session.samples, session.detail);
    session.completedCount++;
  }

  session.pitchIndex++;
  if (session.pitchIndex >= PITCH_ANGLES.length) {
    finishSession(player, session);
    return;
  }

  session.phase = "prompt_wait";
  session.phaseTicks = 0;
  session.reminded = false;
  session.samples = [];
  sendPrompt(player, session);
}

function stepSession(player: Player, session: Session): void {
  const targetPitch = PITCH_ANGLES[session.pitchIndex];
  if (targetPitch === undefined) {
    finishSession(player, session);
    return;
  }

  if (session.phase === "prompt_wait") {
    session.phaseTicks++;
    if (session.phaseTicks >= PROMPT_WAIT_TICKS) {
      if (!teleportToTank(player, session.origin, session.spawnPoint, targetPitch)) {
        finishSession(player, session, "TP失敗のため中止しました");
        return;
      }
      session.phase = "settle";
      session.phaseTicks = 0;
    }
    return;
  }

  if (session.phase === "settle") {
    if (player.isFlying || player.isGliding) {
      finishSession(player, session, "飛行または滑空状態のため中断しました");
      return;
    }
    session.phaseTicks++;
    if (session.phaseTicks >= SETTLE_TICKS) {
      session.phase = "wait_input";
      session.phaseTicks = 0;
      session.reminded = false;
    }
    return;
  }

  if (session.phase === "wait_input") {
    if (player.isFlying || player.isGliding) {
      finishSession(player, session, "飛行または滑空状態のため中断しました");
      return;
    }
    const mv = player.inputInfo.getMovementVector();
    if (
      player.isInWater &&
      matchesExpectedInput(mv, { x: 0, y: 1 }) &&
      (player.isSwimming || player.isSprinting)
    ) {
      session.phase = "measure";
      session.phaseTicks = 0;
      session.samples = [];
      player.sendMessage(`${CHAT_HEAD}[${TAG}] pitch=${targetPitch}° 記録開始 (${session.totalTicks}t)`);
      return;
    }

    session.phaseTicks++;
    if (!session.reminded && session.phaseTicks >= INPUT_REMIND_TICK) {
      session.reminded = true;
      player.sendMessage(`${CHAT_HEAD}[${TAG}] ${CHAT_BODY}入力待ち: ダッシュ＋W を押し続けてください`);
    }
    if (session.phaseTicks >= INPUT_WAIT_TIMEOUT) {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}pitch=${targetPitch}° 入力待ちタイムアウト（そのまま記録します）`,
      );
      session.phase = "measure";
      session.phaseTicks = 0;
      session.samples = [];
    }
    return;
  }

  // measure phase
  if (!player.isInWater || player.isFlying || player.isGliding) {
    if (session.samples.length >= 2) {
      advancePitch(player, session);
    } else {
      finishSession(player, session, "水中から外れたため中断しました");
    }
    return;
  }

  session.samples.push({
    tick: session.phaseTicks,
    location: { ...player.location },
    velocity: player.getVelocity(),
    pitch: player.getRotation().x,
    isInWater: player.isInWater,
    isSwimming: player.isSwimming,
    isSprinting: player.isSprinting,
    isFlying: player.isFlying,
    isGliding: player.isGliding,
    inputY: player.inputInfo.getMovementVector().y,
    lagLevel: motionSystem.getLagLevel(player),
  });

  session.phaseTicks++;
  if (session.phaseTicks >= session.totalTicks) {
    advancePitch(player, session);
  }
}

/**
 * 水中泳ぎ（ダッシュ＋W）の視線角度別計測コマンドを登録します。
 */
export function initSwimCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "水中泳ぎ（ダッシュ＋W）で視線ピッチ角別の速度・インパルスを計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "detail", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, ticksParam?: number, detailParam?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }

        system.run(() => {
          if (!player.isValid) return;

          const running = sessions.get(player.id);
          if (running) {
            finishSession(player, running, "計測を打ち切りました");
            return;
          }

          if (player.isFlying) {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}クリエイティブ飛行を解除してから実行してください`,
            );
            return;
          }

          const totalTicks = Math.min(
            MAX_TICKS,
            Math.max(MIN_TICKS, Math.floor(ticksParam ?? DEFAULT_TICKS)),
          );
          const detail = detailParam ?? false;

          const originState: OriginState = {
            location: { ...player.location },
            rotation: player.getRotation(),
            dimension: player.dimension,
          };
          const { spawnPoint, savedBlocks } = buildTank(player.dimension, originState.location);
          try {
            player.addEffect("water_breathing", WATER_BREATHING_TICKS, {
              amplifier: 0,
              showParticles: false,
            });
          } catch {}

          const session: Session = {
            pitchIndex: 0,
            totalTicks,
            detail,
            origin: originState,
            spawnPoint,
            savedBlocks,
            phase: "prompt_wait",
            phaseTicks: 0,
            reminded: false,
            samples: [],
            completedCount: 0,
          };
          sessions.set(player.id, session);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 開始 (${PITCH_ANGLES.length} ピッチ × ${totalTicks}t${detail ? ", detail" : ""})`,
          );
          sendPrompt(player, session);
        });

        return { status: CustomCommandStatus.Success };
      },
    );
  });

  system.runInterval(() => {
    if (sessions.size === 0) return;
    for (const player of world.getAllPlayers()) {
      const session = sessions.get(player.id);
      if (session) stepSession(player, session);
    }
    for (const id of sessions.keys()) {
      if (!world.getEntity(id)) sessions.delete(id);
    }
  }, 1);
}
