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
import { isInputButtonPressed } from "../../lib/addon-utils/player/player.utils";
import { ExpectedInputSign, matchesExpectedInput } from "./airinput-analysis";
import { CHAT_BODY, CHAT_HEAD, fmt, sendSeriesDetail } from "./chat-format";
import { fitLinear1D, isSameLocation } from "./elytra-analysis";

/**
 * 水中泳ぎ（ダッシュ泳ぎ）で視線ピッチ角や移動入力（W, WA, WD, A, D）を変えたときの速度・インパルスを計測するコマンド。
 *
 *   /various_hookshot_addon:swim [pattern] [ticks] [detail]
 *
 * - pattern:
 *   - all（既定）: W（pitch -60°〜+60°）と WA・WD・A・D（pitch 0°）の 9 パターンを順に計測
 *   - W / WA / WD / A / D: 指定の 1 入力のみ計測（W は 5 ピッチ角、他は pitch 0°）
 * - ticks: 1 パターンあたりの記録 tick 数（省略時 30、10〜100）
 * - detail: true で tick ごとの vx, vy, vz, spd（x1000 単位）をチャットに出す
 *
 * y=178〜222 のガラス水槽を自動生成し、毎回まず水中に TP してから 2 秒の入力猶予を取り、
 * 指定入力を確認して記録を開始します。再実行で打ち切って元の位置・ブロックへ戻します。
 */

const COMMAND_NAME = "various_hookshot_addon:swim";
const TAG = "Swim";
const PATTERN_ENUM = "various_hookshot_addon:swim_pattern";
const PATTERN_VALUES = ["all", "W", "WA", "WD", "A", "D", "W_jump", "W_sneak"] as const;
type SwimPatternName = (typeof PATTERN_VALUES)[number];

const STRUCTURE_Y = 200;
const TANK_MIN_Y = STRUCTURE_Y - 35;
const TANK_MAX_Y = STRUCTURE_Y + 25;
const TANK_BUILD_LAYERS_PER_TICK = 12;
const DEFAULT_TICKS = 30;
const MIN_TICKS = 10;
const MAX_TICKS = 100;
const WATER_GRACE_TICKS = 40;
const INPUT_WAIT_TIMEOUT = 100;
const INPUT_REMIND_TICK = 20;
const WATER_DRAG = 0.8;
const WATER_BREATHING_TICKS = 20000;
const RESISTANCE_TICKS = 100;

interface SwimInputDef {
  name: Exclude<SwimPatternName, "all">;
  prompt: string;
  expected: ExpectedInputSign;
  requireSwim: boolean;
  stance?: "jump" | "sneak";
}

const SWIM_INPUTS: SwimInputDef[] = [
  { name: "W", prompt: "ダッシュ＋W（前泳ぎ）", expected: { x: 0, y: 1 }, requireSwim: true },
  { name: "WA", prompt: "ダッシュ＋W+A（左前泳ぎ）", expected: { x: 1, y: 1 }, requireSwim: true },
  { name: "WD", prompt: "ダッシュ＋W+D（右前泳ぎ）", expected: { x: -1, y: 1 }, requireSwim: true },
  { name: "A", prompt: "A（泳ぎ維持／左）", expected: { x: 1, y: 0 }, requireSwim: false },
  { name: "D", prompt: "D（泳ぎ維持／右）", expected: { x: -1, y: 0 }, requireSwim: false },
  {
    name: "W_jump",
    prompt: "ダッシュ＋W＋ジャンプ（泳ぎ上昇）",
    expected: { x: 0, y: 1 },
    requireSwim: true,
    stance: "jump",
  },
  {
    name: "W_sneak",
    prompt: "ダッシュ＋W＋スニーク（泳ぎ下降）",
    expected: { x: 0, y: 1 },
    requireSwim: true,
    stance: "sneak",
  },
];

const W_PITCHES = [-60, -30, 0, 30, 60] as const;
const VERT_SWIM_PITCHES = [0, -60, 60] as const;

interface SwimTask {
  input: SwimInputDef;
  pitch: number;
  label: string;
}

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
  isJumping: boolean;
  isSneaking: boolean;
  input: Vector2;
  lagLevel: number;
}

