import {
  BlockPermutation,
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Dimension,
  EquipmentSlot,
  Player,
  system,
  Vector2,
  Vector3,
  world,
} from "@minecraft/server";
import { MOTION_OWNERS, motionSystem } from "../../core";
import { getEquipmentItem } from "../../lib/addon-utils/item/equipment.utils";
import { isInputButtonPressed } from "../../lib/addon-utils/player/player.utils";
import {
  AirInputReport,
  AirInputSample,
  analyzeAirInputSamples,
  ExpectedInputSign,
  hasAirInputReachedEquilibrium,
  InputMedium,
  matchesExpectedInput,
  MEDIUM_HORIZONTAL_DRAG,
} from "./airinput-analysis";
import { CHAT_BODY, CHAT_HEAD, fmt, sendSeriesDetail } from "./chat-format";

/**
 * 媒質別の移動入力（WASD・ジャンプ・スニーク・ダッシュ）インパルス計測コマンド群。
 *
 * - /various_hookshot_addon:airinput [pattern] [stance] [ticks] [detail]     … 空中（y=5000 自由落下）
 * - /various_hookshot_addon:groundinput [pattern] [stance] [ticks] [detail]  … 地上（y=200 石足場）
 * - /various_hookshot_addon:waterinput [ticks] [detail]                      … 水中非接地（50m 水槽、無入力/ジャンプ/スニーク/視線/WASD、釣り合いまで）
 * - /various_hookshot_addon:waterground [pattern] [stance] [ticks] [detail]  … 水中接地（y=200 水槽底面）
 */

const TAG_MAP: Record<InputMedium, string> = {
  air: "AirInput",
  ground: "GroundInput",
  water: "WaterInput",
  water_ground: "WaterGround",
};
const PATTERN_ENUM = "various_hookshot_addon:moveinput_pattern";
const PATTERN_VALUES = ["all", "none", "W", "A", "S", "D", "WA", "WD", "SA", "SD"] as const;
type PatternName = (typeof PATTERN_VALUES)[number];

const STANCE_ENUM = "various_hookshot_addon:moveinput_stance";
const STANCE_VALUES = ["normal", "sprint", "sneak", "jump", "normal_sneak", "both", "all"] as const;
type StanceArg = (typeof STANCE_VALUES)[number];
type SingleStance = "normal" | "sprint" | "sneak" | "jump";

const MEASURE_ALTITUDE = 5000;
const STRUCTURE_Y = 200;
const WATER_HALF_XZ = 10;
const WATER_MIN_Y = STRUCTURE_Y - 25;
const WATER_MAX_Y = STRUCTURE_Y + 25;
const WATER_BUILD_LAYERS_PER_TICK = 10;
const DEFAULT_TICKS = 30;
const DEFAULT_WATER_TICKS = 150;
const MIN_TICKS = 10;
const MAX_TICKS = 200;
const PROMPT_WAIT_TICKS = 40;
const SETTLE_TICKS = 16;
const INPUT_WAIT_TIMEOUT = 100;
const INPUT_REMIND_TICK = 20;
const RESISTANCE_TICKS = 100;
const WATER_BREATHING_TICKS = 20000;

interface InputPattern {
  name: Exclude<PatternName, "all">;
  prompt: string;
  expected: ExpectedInputSign;
}

interface RunTask {
  pattern: InputPattern;
  stance: SingleStance;
  pitch: number;
  label: string;
  prompt: string;
}

const INPUT_PATTERNS: InputPattern[] = [
  { name: "none", prompt: "無入力（何も押さない）", expected: { x: 0, y: 0 } },
  { name: "W", prompt: "W（前）", expected: { x: 0, y: 1 } },
  { name: "A", prompt: "A（左）", expected: { x: 1, y: 0 } },
  { name: "S", prompt: "S（後）", expected: { x: 0, y: -1 } },
  { name: "D", prompt: "D（右）", expected: { x: -1, y: 0 } },
  { name: "WA", prompt: "W+A（左前）", expected: { x: 1, y: 1 } },
  { name: "WD", prompt: "W+D（右前）", expected: { x: -1, y: 1 } },
  { name: "SA", prompt: "S+A（左後）", expected: { x: 1, y: -1 } },
  { name: "SD", prompt: "S+D（右後）", expected: { x: -1, y: -1 } },
];

