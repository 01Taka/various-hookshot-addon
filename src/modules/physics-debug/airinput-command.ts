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
import {
  AirInputReport,
  AirInputSample,
  analyzeAirInputSamples,
  ExpectedInputSign,
  matchesExpectedInput,
} from "./airinput-analysis";
import { CHAT_BODY, CHAT_HEAD, fmt, sendSeriesDetail } from "./chat-format";

/**
 * 自由落下中に WASD の移動入力が水平速度へ与えるインパルスを自動計測するコマンド。
 *
 *   /various_hookshot_addon:airinput [pattern] [ticks] [detail]
 *
 * - pattern:
 *   - all（既定）: 無入力 + W/A/S/D + 斜め WA/WD/SA/SD の 9 パターンを順に計測する
 *   - none / W / A / S / D / WA / WD / SA / SD: 指定の 1 パターンのみ計測する
 * - ticks: 1 パターンあたりの計測 tick 数（省略時 30、10〜200）
 * - detail: true で tick ごとの vx, vz, ix, iz（x1000 単位）をチャットに出す
 *
 * 各パターンで「押してほしいキー」をチャットに表示し、2 秒後に y=5000 (yaw=0°, pitch=0°) へ TP、
 * 16 tick の安定待ちのあと、指定キー入力を検知して 30 tick 記録します。
 * 計測中にもう一度実行すると打ち切って元の位置に戻します。
 */

const COMMAND_NAME = "various_hookshot_addon:airinput";
const TAG = "AirInput";
const PATTERN_ENUM = "various_hookshot_addon:airinput_pattern";
const PATTERN_VALUES = ["all", "none", "W", "A", "S", "D", "WA", "WD", "SA", "SD"] as const;
type PatternName = (typeof PATTERN_VALUES)[number];

const MEASURE_ALTITUDE = 5000;
const DEFAULT_TICKS = 30;
const MIN_TICKS = 10;
const MAX_TICKS = 200;
const PROMPT_WAIT_TICKS = 40;
const SETTLE_TICKS = 16;
const INPUT_WAIT_TIMEOUT = 100;
const INPUT_REMIND_TICK = 20;
const RESISTANCE_TICKS = 100;