interface OriginState {
  location: Vector3;
  rotation: Vector2;
  dimension: Dimension;
}

interface Session {
  tasks: SwimTask[];
  taskIndex: number;
  totalTicks: number;
  detail: boolean;
  origin: OriginState;
  spawnPoint: Vector3;
  savedBlocks: SavedBlock[];
  buildNextY: number;
  phase: "building" | "grace" | "wait_input" | "recenter_settle" | "measure";
  phaseTicks: number;
  reminded: boolean;
  samples: SwimSample[];
  completedCount: number;
}

const sessions = new Map<string, Session>();
let initialized = false;

function buildTasks(patName: SwimPatternName): SwimTask[] {
  const tasks: SwimTask[] = [];
  const selected = patName === "all" ? SWIM_INPUTS : SWIM_INPUTS.filter((i) => i.name === patName);
  for (const input of selected) {
    const pitches =
      input.name === "W"
        ? W_PITCHES
        : input.name === "W_jump" || input.name === "W_sneak"
          ? VERT_SWIM_PITCHES
          : ([0] as const);
    for (const pitch of pitches) {
      tasks.push({
        input,
        pitch,
        label: `${input.name}@${pitch}°`,
      });
    }
  }
  return tasks;
}

function buildTankSlice(
  dimension: Dimension,
  origin: Vector3,
  yStart: number,
  yEnd: number,
  savedBlocks: SavedBlock[],
): void {
  const cx = Math.floor(origin.x);
  const cz = Math.floor(origin.z);
  const minX = cx - 10;
  const maxX = cx + 10;
  const minZ = cz - 3;
  const maxZ = cz + 28;

  for (let y = yStart; y <= yEnd; y++) {
    const isCap = y === TANK_MIN_Y || y === TANK_MAX_Y;
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        const isWall = x === minX || x === maxX || z === minZ || z === maxZ;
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

function startTask(player: Player, session: Session): boolean {
  const task = session.tasks[session.taskIndex];
  if (!task) return false;
  if (!teleportToTank(player, session.origin, session.spawnPoint, task.pitch)) {
    return false;
  }
  session.phase = "grace";
  session.phaseTicks = 0;
  session.reminded = false;
  session.samples = [];
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] (${session.taskIndex + 1}/${session.tasks.length}) ` +
      `水中TP完了 (${task.label}): §a§l【 ${task.input.prompt} 】§r${CHAT_BODY}を入力してください（2秒後に計測開始）`,
  );
  return true;
}

function reportTask(player: Player, task: SwimTask, samples: SwimSample[], detail: boolean): void {
  const n = samples.length;
  const stale = samples.map((s, k) => k > 0 && isSameLocation(samples[k - 1].location, s.location));
  const suspect = samples.map(
    (_, k) => stale[k] || (k > 0 && stale[k - 1]) || (k + 1 < n && stale[k + 1]),
  );

  const xs0: number[] = [];
  const xs1: number[] = [];
  const ys0: number[] = [];
  const ys1: number[] = [];
  const zs0: number[] = [];
  const zs1: number[] = [];
  let ixSum = 0;
  let iySum = 0;
  let izSum = 0;
  let iNormSum = 0;
  let dxSum = 0;
  let dxCount = 0;
  let stalePairs = 0;
  let mismatchPairs = 0;
  let swimTicks = 0;
  let spTicks = 0;
  let jpTicks = 0;
  let snTicks = 0;
  let lagMin = Infinity;
  let lagMax = -Infinity;
  let lagNonZero = 0;
  let pitchSum = 0;
  let inXSum = 0;
  let inYSum = 0;

  for (const s of samples) {
    if (s.isSwimming) swimTicks++;
    if (s.isSprinting) spTicks++;
    if (s.isJumping) jpTicks++;
    if (s.isSneaking) snTicks++;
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
    if (
      !matchesExpectedInput(s0.input, task.input.expected) ||
      !matchesExpectedInput(s1.input, task.input.expected)
    ) {
      mismatchPairs++;
      continue;
    }

    xs0.push(s0.velocity.x);
    xs1.push(s1.velocity.x);
    ys0.push(s0.velocity.y);
    ys1.push(s1.velocity.y);
    zs0.push(s0.velocity.z);
    zs1.push(s1.velocity.z);
    const ix = s1.velocity.x - WATER_DRAG * s0.velocity.x;
    const iy = s1.velocity.y - WATER_DRAG * s0.velocity.y;
    const iz = s1.velocity.z - WATER_DRAG * s0.velocity.z;
    ixSum += ix;
    iySum += iy;
    izSum += iz;
    iNormSum += Math.hypot(ix, iy, iz);
    inXSum += s0.input.x;
    inYSum += s0.input.y;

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

  const count = xs0.length;
  if (count === 0) {
    player.sendMessage(`${CHAT_BODY}${task.label} 有効ペアなし (stale=${stalePairs}, mis=${mismatchPairs})`);
    return;
  }

  const fitX = fitLinear1D(xs0, xs1);
  const fitY = fitLinear1D(ys0, ys1);
  const fitZ = fitLinear1D(zs0, zs1);
  const last = samples[n - 1].velocity;
  const endVh = Math.hypot(last.x, last.z);
  const endSpd = Math.hypot(last.x, last.y, last.z);
  const meanPitch = pitchSum / n;

  const fitXStr = fitX ? `ax=${fmt(fitX.a, 4)},bx=${fmt(fitX.b, 4)}` : "ax=-";
  const fitYStr = fitY ? `ay=${fmt(fitY.a, 4)},by=${fmt(fitY.b, 4)}` : "ay=-";
  const fitZStr = fitZ ? `az=${fmt(fitZ.a, 4)},bz=${fmt(fitZ.b, 4)}` : "az=-";
  const dxStr = dxCount > 0 ? ` dx/v=${fmt(dxSum / dxCount, 4)}` : "";
  const lagStr = `lag=${lagMin === Infinity ? 0 : lagMin}..${lagMax === -Infinity ? 0 : lagMax}(>${lagNonZero},st=${stalePairs},mis=${mismatchPairs})`;

  player.sendMessage(
    `${CHAT_BODY}${task.label}(${meanPitch.toFixed(1)}°) n=${count} in=(${fmt(inXSum / count, 2)},${fmt(inYSum / count, 2)}) | ` +
      `end=(vx:${fmt(last.x, 3)},vy:${fmt(last.y, 3)},vz:${fmt(last.z, 3)},vh:${fmt(endVh, 3)},spd:${fmt(endSpd, 3)}) | ` +
      `I0.8=(${fmt(ixSum / count, 4)},${fmt(iySum / count, 4)},${fmt(izSum / count, 4)}) |I|:${fmt(iNormSum / count, 4)} | ` +
      `${fitXStr} ${fitYStr} ${fitZStr}${dxStr} sw=${swimTicks} sp=${spTicks} jp=${jpTicks} sn=${snTicks} ${lagStr}`,
  );

  if (detail) {
    sendSeriesDetail(player, TAG, `${task.label} vx, vy, vz, spd (x1000)`, [
      { label: "vx ", values: samples.map((s) => s.velocity.x) },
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
    const task = session.tasks[session.taskIndex];
    if (task) {
      reportTask(player, task, session.samples, session.detail);
      session.completedCount++;
    }
  }
  player.sendMessage(`${head}: ${session.completedCount}/${session.tasks.length} パターン完了`);
}

function advanceTask(player: Player, session: Session): void {
  const cur = session.tasks[session.taskIndex];
  if (cur && session.samples.length >= 2) {
    reportTask(player, cur, session.samples, session.detail);
    session.completedCount++;
  }

  session.taskIndex++;
  if (session.taskIndex >= session.tasks.length) {
    finishSession(player, session);
    return;
  }

  if (!startTask(player, session)) {
    finishSession(player, session, "TP失敗のため中止しました");
  }
}

function stepSession(player: Player, session: Session): void {
  const curTask = session.tasks[session.taskIndex];
  if (!curTask) {
    finishSession(player, session);
    return;
  }

  if (session.phase === "building") {
    const yEnd = Math.min(TANK_MAX_Y, session.buildNextY + TANK_BUILD_LAYERS_PER_TICK - 1);
    buildTankSlice(
      session.origin.dimension,
      session.origin.location,
      session.buildNextY,
      yEnd,
      session.savedBlocks,
    );
    session.buildNextY = yEnd + 1;
    if (session.buildNextY > TANK_MAX_Y) {
      if (!startTask(player, session)) {
        finishSession(player, session, "TP失敗のため中止しました");
      }
    }
    return;
  }

  if (session.phase === "grace") {
    if (player.isFlying || player.isGliding) {
      finishSession(player, session, "飛行または滑空状態のため中断しました");
      return;
    }
    session.phaseTicks++;
    if (session.phaseTicks >= WATER_GRACE_TICKS) {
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
    const swimOk = !curTask.input.requireSwim || player.isSwimming || player.isSprinting;
    const stanceOk =
      curTask.input.stance === "jump"
        ? isInputButtonPressed(player, "Jump") || player.isJumping
        : curTask.input.stance === "sneak"
          ? player.isSneaking || isInputButtonPressed(player, "Sneak")
          : true;
    if (player.isInWater && matchesExpectedInput(mv, curTask.input.expected) && swimOk && stanceOk) {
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

    session.phaseTicks++;
    if (!session.reminded && session.phaseTicks >= INPUT_REMIND_TICK) {
      session.reminded = true;
      player.sendMessage(`${CHAT_HEAD}[${TAG}] ${CHAT_BODY}入力待ち: §a§l【 ${curTask.input.prompt} 】`);
    }
    if (session.phaseTicks >= INPUT_WAIT_TIMEOUT) {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}${curTask.label} 入力待ちタイムアウト（そのまま記録します）`,
      );
      session.phase = "measure";
      session.phaseTicks = 0;
      session.samples = [];
    }
    return;
  }

  if (session.phase === "recenter_settle") {
    if (!player.isInWater || player.isFlying || player.isGliding) {
      finishSession(player, session, "水中から外れたため中断しました");
      return;
    }
    session.phaseTicks++;
    if (session.phaseTicks >= 2) {
      session.phase = "measure";
      session.phaseTicks = 0;
      player.sendMessage(`${CHAT_HEAD}[${TAG}] ${curTask.label} 記録開始 (${session.totalTicks}t)`);
    }
    return;
  }

  // measure phase
  if (!player.isInWater || player.isFlying || player.isGliding) {
    if (session.samples.length >= 2) {
      advanceTask(player, session);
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
    isJumping: isInputButtonPressed(player, "Jump") || player.isJumping,
    isSneaking: player.isSneaking || isInputButtonPressed(player, "Sneak"),
    input: player.inputInfo.getMovementVector(),
    lagLevel: motionSystem.getLagLevel(player),
  });

  session.phaseTicks++;
  if (session.phaseTicks >= session.totalTicks) {
    advanceTask(player, session);
  }
}