interface OriginState {
  location: Vector3;
  rotation: Vector2;
  dimension: Dimension;
}

interface SavedBlock {
  location: Vector3;
  permutation: BlockPermutation;
}

interface Session {
  medium: InputMedium;
  tasks: RunTask[];
  taskIndex: number;
  totalTicks: number;
  detail: boolean;
  origin: OriginState;
  spawnPoint: Vector3;
  savedBlocks: SavedBlock[];
  buildNextY: number;
  phase: "building" | "prompt_wait" | "settle" | "wait_input" | "recenter_settle" | "measure";
  phaseTicks: number;
  reminded: boolean;
  samples: AirInputSample[];
  completedCount: number;
}

const sessions = new Map<string, Session>();
const registeredMedia = new Set<InputMedium>();
let enumsRegistered = false;
let intervalStarted = false;

function tagOf(medium: InputMedium): string {
  return TAG_MAP[medium];
}

function hasAnyArmorEquipped(player: Player): boolean {
  const slots = [EquipmentSlot.Head, EquipmentSlot.Chest, EquipmentSlot.Legs, EquipmentSlot.Feet];
  return slots.some((slot) => getEquipmentItem(player, slot) !== undefined);
}

function getFallbackAltitudes(origin: OriginState): number[] {
  const maxY = origin.dimension.heightRange.max;
  return [
    Math.max(MEASURE_ALTITUDE, origin.location.y),
    Math.max(2000, origin.location.y),
    Math.max(maxY + 1000, origin.location.y),
    Math.max(maxY + 320, origin.location.y),
  ];
}

function setTempBlock(
  dimension: Dimension,
  location: Vector3,
  typeId: string,
  savedBlocks: SavedBlock[],
): void {
  try {
    const block = dimension.getBlock(location);
    if (!block) return;
    savedBlocks.push({ location, permutation: block.permutation });
    block.setType(typeId);
  } catch {}
}

function buildTestStructure(
  dimension: Dimension,
  origin: Vector3,
  medium: InputMedium,
): { spawnPoint: Vector3; savedBlocks: SavedBlock[] } {
  const cx = Math.floor(origin.x);
  const cz = Math.floor(origin.z);
  const savedBlocks: SavedBlock[] = [];

  if (medium === "ground") {
    // 移動先（+Z 前進・-X 右移動）を十分に含む石の足場と上の空間を作る
    for (let x = cx - 12; x <= cx + 3; x++) {
      for (let z = cz - 2; z <= cz + 18; z++) {
        setTempBlock(dimension, { x, y: STRUCTURE_Y - 1, z }, "minecraft:stone", savedBlocks);
        for (let y = STRUCTURE_Y; y <= STRUCTURE_Y + 2; y++) {
          const b = dimension.getBlock({ x, y, z });
          if (b && b.typeId !== "minecraft:air") {
            setTempBlock(dimension, { x, y, z }, "minecraft:air", savedBlocks);
          }
        }
      }
    }
    return {
      spawnPoint: { x: cx + 0.5, y: STRUCTURE_Y, z: cz + 0.5 },
      savedBlocks,
    };
  }

  if (medium === "water") {
    // 50m 深さの水槽は building フェーズで分割生成するため、ここでは中心座標だけ返す
    return {
      spawnPoint: { x: cx + 0.5, y: STRUCTURE_Y, z: cz + 0.5 },
      savedBlocks,
    };
  }

  if (medium === "water_ground") {
    const minX = cx - 20;
    const maxX = cx + 6;
    const minZ = cz - 4;
    const maxZ = cz + 25;
    const floorY = STRUCTURE_Y - 1;
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        setTempBlock(dimension, { x, y: floorY, z }, "minecraft:stone", savedBlocks);
        const isWall = x === minX || x === maxX || z === minZ || z === maxZ;
        for (let y = floorY + 1; y <= STRUCTURE_Y + 3; y++) {
          setTempBlock(
            dimension,
            { x, y, z },
            isWall ? "minecraft:glass" : "minecraft:water",
            savedBlocks,
          );
        }
      }
    }
    return {
      spawnPoint: { x: cx + 0.5, y: STRUCTURE_Y, z: cz + 0.5 },
      savedBlocks,
    };
  }

  return { spawnPoint: origin, savedBlocks };
}