interface InputPattern {
  name: Exclude<PatternName, "all">;
  prompt: string;
  expected: ExpectedInputSign;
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

interface Session {
  patterns: InputPattern[];
  patternIndex: number;
  totalTicks: number;
  detail: boolean;
  origin: OriginState;
  phase: "prompt_wait" | "settle" | "wait_input" | "measure";
  phaseTicks: number;
  reminded: boolean;
  samples: AirInputSample[];
  completedCount: number;
}

const sessions = new Map<string, Session>();
let initialized = false;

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

function teleportUp(player: Player, origin: OriginState): number | null {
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

function sendPrompt(player: Player, session: Session): void {
  const pat = session.patterns[session.patternIndex];
  if (!pat) return;
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] (${session.patternIndex + 1}/${session.patterns.length}) ` +
      `【 ${pat.prompt} 】にしてください → 2秒後にTPします`,
  );
}

function sendDetail(player: Player, name: string, samples: AirInputSample[]): void {
  if (samples.length < 2) return;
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
      ixVals.push(s.velocity.x - 0.91 * prev.velocity.x);
      izVals.push(s.velocity.z - 0.91 * prev.velocity.z);
    }
  }

  sendSeriesDetail(player, TAG, `${name} vx, vz, ix, iz (x1000)`, [
    { label: "vx", values: vxVals },
    { label: "vz", values: vzVals },
    { label: "ix", values: ixVals },
    { label: "iz", values: izVals },
  ]);
}

function formatReportLine(pat: InputPattern, r: AirInputReport): string {
  if (r.count === 0) {
    return `${CHAT_BODY}${pat.name} 有効ペアなし (stale=${r.stalePairs}, mismatch=${r.mismatchPairs})`;
  }
  const ix = r.ix ? fmt(r.ix.mean, 4) : "-";
  const iz = r.iz ? fmt(r.iz.mean, 4) : "-";
  const iNorm = r.iNorm ? `${fmt(r.iNorm.mean, 4)}(${fmt(r.iNorm.min, 3)}..${fmt(r.iNorm.max, 3)})` : "-";
  const fitX = r.fitX ? `ax=${fmt(r.fitX.a, 4)},bx=${fmt(r.fitX.b, 4)}` : "ax=-";
  const fitZ = r.fitZ ? `az=${fmt(r.fitZ.a, 4)},bz=${fmt(r.fitZ.b, 4)}` : "az=-";
  const dxStr = r.dxVelRatio ? ` dx/v=${fmt(r.dxVelRatio.mean, 4)}` : "";
  return (
    `${CHAT_BODY}${pat.name} n=${r.count} in=(${fmt(r.inputMean.x, 2)},${fmt(r.inputMean.y, 2)}) | ` +
    `I=(${ix},${iz}) |I|=${iNorm} | ${fitX} ${fitZ}${dxStr} ` +
    `lag=${r.lag.min}..${r.lag.max}(>${r.lag.nonZero},st=${r.stalePairs},mis=${r.mismatchPairs})`
  );
}

function finishSession(player: Player, session: Session, reason?: string): void {
  sessions.delete(player.id);
  restoreOrigin(player, session.origin);

  const head = reason ? `${CHAT_HEAD}[${TAG}] ${reason}` : `${CHAT_HEAD}[${TAG}] 計測完了`;
  if (reason && session.samples.length >= 2) {
    const cur = session.patterns[session.patternIndex];
    if (cur) {
      const report = analyzeAirInputSamples(session.samples, cur.expected);
      player.sendMessage(formatReportLine(cur, report));
      if (session.detail) sendDetail(player, cur.name, session.samples);
      session.completedCount++;
    }
  }
  player.sendMessage(`${head}: ${session.completedCount}/${session.patterns.length} パターン完了`);
}

function advancePattern(player: Player, session: Session): void {
  const cur = session.patterns[session.patternIndex];
  if (cur && session.samples.length >= 2) {
    const report = analyzeAirInputSamples(session.samples, cur.expected);
    player.sendMessage(formatReportLine(cur, report));
    if (session.detail) sendDetail(player, cur.name, session.samples);
    session.completedCount++;
  }

  session.patternIndex++;
  if (session.patternIndex >= session.patterns.length) {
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
  const curPattern = session.patterns[session.patternIndex];
  if (!curPattern) {
    finishSession(player, session);
    return;
  }

  if (session.phase === "prompt_wait") {
    session.phaseTicks++;
    if (session.phaseTicks >= PROMPT_WAIT_TICKS) {
      const y = teleportUp(player, session.origin);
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
    if (player.isOnGround || player.isFlying || player.isGliding) {
      finishSession(player, session, "接地または飛行/滑空状態のため中断しました");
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
    if (player.isOnGround || player.isFlying || player.isGliding) {
      finishSession(player, session, "接地または飛行/滑空状態のため中断しました");
      return;
    }
    const mv = player.inputInfo.getMovementVector();
    if (matchesExpectedInput(mv, curPattern.expected)) {
      session.phase = "measure";
      session.phaseTicks = 0;
      session.samples = [];
      player.sendMessage(`${CHAT_HEAD}[${TAG}] ${curPattern.name} 記録開始 (${session.totalTicks}t)`);
      return;
    }

    session.phaseTicks++;
    if (!session.reminded && session.phaseTicks >= INPUT_REMIND_TICK) {
      session.reminded = true;
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}入力待ち: 【 ${curPattern.prompt} 】を押してください`,
      );
    }
    if (session.phaseTicks >= INPUT_WAIT_TIMEOUT) {
      player.sendMessage(
        `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}${curPattern.name} 入力一致待ちタイムアウト（そのまま記録します）`,
      );
      session.phase = "measure";
      session.phaseTicks = 0;
      session.samples = [];
    }
    return;
  }

  // measure phase
  if (player.isOnGround || player.isFlying || player.isGliding) {
    if (session.samples.length >= 2) {
      advancePattern(player, session);
    } else {
      finishSession(player, session, "接地または飛行/滑空状態のため中断しました");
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
    lagLevel: motionSystem.getLagLevel(player),
  });

  session.phaseTicks++;
  if (session.phaseTicks >= session.totalTicks) {
    advancePattern(player, session);
  }
}

/**
 * 空中での移動入力（WASD）インパルス計測コマンドを登録します。
 */
export function initAirInputCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(PATTERN_ENUM, [...PATTERN_VALUES]);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "自由落下中のWASD移動入力による水平インパルスを自動計測します（再実行で打ち切り）",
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

          if (hasAnyArmorEquipped(player)) {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}注意: 装備が付いています（無装備計測を推奨）`,
            );
          }

          const patName: PatternName = (PATTERN_VALUES as readonly string[]).includes(patternParam ?? "")
            ? (patternParam as PatternName)
            : "all";
          const patterns =
            patName === "all"
              ? INPUT_PATTERNS
              : INPUT_PATTERNS.filter((p) => p.name === patName);
          const totalTicks = Math.min(
            MAX_TICKS,
            Math.max(MIN_TICKS, Math.floor(ticksParam ?? DEFAULT_TICKS)),
          );
          const detail = detailParam ?? false;

          const session: Session = {
            patterns,
            patternIndex: 0,
            totalTicks,
            detail,
            origin: {
              location: { ...player.location },
              rotation: player.getRotation(),
              dimension: player.dimension,
            },
            phase: "prompt_wait",
            phaseTicks: 0,
            reminded: false,
            samples: [],
            completedCount: 0,
          };
          sessions.set(player.id, session);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 開始 (${patName}, ${totalTicks}t/pattern${detail ? ", detail" : ""})`,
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
