import {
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
import { ExpectedInputSign, matchesExpectedInput } from "./airinput-analysis";
import { CHAT_BODY, CHAT_HEAD, fmt, sendSeriesDetail } from "./chat-format";
import { buildSuspectMask, GlideSample, isValidGlideState, summarizeLag } from "./elytra-analysis";
import { predictElytraStep } from "./elytra-model";

/**
 * エリトラ滑空中の W, D, S × 通常・ダッシュ・スニーク × 3 角度（計 27 パターン）を計測するコマンド。
 *
 *   /various_hookshot_addon:elytrainput [ticks] [detail]
 *
 * 入力の切り替え回数を最小にするため、外側から：
 *   状態（normal → sprint → sneak）> 入力（W → D → S）> 角度（-30° → 0° → +30°）
 * の順で実行します（ダッシュ・スニークの変更が一番最後）。
 *
 * 各パターンで y=5000 (yaw=0°) へ TP し、Java 版エリトラ式による予測値との差分
 *   diff = v' - predictElytraStep(v, pitch, yaw)
 * を算出して、滑空中に移動入力・ダッシュ・スニークがどれだけ効くかを確認します。
 */

const COMMAND_NAME = "various_hookshot_addon:elytrainput";
const TAG = "ElytraInput";
const MEASURE_ALTITUDE = 5000;
const DEFAULT_TICKS = 30;
const MIN_TICKS = 10;
const MAX_TICKS = 120;
const WAIT_GLIDE_TIMEOUT = 600;
const INPUT_CHANGE_GRACE_TICKS = 40;
const SETTLE_TICKS = 16;
const POST_V0_SETTLE_TICKS = 2;
const INPUT_WAIT_TIMEOUT = 80;
const INIT_SPEED = 1.0;
const RESISTANCE_TICKS = 100;

type Stance = "normal" | "sprint" | "sneak";
type KeyName = "W" | "D" | "S";

interface KeyDef {
  name: KeyName;
  prompt: string;
  expected: ExpectedInputSign;
}

const KEYS: KeyDef[] = [
  { name: "W", prompt: "W（前）", expected: { x: 0, y: 1 } },
  { name: "D", prompt: "D（右）", expected: { x: -1, y: 0 } },
  { name: "S", prompt: "S（後）", expected: { x: 0, y: -1 } },
];

const STANCES: { name: Stance; prompt: string }[] = [
  { name: "normal", prompt: "通常" },
  { name: "sprint", prompt: "ダッシュしながら" },
  { name: "sneak", prompt: "スニークしながら" },
];

const PITCHES = [-30, 0, 30] as const;

interface ElytraInputTask {
  stance: Stance;
  key: KeyDef;
  pitch: number;
  label: string;
  prompt: string;
}

function buildTasks(): ElytraInputTask[] {
  const tasks: ElytraInputTask[] = [];
  for (const stance of STANCES) {
    for (const key of KEYS) {
      for (const pitch of PITCHES) {
        tasks.push({
          stance: stance.name,
          key,
          pitch,
          label: `${stance.name}:${key.name}@${pitch}°`,
          prompt: `${stance.prompt} ${key.prompt}`,
        });
      }
    }
  }
  return tasks;
}

const ALL_TASKS = buildTasks();

interface GlideInputSample extends GlideSample {
  input: Vector2;
  isSprinting: boolean;
  isSneaking: boolean;
}

interface OriginState {
  location: Vector3;
  rotation: Vector2;
  dimension: Dimension;
}

interface Session {
  taskIndex: number;
  totalTicks: number;
  detail: boolean;
  origin: OriginState;
  phase: "wait_glide" | "input_grace" | "settle" | "apply_v0" | "post_v0" | "wait_input" | "measure";
  phaseTicks: number;
  waitNotified: boolean;
  samples: GlideInputSample[];
  completedCount: number;
}

const sessions = new Map<string, Session>();
let initialized = false;

function hasElytraEquipped(player: Player): boolean {
  return getEquipmentItem(player, EquipmentSlot.Chest)?.typeId === "minecraft:elytra";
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

function teleportToTest(player: Player, origin: OriginState, pitch: number): number | null {
  let lastError: unknown = null;
  for (const y of getFallbackAltitudes(origin)) {
    try {
      player.teleport(
        { x: origin.location.x, y, z: origin.location.z },
        {
          dimension: origin.dimension,
          rotation: { x: pitch, y: 0 },
          keepVelocity: false,
          checkForBlocks: false,
        },
      );
      motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
      try {
        player.clearVelocity();
      } catch {}
      try {
        player.setRotation({ x: pitch, y: 0 });
      } catch {}
      return y;
    } catch (e) {
      lastError = e;
    }
  }
  player.sendMessage(`${CHAT_HEAD}[${TAG}] TP失敗: ${String(lastError)}`);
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

function velocityAlongPitch(pitchDeg: number, speed: number): Vector3 {
  const rad = (pitchDeg * Math.PI) / 180;
  return {
    x: 0,
    y: -Math.sin(rad) * speed,
    z: Math.cos(rad) * speed,
  };
}

function matchesTaskInput(player: Player, task: ElytraInputTask): boolean {
  const mv = player.inputInfo.getMovementVector();
  if (!matchesExpectedInput(mv, task.key.expected)) return false;
  if (task.stance === "sneak") {
    return player.isSneaking || isInputButtonPressed(player, "Sneak");
  }
  return true;
}

function reportTask(
  player: Player,
  task: ElytraInputTask,
  samples: GlideInputSample[],
  detail: boolean,
): void {
  const n = samples.length;
  const suspect = buildSuspectMask(samples);
  const lag = summarizeLag(samples);

  let count = 0;
  let stalePairs = 0;
  let misPairs = 0;
  let sumDx = 0;
  let sumDy = 0;
  let sumDz = 0;
  let maxNorm = 0;
  let inXSum = 0;
  let inYSum = 0;
  let spTicks = 0;
  let snTicks = 0;

  const dxs: number[] = [];
  const dys: number[] = [];
  const dzs: number[] = [];

  for (const s of samples) {
    if (s.isSprinting) spTicks++;
    if (s.isSneaking) snTicks++;
  }

  for (let i = 0; i + 1 < n; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    if (!isValidGlideState(s0) || !isValidGlideState(s1) || s1.tick !== s0.tick + 1) continue;
    if (suspect[i] || suspect[i + 1]) {
      stalePairs++;
      continue;
    }
    if (!matchesExpectedInput(s0.input, task.key.expected) || !matchesExpectedInput(s1.input, task.key.expected)) {
      misPairs++;
      continue;
    }

    const pred = predictElytraStep(s0.velocity, s0.pitch, s0.yaw);
    const dx = s1.velocity.x - pred.x;
    const dy = s1.velocity.y - pred.y;
    const dz = s1.velocity.z - pred.z;
    const norm = Math.hypot(dx, dy, dz);

    sumDx += dx;
    sumDy += dy;
    sumDz += dz;
    if (norm > maxNorm) maxNorm = norm;
    inXSum += s0.input.x;
    inYSum += s0.input.y;
    dxs.push(dx);
    dys.push(dy);
    dzs.push(dz);
    count++;
  }

  if (count === 0) {
    player.sendMessage(`${CHAT_BODY}${task.label} 有効ペアなし (st=${stalePairs}, mis=${misPairs})`);
    return;
  }

  const mx = sumDx / count;
  const my = sumDy / count;
  const mz = sumDz / count;
  const mNorm = Math.hypot(mx, my, mz);

  player.sendMessage(
    `${CHAT_BODY}${task.label} n=${count} in=(${fmt(inXSum / count, 2)},${fmt(inYSum / count, 2)}) | ` +
      `diff=(${fmt(mx, 4)},${fmt(my, 4)},${fmt(mz, 4)}) |d|=${fmt(mNorm, 4)} max=${fmt(maxNorm, 4)} | ` +
      `sp=${spTicks} sn=${snTicks} lag=${lag.min}..${lag.max}(>${lag.nonZero},st=${stalePairs},mis=${misPairs})`,
  );

  if (detail) {
    sendSeriesDetail(player, TAG, `${task.label} 予測差分 dx, dy, dz (x1000)`, [
      { label: "dx", values: dxs },
      { label: "dy", values: dys },
      { label: "dz", values: dzs },
    ]);
  }
}

function finishSession(player: Player, session: Session, reason?: string): void {
  sessions.delete(player.id);
  restoreOrigin(player, session.origin);

  const head = reason ? `${CHAT_HEAD}[${TAG}] ${reason}` : `${CHAT_HEAD}[${TAG}] 計測完了`;
  if (reason && session.samples.length >= 2) {
    const task = ALL_TASKS[session.taskIndex];
    if (task) {
      reportTask(player, task, session.samples, session.detail);
      session.completedCount++;
    }
  }
  player.sendMessage(`${head}: ${session.completedCount}/${ALL_TASKS.length} パターン完了`);
}

function needsInputPrompt(prev: ElytraInputTask | undefined, next: ElytraInputTask): boolean {
  if (!prev) return true;
  return prev.stance !== next.stance || prev.key.name !== next.key.name;
}

function beginTask(player: Player, session: Session, prevTask?: ElytraInputTask): void {
  const next = ALL_TASKS[session.taskIndex];
  if (!next) {
    finishSession(player, session);
    return;
  }

  session.samples = [];
  session.phaseTicks = 0;
  session.waitNotified = false;

  const y = teleportToTest(player, session.origin, next.pitch);
  if (y === null) {
    finishSession(player, session, "TP失敗のため中止しました");
    return;
  }

  if (needsInputPrompt(prevTask, next)) {
    session.phase = "input_grace";
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}] (${session.taskIndex + 1}/${ALL_TASKS.length}) ` +
        `§a§l【 ${next.prompt} 】§r${CHAT_BODY}にしてください（2秒後に計測開始）`,
    );
  } else {
    session.phase = "settle";
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}] (${session.taskIndex + 1}/${ALL_TASKS.length}) ${next.label} 角度変更`,
    );
  }
}