function buildWaterTankSlice(
  dimension: Dimension,
  origin: Vector3,
  yStart: number,
  yEnd: number,
  savedBlocks: SavedBlock[],
): void {
  const cx = Math.floor(origin.x);
  const cz = Math.floor(origin.z);
  const minX = cx - WATER_HALF_XZ;
  const maxX = cx + WATER_HALF_XZ;
  const minZ = cz - WATER_HALF_XZ;
  const maxZ = cz + WATER_HALF_XZ;

  for (let y = yStart; y <= yEnd; y++) {
    const isCap = y === WATER_MIN_Y || y === WATER_MAX_Y;
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        const isWall = x === minX || x === maxX || z === minZ || z === maxZ;
        setTempBlock(
          dimension,
          { x, y, z },
          isWall || isCap ? "minecraft:glass" : "minecraft:water",
          savedBlocks,
        );
      }
    }
  }
}

function restoreTestStructure(dimension: Dimension, savedBlocks: SavedBlock[]): void {
  for (let i = savedBlocks.length - 1; i >= 0; i--) {
    const entry = savedBlocks[i];
    try {
      const block = dimension.getBlock(entry.location);
      block?.setPermutation(entry.permutation);
    } catch {}
  }
}

function teleportForMedium(
  player: Player,
  origin: OriginState,
  spawnPoint: Vector3,
  medium: InputMedium,
  pitch = 0,
): number | null {
  if (medium !== "air") {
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
      return spawnPoint.y;
    } catch (e) {
      player.sendMessage(`${CHAT_HEAD}[${tagOf(medium)}] TP失敗: ${String(e)}`);
      return null;
    }
  }

  let lastError: unknown = null;
  for (const y of getFallbackAltitudes(origin)) {
    try {
      player.teleport(
        { x: origin.location.x, y, z: origin.location.z },
        { dimension: origin.dimension, rotation: { x: 0, y: 0 }, keepVelocity: false, checkForBlocks: false },
      );
      motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
      try {
        player.clearVelocity();
      } catch {}
      try {
        player.setRotation({ x: 0, y: 0 });
      } catch {}
      return y;
    } catch (e) {
      lastError = e;
    }
  }
  player.sendMessage(`${CHAT_HEAD}[${tagOf(medium)}] TP失敗: ${String(lastError)}`);
  return null;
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

function startTaskPrompt(player: Player, session: Session): void {
  const task = session.tasks[session.taskIndex];
  if (!task) return;
  const tag = tagOf(session.medium);
  if (session.medium === "water") {
    const y = teleportForMedium(player, session.origin, session.spawnPoint, session.medium, task.pitch);
    if (y === null) {
      finishSession(player, session, "TP失敗のため中止しました");
      return;
    }
    session.phase = "prompt_wait";
    session.phaseTicks = 0;
    session.reminded = false;
    session.samples = [];
    player.sendMessage(
      `${CHAT_HEAD}[${tag}] (${session.taskIndex + 1}/${session.tasks.length}) ` +
        `水中中心TP (${task.label}): §a§l【 ${task.prompt} 】§r${CHAT_BODY}にしてください（2秒後に計測開始）`,
    );
    return;
  }
  session.phase = "prompt_wait";
  session.phaseTicks = 0;
  session.reminded = false;
  session.samples = [];
  player.sendMessage(
    `${CHAT_HEAD}[${tag}] (${session.taskIndex + 1}/${session.tasks.length}) ` +
      `§a§l【 ${task.prompt} 】§r${CHAT_BODY}にしてください → 2秒後にTPします`,
  );
}