/**
 * 水中泳ぎ（ダッシュ泳ぎ）の視線角度・入力別計測コマンドを登録します。
 */
export function initSwimCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(PATTERN_ENUM, [...PATTERN_VALUES]);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "水中泳ぎで視線ピッチ角・移動入力（W, WA, WD, A, D）別の速度・インパルスを計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: PATTERN_ENUM, type: CustomCommandParamType.Enum },
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "detail", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, patternParam?: string, ticksParam?: number, detailParam?: boolean) => {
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

          const patName: SwimPatternName = (PATTERN_VALUES as readonly string[]).includes(patternParam ?? "")
            ? (patternParam as SwimPatternName)
            : "all";
          const tasks = buildTasks(patName);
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
          const spawnPoint: Vector3 = {
            x: Math.floor(originState.location.x) + 0.5,
            y: STRUCTURE_Y,
            z: Math.floor(originState.location.z) + 0.5,
          };
          try {
            player.addEffect("water_breathing", WATER_BREATHING_TICKS, {
              amplifier: 0,
              showParticles: false,
            });
          } catch {}

          const session: Session = {
            tasks,
            taskIndex: 0,
            totalTicks,
            detail,
            origin: originState,
            spawnPoint,
            savedBlocks: [],
            buildNextY: TANK_MIN_Y,
            phase: "building",
            phaseTicks: 0,
            reminded: false,
            samples: [],
            completedCount: 0,
          };
          sessions.set(player.id, session);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 開始 (${patName}, ${tasks.length} パターン × ${totalTicks}t${detail ? ", detail" : ""}) 水槽を生成中...`,
          );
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