function advanceTask(player: Player, session: Session): void {
  const cur = ALL_TASKS[session.taskIndex];
  if (cur && session.samples.length >= 2) {
    reportTask(player, cur, session.samples, session.detail);
    session.completedCount++;
  }

  session.taskIndex++;
  if (session.taskIndex >= ALL_TASKS.length) {
    finishSession(player, session);
    return;
  }
  beginTask(player, session, cur);
}

function stepSession(player: Player, session: Session): void {
  const task = ALL_TASKS[session.taskIndex];
  if (!task) {
    finishSession(player, session);
    return;
  }

  const gliding = player.isGliding;

  if (session.phase === "wait_glide") {
    if (gliding) {
      beginTask(player, session, undefined);
      return;
    }
    session.phaseTicks++;
    if (session.phaseTicks >= WAIT_GLIDE_TIMEOUT) {
      finishSession(player, session, "滑空開始待ちがタイムアウトしました");
    }
    return;
  }

  if (session.phase === "input_grace") {
    if (!gliding) {
      session.phase = "wait_glide";
      session.phaseTicks = 0;
      if (!session.waitNotified) {
        session.waitNotified = true;
        player.sendMessage(`${CHAT_HEAD}[${TAG}] 滑空が解除されました。ジャンプで再滑空してください`);
      }
      return;
    }
    session.phaseTicks++;
    if (session.phaseTicks >= INPUT_CHANGE_GRACE_TICKS) {
      const y = teleportToTest(player, session.origin, task.pitch);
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
    if (!gliding) {
      session.phase = "wait_glide";
      session.phaseTicks = 0;
      if (!session.waitNotified) {
        session.waitNotified = true;
        player.sendMessage(`${CHAT_HEAD}[${TAG}] 滑空が解除されました。ジャンプで再滑空してください`);
      }
      return;
    }
    if (player.isOnGround) {
      finishSession(player, session, "接地により計測終了");
      return;
    }
    session.phaseTicks++;
    if (session.phaseTicks >= SETTLE_TICKS) {
      session.phase = "apply_v0";
      session.phaseTicks = 0;
    }
    return;
  }

  if (session.phase === "apply_v0") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.phaseTicks = 0;
      return;
    }
    const v0 = velocityAlongPitch(task.pitch, INIT_SPEED);
    const cur = player.getVelocity();
    try {
      player.applyImpulse({ x: v0.x - cur.x, y: v0.y - cur.y, z: v0.z - cur.z });
    } catch {}
    session.phase = "post_v0";
    session.phaseTicks = 0;
    return;
  }

  if (session.phase === "post_v0") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.phaseTicks = 0;
      return;
    }
    session.phaseTicks++;
    if (session.phaseTicks >= POST_V0_SETTLE_TICKS) {
      session.phase = "wait_input";
      session.phaseTicks = 0;
      session.waitNotified = false;
    }
    return;
  }

  if (session.phase === "wait_input") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.phaseTicks = 0;
      return;
    }
    if (matchesTaskInput(player, task)) {
      session.phase = "measure";
      session.phaseTicks = 0;
      session.samples = [];
      return;
    }
    session.phaseTicks++;
    if (!session.waitNotified && session.phaseTicks >= 20) {
      session.waitNotified = true;
      player.sendMessage(`${CHAT_HEAD}[${TAG}] ${CHAT_BODY}入力待ち: §a§l【 ${task.prompt} 】`);
    }
    if (session.phaseTicks >= INPUT_WAIT_TIMEOUT) {
      player.sendMessage(`${CHAT_HEAD}[${TAG}] ${CHAT_BODY}${task.label} 入力待ちタイムアウト（そのまま記録します）`);
      session.phase = "measure";
      session.phaseTicks = 0;
      session.samples = [];
    }
    return;
  }

  // measure phase
  if (!gliding || player.isOnGround) {
    if (session.samples.length >= 2) {
      advanceTask(player, session);
    } else {
      finishSession(player, session, player.isOnGround ? "接地により計測終了" : "滑空終了により計測終了");
    }
    return;
  }

  const rot = player.getRotation();
  session.samples.push({
    tick: session.phaseTicks,
    location: { ...player.location },
    velocity: player.getVelocity(),
    pitch: rot.x,
    yaw: rot.y,
    isGliding: gliding,
    isOnGround: player.isOnGround,
    isInWater: player.isInWater,
    isFlying: player.isFlying,
    impulse: null,
    lagLevel: motionSystem.getLagLevel(player),
    input: player.inputInfo.getMovementVector(),
    isSprinting: player.isSprinting,
    isSneaking: player.isSneaking || isInputButtonPressed(player, "Sneak"),
  });

  session.phaseTicks++;
  if (session.phaseTicks >= session.totalTicks) {
    advanceTask(player, session);
  }
}