function sendDetail(player: Player, name: string, samples: AirInputSample[], medium: InputMedium): void {
  if (samples.length < 2) return;
  const drag = MEDIUM_HORIZONTAL_DRAG[medium];
  const vxVals: number[] = [];
  const vzVals: number[] = [];
  const ixVals: Array<number | string> = [];
  const izVals: Array<number | string> = [];

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    vxVals.push(s.velocity.x);
    vzVals.push(s.velocity.z);
    if (i === 0) {
      ixVals.push("-");
      izVals.push("-");
    } else {
      const prev = samples[i - 1];
      ixVals.push(s.velocity.x - drag * prev.velocity.x);
      izVals.push(s.velocity.z - drag * prev.velocity.z);
    }
  }

  sendSeriesDetail(player, tagOf(medium), `${name} vx, vz, ix, iz (x1000)`, [
    { label: "vx", values: vxVals },
    { label: "vz", values: vzVals },
    { label: "ix", values: ixVals },
    { label: "iz", values: izVals },
  ]);
}

function formatReportLine(task: RunTask, r: AirInputReport, medium: InputMedium): string {
  if (r.count === 0) {
    return `${CHAT_BODY}${task.label} 有効ペアなし (stale=${r.stalePairs}, mismatch=${r.mismatchPairs})`;
  }
  const ix = r.ix ? fmt(r.ix.mean, 4) : "-";
  const iz = r.iz ? fmt(r.iz.mean, 4) : "-";
  const iNorm = r.iNorm ? `${fmt(r.iNorm.mean, 4)}(${fmt(r.iNorm.min, 3)}..${fmt(r.iNorm.max, 3)})` : "-";
  const fitX = r.fitX ? `ax=${fmt(r.fitX.a, 4)},bx=${fmt(r.fitX.b, 4)}` : "ax=-";
  const fitZ = r.fitZ ? `az=${fmt(r.fitZ.a, 4)},bz=${fmt(r.fitZ.b, 4)}` : "az=-";
  const dxStr = r.dxVelRatio ? ` dx/v=${fmt(r.dxVelRatio.mean, 4)}` : "";
  const stanceStr = ` sp=${r.sprintTicks} sn=${r.sneakTicks}`;
  const vertStr =
    medium === "water"
      ? ` | vy=${fmt(r.endVel.y, 4)} iy=${r.iy ? fmt(r.iy.mean, 4) : "-"} ${r.fitY ? `ay=${fmt(r.fitY.a, 4)},by=${fmt(r.fitY.b, 4)}` : "ay=-"}`
      : "";
  return (
    `${CHAT_BODY}${task.label} n=${r.count} in=(${fmt(r.inputMean.x, 2)},${fmt(r.inputMean.y, 2)}) | ` +
    `I=(${ix},${iz}) |I|=${iNorm} | ${fitX} ${fitZ}${vertStr}${dxStr}${stanceStr} ` +
    `lag=${r.lag.min}..${r.lag.max}(>${r.lag.nonZero},st=${r.stalePairs},mis=${r.mismatchPairs})`
  );
}

function finishSession(player: Player, session: Session, reason?: string): void {
  sessions.delete(player.id);
  restoreOrigin(player, session.origin);
  if (session.savedBlocks.length > 0) {
    restoreTestStructure(session.origin.dimension, session.savedBlocks);
  }
  if (session.medium === "water" || session.medium === "water_ground") {
    try {
      player.removeEffect("water_breathing");
    } catch {}
  }

  const tag = tagOf(session.medium);
  const head = reason ? `${CHAT_HEAD}[${tag}] ${reason}` : `${CHAT_HEAD}[${tag}] 計測完了`;
  if (reason && session.samples.length >= 2) {
    const cur = session.tasks[session.taskIndex];
    if (cur) {
      const report = analyzeAirInputSamples(session.samples, cur.pattern.expected, session.medium);
      player.sendMessage(formatReportLine(cur, report, session.medium));
      if (session.detail) sendDetail(player, cur.label, session.samples, session.medium);
      session.completedCount++;
    }
  }
  player.sendMessage(`${head}: ${session.completedCount}/${session.tasks.length} パターン完了`);
}

function advancePattern(player: Player, session: Session): void {
  const cur = session.tasks[session.taskIndex];
  if (cur && session.samples.length >= 2) {
    const report = analyzeAirInputSamples(session.samples, cur.pattern.expected, session.medium);
    player.sendMessage(formatReportLine(cur, report, session.medium));
    if (session.detail) sendDetail(player, cur.label, session.samples, session.medium);
    session.completedCount++;
  }

  session.taskIndex++;
  if (session.taskIndex >= session.tasks.length) {
    finishSession(player, session);
    return;
  }

  startTaskPrompt(player, session);
}

function matchesTaskStance(player: Player, task: RunTask): boolean {
  if (task.stance === "sprint") return player.isSprinting;
  if (task.stance === "sneak") return player.isSneaking || isInputButtonPressed(player, "Sneak");
  if (task.stance === "jump") return isInputButtonPressed(player, "Jump") || player.isJumping;
  return true;
}

function isPlayerInTargetMedium(player: Player, medium: InputMedium): boolean {
  if (player.isFlying || player.isGliding) return false;
  switch (medium) {
    case "air":
      return !player.isOnGround && !player.isInWater;
    case "ground":
      return player.isOnGround && !player.isInWater;
    case "water":
      return player.isInWater && !player.isOnGround;
    case "water_ground":
      return player.isInWater && player.isOnGround;
  }
}