/**
 * エリトラ滑空中の移動入力 27 パターン計測コマンドを登録します。
 */
export function initElytraInputCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "エリトラ滑空中の W,D,S × 通常,ダッシュ,スニーク × 3角度（27パターン）を計測します（再実行で打ち切り）",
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

          if (!hasElytraEquipped(player)) {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}チェストスロットにエリトラ（minecraft:elytra）を装備してから実行してください`,
            );
            return;
          }

          const totalTicks = Math.min(
            MAX_TICKS,
            Math.max(MIN_TICKS, Math.floor(ticksParam ?? DEFAULT_TICKS)),
          );
          const detail = detailParam ?? false;
          const wasGliding = player.isGliding;

          const session: Session = {
            taskIndex: 0,
            totalTicks,
            detail,
            origin: {
              location: { ...player.location },
              rotation: player.getRotation(),
              dimension: player.dimension,
            },
            phase: "wait_glide",
            phaseTicks: 0,
            waitNotified: false,
            samples: [],
            completedCount: 0,
          };
          sessions.set(player.id, session);

          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 開始 (${ALL_TASKS.length} パターン × ${totalTicks}t${detail ? ", detail" : ""})`,
          );
          if (wasGliding) {
            beginTask(player, session, undefined);
          } else {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}滑空状態になるまで待機します（滑空開始後に y=5000 へ TP します）`,
            );
          }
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