function stepSession(player: Player, session: Session): void {
  const curTask = session.tasks[session.taskIndex];
  if (!curTask) {
    finishSession(player, session);
    return;
  }

  if (session.phase === "building") {
    const yEnd = Math.min(WATER_MAX_Y, session.buildNextY + WATER_BUILD_LAYERS_PER_TICK - 1);
    buildWaterTankSlice(
      session.origin.dimension,
      session.origin.location,
      session.buildNextY,
      yEnd,
      session.savedBlocks,
    );
    session.buildNextY = yEnd + 1;
    if (session.buildNextY > WATER_MAX_Y) {
      startTaskPrompt(player, session);
    }
    return;
  }

  if (session.phase === "prompt_wait") {
    session.phaseTicks++;
    if (session.phaseTicks >= PROMPT_WAIT_TICKS) {
      if (session.medium === "water") {
        // 水中スタートなので 2 秒猶予のあとそのまま入力確認へ進む
        session.phase = "wait_input";
        session.phaseTicks = 0;
        session.reminded = false;
        return;
      }
      const y = teleportForMedium(
        player,
        session.origin,
        session.spawnPoint,
        session.medium,
        curTask.pitch,
      );
      if (y === null) {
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
    const tag = tagOf(session.medium);
    if (
      isPlayerInTargetMedium(player, session.medium) &&
      matchesExpectedInput(mv, curTask.pattern.expected) &&
      matchesTaskStance(player, curTask)
    ) {
      if (session.medium === "water") {
        try {
          player.teleport(session.spawnPoint, {
            dimension: session.origin.dimension,
            rotation: { x: curTask.pitch, y: 0 },
            keepVelocity: false,
            checkForBlocks: false,
          });
          motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
          try {
            player.clearVelocity();
          } catch {}
        } catch {}
        session.phase = "recenter_settle";
        session.phaseTicks = 0;
        session.samples = [];
        return;
      }
      session.phase = "measure";
      session.phaseTicks = 0;
      session.samples = [];
      player.sendMessage(`${CHAT_HEAD}[${tag}] ${curTask.label} 記録開始 (${session.totalTicks}t)`);
      return;
    }

    session.phaseTicks++;
    if (!session.reminded && session.phaseTicks >= INPUT_REMIND_TICK) {
      session.reminded = true;
      player.sendMessage(
        `${CHAT_HEAD}[${tag}] ${CHAT_BODY}入力待ち: §a§l【 ${curTask.prompt} 】§r${CHAT_BODY}を押してください`,
      );
    }
    if (session.phaseTicks >= INPUT_WAIT_TIMEOUT) {
      player.sendMessage(
        `${CHAT_HEAD}[${tag}] ${CHAT_BODY}${curTask.label} 入力一致待ちタイムアウト（そのまま記録します）`,
      );
      session.phase = "measure";
      session.phaseTicks = 0;
      session.samples = [];
    }
    return;
  }

  if (session.phase === "recenter_settle") {
    if (!isPlayerInTargetMedium(player, session.medium)) {
      finishSession(player, session, `媒質(${session.medium})から外れたため中断しました`);
      return;
    }
    session.phaseTicks++;
    if (session.phaseTicks >= 2) {
      session.phase = "measure";
      session.phaseTicks = 0;
      player.sendMessage(
        `${CHAT_HEAD}[${tagOf(session.medium)}] ${curTask.label} 記録開始 (${session.totalTicks}t)`,
      );
    }
    return;
  }

  // measure phase
  if (!isPlayerInTargetMedium(player, session.medium)) {
    if (session.samples.length >= 2) {
      advancePattern(player, session);
    } else {
      finishSession(player, session, `媒質(${session.medium})から外れたため中断しました`);
    }
    return;
  }

  session.samples.push({
    tick: session.phaseTicks,
    location: { ...player.location },
    velocity: player.getVelocity(),
    input: player.inputInfo.getMovementVector(),
    isOnGround: player.isOnGround,
    isInWater: player.isInWater,
    isFlying: player.isFlying,
    isGliding: player.isGliding,
    isSprinting: player.isSprinting,
    isSneaking: player.isSneaking || isInputButtonPressed(player, "Sneak"),
    lagLevel: motionSystem.getLagLevel(player),
  });

  session.phaseTicks++;
  if (session.medium === "water" && hasAirInputReachedEquilibrium(session.samples)) {
    advancePattern(player, session);
    return;
  }
  if (session.phaseTicks >= session.totalTicks) {
    advancePattern(player, session);
  }
}

const SPRINT_PATTERNS = new Set<InputPattern["name"]>(["W", "WA", "WD"]);

function buildWaterDefaultTasks(): RunTask[] {
  const byName = (name: InputPattern["name"]) => INPUT_PATTERNS.find((p) => p.name === name)!;
  const none = byName("none");
  return [
    { pattern: none, stance: "normal", pitch: 0, label: "none@0°", prompt: none.prompt },
    { pattern: none, stance: "jump", pitch: 0, label: "jump@0°", prompt: "ジャンプ（上昇）押し続け" },
    { pattern: none, stance: "jump", pitch: -60, label: "jump@-60°", prompt: "ジャンプ（上昇）押し続け" },
    { pattern: none, stance: "jump", pitch: 60, label: "jump@+60°", prompt: "ジャンプ（上昇）押し続け" },
    { pattern: none, stance: "sneak", pitch: 0, label: "sneak:none@0°", prompt: "スニーク（沈下）のみ押し続け" },
    { pattern: none, stance: "sneak", pitch: -60, label: "sneak:none@-60°", prompt: "スニーク（沈下）のみ押し続け" },
    { pattern: none, stance: "sneak", pitch: 60, label: "sneak:none@+60°", prompt: "スニーク（沈下）のみ押し続け" },
    { pattern: byName("W"), stance: "sneak", pitch: 0, label: "sneak:W@0°", prompt: "スニーク＋W" },
    { pattern: byName("A"), stance: "sneak", pitch: 0, label: "sneak:A@0°", prompt: "スニーク＋A" },
    { pattern: byName("S"), stance: "sneak", pitch: 0, label: "sneak:S@0°", prompt: "スニーク＋S" },
    { pattern: byName("D"), stance: "sneak", pitch: 0, label: "sneak:D@0°", prompt: "スニーク＋D" },
  ];
}

function buildTasks(patterns: InputPattern[], stanceArg: StanceArg): RunTask[] {
  const stances: SingleStance[] =
    stanceArg === "all"
      ? ["normal", "sprint", "sneak"]
      : stanceArg === "both"
        ? ["sprint", "sneak"]
        : stanceArg === "normal_sneak"
          ? ["normal", "sneak"]
          : [stanceArg];

  const tasks: RunTask[] = [];
  for (const stance of stances) {
    for (const pattern of patterns) {
      if (stance === "sprint" && !SPRINT_PATTERNS.has(pattern.name)) continue;
      const prefix = stance === "normal" ? "" : `${stance}:`;
      const promptPrefix =
        stance === "sprint"
          ? "ダッシュしながら "
          : stance === "sneak"
            ? "スニークしながら "
            : stance === "jump"
              ? "ジャンプしながら "
              : "";
      tasks.push({
        pattern,
        stance,
        pitch: 0,
        label: `${prefix}${pattern.name}`,
        prompt: `${promptPrefix}${pattern.prompt}`,
      });
    }
  }
  return tasks;
}

function startMediumSession(
  player: Player,
  medium: InputMedium,
  patternParam?: string,
  stanceParam?: string,
  ticksParam?: number,
  detailParam?: boolean,
): void {
  if (!player.isValid) return;

  const tag = tagOf(medium);
  const running = sessions.get(player.id);
  if (running) {
    finishSession(player, running, "計測を打ち切りました");
    return;
  }

  if (player.isFlying) {
    player.sendMessage(
      `${CHAT_HEAD}[${tag}] ${CHAT_BODY}クリエイティブ飛行を解除してから実行してください`,
    );
    return;
  }

  if (hasAnyArmorEquipped(player)) {
    player.sendMessage(
      `${CHAT_HEAD}[${tag}] ${CHAT_BODY}注意: 装備が付いています（無装備計測を推奨）`,
    );
  }

  const patName: PatternName = (PATTERN_VALUES as readonly string[]).includes(patternParam ?? "")
    ? (patternParam as PatternName)
    : "all";
  const defaultStance: StanceArg =
    medium === "air" ? "normal" : medium === "ground" ? "all" : "normal_sneak";
  const stanceArg: StanceArg = (STANCE_VALUES as readonly string[]).includes(stanceParam ?? "")
    ? (stanceParam as StanceArg)
    : defaultStance;
  const patterns =
    patName !== "all"
      ? INPUT_PATTERNS.filter((p) => p.name === patName)
      : medium === "air"
        ? INPUT_PATTERNS
        : INPUT_PATTERNS.filter((p) => p.name === "W" || p.name === "D");

  const useWaterPreset = medium === "water" && patName === "all" && stanceParam === undefined;
  const tasks = useWaterPreset ? buildWaterDefaultTasks() : buildTasks(patterns, stanceArg);
  const defaultTicks = medium === "water" ? DEFAULT_WATER_TICKS : DEFAULT_TICKS;
  const totalTicks = Math.min(MAX_TICKS, Math.max(MIN_TICKS, Math.floor(ticksParam ?? defaultTicks)));
  const detail = detailParam ?? false;

  const originState: OriginState = {
    location: { ...player.location },
    rotation: player.getRotation(),
    dimension: player.dimension,
  };
  const { spawnPoint, savedBlocks } = buildTestStructure(player.dimension, originState.location, medium);
  if (medium === "water" || medium === "water_ground") {
    try {
      player.addEffect("water_breathing", WATER_BREATHING_TICKS, {
        amplifier: 0,
        showParticles: false,
      });
    } catch {}
  }

  const session: Session = {
    medium,
    tasks,
    taskIndex: 0,
    totalTicks,
    detail,
    origin: originState,
    spawnPoint,
    savedBlocks,
    buildNextY: WATER_MIN_Y,
    phase: medium === "water" ? "building" : "prompt_wait",
    phaseTicks: 0,
    reminded: false,
    samples: [],
    completedCount: 0,
  };
  sessions.set(player.id, session);
  player.sendMessage(
    `${CHAT_HEAD}[${tag}] 開始 (${patName}, ${useWaterPreset ? "preset" : stanceArg}, ${tasks.length}組 × 最大${totalTicks}t${detail ? ", detail" : ""})`,
  );
  if (medium !== "water") {
    startTaskPrompt(player, session);
  } else {
    player.sendMessage(`${CHAT_HEAD}[${tag}] ${CHAT_BODY}50m 水槽を生成中...`);
  }
}

function ensureInterval(): void {
  if (intervalStarted) return;
  intervalStarted = true;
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

function registerStandardMoveCommand(
  medium: InputMedium,
  name: string,
  description: string,
): void {
  if (registeredMedia.has(medium)) return;
  registeredMedia.add(medium);

  system.beforeEvents.startup.subscribe((event) => {
    if (!enumsRegistered) {
      enumsRegistered = true;
      event.customCommandRegistry.registerEnum(PATTERN_ENUM, [...PATTERN_VALUES]);
      event.customCommandRegistry.registerEnum(STANCE_ENUM, [...STANCE_VALUES]);
    }
    event.customCommandRegistry.registerCommand(
      {
        name,
        description,
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: PATTERN_ENUM, type: CustomCommandParamType.Enum },
          { name: STANCE_ENUM, type: CustomCommandParamType.Enum },
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "detail", type: CustomCommandParamType.Boolean },
        ],
      },
      (
        origin,
        patternParam?: string,
        stanceParam?: string,
        ticksParam?: number,
        detailParam?: boolean,
      ) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() =>
          startMediumSession(player, medium, patternParam, stanceParam, ticksParam, detailParam),
        );
        return { status: CustomCommandStatus.Success };
      },
    );
  });

  ensureInterval();
}

/** 空中での移動入力インパルス計測コマンド（/various_hookshot_addon:airinput）を登録します。 */
export function initAirInputCommand(): void {
  registerStandardMoveCommand(
    "air",
    "various_hookshot_addon:airinput",
    "自由落下中（y=5000）のWASD移動入力インパルスを計測します（再実行で打ち切り）",
  );
}

/** 地上での移動入力インパルス計測コマンド（/various_hookshot_addon:groundinput）を登録します。 */
export function initGroundInputCommand(): void {
  registerStandardMoveCommand(
    "ground",
    "various_hookshot_addon:groundinput",
    "地上（y=200石足場）でのWASD移動入力インパルスを計測します（再実行で打ち切り）",
  );
}

/** 水中接地での移動入力インパルス計測コマンド（/various_hookshot_addon:waterground）を登録します。 */
export function initWaterGroundInputCommand(): void {
  registerStandardMoveCommand(
    "water_ground",
    "various_hookshot_addon:waterground",
    "水中接地（y=200水槽底面）での移動入力インパルスを計測します（再実行で打ち切り）",
  );
}

/** 水中非接地での移動入力・沈下/上昇計測コマンド（/various_hookshot_addon:waterinput）を登録します。 */
export function initWaterInputCommand(): void {
  if (registeredMedia.has("water")) return;
  registeredMedia.add("water");

  system.beforeEvents.startup.subscribe((event) => {
    if (!enumsRegistered) {
      enumsRegistered = true;
      event.customCommandRegistry.registerEnum(PATTERN_ENUM, [...PATTERN_VALUES]);
      event.customCommandRegistry.registerEnum(STANCE_ENUM, [...STANCE_VALUES]);
    }
    event.customCommandRegistry.registerCommand(
      {
        name: "various_hookshot_addon:waterinput",
        description:
          "水中非接地（50m水槽）で無入力・ジャンプ・スニーク・視線・WASDを釣り合いまで計測します（再実行で打ち切り）",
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
        system.run(() =>
          startMediumSession(player, "water", "all", undefined, ticksParam, detailParam),
        );
        return { status: CustomCommandStatus.Success };
      },
    );
  });

  ensureInterval();
}
