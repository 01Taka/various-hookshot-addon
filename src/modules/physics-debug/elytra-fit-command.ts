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
import { CHAT_BODY, CHAT_HEAD, fmt, milli } from "./chat-format";
import { GlideSample } from "./elytra-analysis";
import {
  cleanupElytraEffects,
  ELYTRA_EFFECT_ENUM,
  ElytraEffectState,
  formatElytraEffectTag,
  registerElytraEffectEnum,
  resolveElytraEffectState,
  syncElytraEffects,
} from "./elytra-effect";
import { ElytraFitReport, evaluateElytraModel } from "./elytra-model";

/**
 * Java 版エリトラ更新式（cosPitch, horizSpeed, 0.99/0.98/0.99, 視線アライン 0.1 等）を当てはめ、
 * 毎 tick の残差が 0.001 以下になるかを確認するコマンド。
 *
 *   /various_hookshot_addon:elytrafit [mode] [ticks] [detail] [effect]
 *
 * - mode:
 *   - scan（既定）: 滑空開始後に y=5000 へ TP（2秒待機後再TP）し、代表 6 パターンで残差を検証する
 *   - free: 手動滑空をそのまま記録し、全 tick のモデル残差を出す
 * - ticks: 1 パターンあたりの計測 tick 数（scan 既定 40・free 既定 80、10〜200）
 * - detail: true で tick ごとの予測残差 ex, ey, ez, |e|（x1000 単位、1 以下なら <=0.001）を出す
 *
 * 計測中にもう一度実行すると打ち切って結果を出します（scan は元の位置に戻します）。
 */

const COMMAND_NAME = "various_hookshot_addon:elytrafit";
const TAG = "ElytraFit";
const MODE_ENUM = "various_hookshot_addon:elytrafit_mode";
const MODE_VALUES = ["scan", "free"] as const;
type Mode = (typeof MODE_VALUES)[number];

const MEASURE_ALTITUDE = 5000;
const DEFAULT_SCAN_TICKS = 40;
const DEFAULT_FREE_TICKS = 80;
const MIN_TICKS = 10;
const MAX_TICKS = 200;
const WAIT_GLIDE_TIMEOUT = 600;
const INPUT_CLEAR_WAIT_TICKS = 40;
const SETTLE_TICKS = 3;
const POST_V0_SETTLE_TICKS = 2;
const RESISTANCE_TICKS = 100;

interface FitPattern {
  label: string;
  pitch: number;
  yaw: number;
  initVelocity: Vector3;
}

const FIT_PATTERNS: FitPattern[] = [
  { label: "up(-30°)", pitch: -30, yaw: 0, initVelocity: { x: 0, y: 0.5, z: 0.866025 } },
  { label: "level(0°)", pitch: 0, yaw: 0, initVelocity: { x: 0, y: 0, z: 1.0 } },
  { label: "level_vy-(0°,vy=-0.5)", pitch: 0, yaw: 0, initVelocity: { x: 0, y: -0.5, z: 1.0 } },
  { label: "down(+30°)", pitch: 30, yaw: 0, initVelocity: { x: 0, y: -0.5, z: 0.866025 } },
  { label: "dive(+60°)", pitch: 60, yaw: 0, initVelocity: { x: 0, y: -0.866025, z: 0.5 } },
  { label: "yaw45(0°,y=45°)", pitch: 0, yaw: 45, initVelocity: { x: -0.707107, y: 0, z: 0.707107 } },
];

interface OriginState {
  location: Vector3;
  rotation: Vector2;
  dimension: Dimension;
}

interface Session {
  mode: Mode;
  totalTicks: number;
  detail: boolean;
  effect: ElytraEffectState;
  origin: OriginState | null;
  patternIndex: number;
  phase: "wait_glide" | "wait_input_clear" | "settle" | "apply_v0" | "post_v0_settle" | "measure";
  waitTicks: number;
  waitNotified: boolean;
  settleTicks: number;
  postV0Ticks: number;
  elapsed: number;
  samples: GlideSample[];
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

function teleportToTest(player: Player, origin: OriginState, pitch: number, yaw: number): number | null {
  let lastError: unknown = null;
  for (const y of getFallbackAltitudes(origin)) {
    try {
      player.teleport(
        { x: origin.location.x, y, z: origin.location.z },
        { dimension: origin.dimension, rotation: { x: pitch, y: yaw }, keepVelocity: false, checkForBlocks: false },
      );
      motionSystem.teleported(player, MOTION_OWNERS.inertiaFlight);
      try {
        player.clearVelocity();
      } catch {}
      try {
        player.setRotation({ x: pitch, y: yaw });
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

const DETAIL_TICKS_PER_LINE = 5;

function sendResidualDetail(player: Player, label: string, r: ElytraFitReport): void {
  if (r.rows.length === 0) return;
  player.sendMessage(`${CHAT_HEAD}[${TAG}] detail (x1000) ${label} ex,ey,ez,|e| (<=1 で0.001以下)`);
  for (let i = 0; i < r.rows.length; i += DETAIL_TICKS_PER_LINE) {
    const chunk = r.rows
      .slice(i, i + DETAIL_TICKS_PER_LINE)
      .map((x) => `${milli(x.ex)},${milli(x.ey)},${milli(x.ez)},${milli(x.eNorm)}`)
      .join(" / ");
    player.sendMessage(`${CHAT_BODY}t${r.rows[i].tick} ${chunk}`);
  }
}

function reportPattern(player: Player, label: string, samples: GlideSample[], detail: boolean): void {
  const r = evaluateElytraModel(samples);
  if (r.count === 0) {
    player.sendMessage(`${CHAT_BODY}${label} 有効ペアなし (stale=${r.stalePairs})`);
    return;
  }
  const verdict = r.maxErr <= 0.001 ? "PASS(<=0.001)" : "NG(>0.001)";
  player.sendMessage(
    `${CHAT_BODY}${label} n=${r.count} ${verdict} | ` +
      `max=${fmt(r.maxErr, 4)} rms=${fmt(r.rmsErr, 4)} <=1m:${r.within001}/${r.count} | ` +
      `maxXYZ=(${fmt(r.maxAbsX, 4)},${fmt(r.maxAbsY, 4)},${fmt(r.maxAbsZ, 4)}) ` +
      `bias=(${fmt(r.meanErrX, 4)},${fmt(r.meanErrY, 4)},${fmt(r.meanErrZ, 4)}) ` +
      `lag=${r.lag.min}..${r.lag.max}(>${r.lag.nonZero},st=${r.stalePairs})`,
  );
  if (detail) {
    sendResidualDetail(player, label, r);
  }
}

function finishSession(player: Player, session: Session, reason?: string): void {
  sessions.delete(player.id);
  cleanupElytraEffects(player, session.effect);
  if (session.origin) restoreOrigin(player, session.origin);

  const effTag = formatElytraEffectTag(session.effect);
  const head = reason ? `${CHAT_HEAD}[${TAG}] ${reason}` : `${CHAT_HEAD}[${TAG}] 検証完了${effTag}`;
  if (session.mode === "scan") {
    if (reason && session.samples.length >= 2) {
      const cur = FIT_PATTERNS[session.patternIndex];
      if (cur) {
        reportPattern(player, cur.label, session.samples, session.detail);
        session.completedCount++;
      }
    }
    player.sendMessage(`${head}: ${session.completedCount}/${FIT_PATTERNS.length} パターン完了`);
    return;
  }

  player.sendMessage(`${head}: サンプル=${session.samples.length}t`);
  reportPattern(player, "free", session.samples, session.detail);
}

function advancePattern(player: Player, session: Session): void {
  const cur = FIT_PATTERNS[session.patternIndex];
  if (cur && session.samples.length >= 2) {
    reportPattern(player, cur.label, session.samples, session.detail);
    session.completedCount++;
  }
  session.patternIndex++;
  if (session.patternIndex >= FIT_PATTERNS.length) {
    finishSession(player, session);
    return;
  }

  const next = FIT_PATTERNS[session.patternIndex];
  session.samples = [];
  session.elapsed = 0;
  session.settleTicks = 0;
  session.postV0Ticks = 0;
  session.waitTicks = 0;
  session.waitNotified = false;
  if (session.origin) {
    const y = teleportToTest(player, session.origin, next.pitch, next.yaw);
    if (y === null) {
      finishSession(player, session, "TP失敗のため中止しました");
      return;
    }
  }
  session.phase = "settle";
}

function stepSession(player: Player, session: Session): void {
  syncElytraEffects(player, session.effect);
  const gliding = player.isGliding;

  if (session.phase === "wait_glide") {
    if (gliding) {
      if (session.mode === "scan" && session.origin) {
        const cur = FIT_PATTERNS[session.patternIndex];
        const y = teleportToTest(
          player,
          session.origin,
          cur ? cur.pitch : player.getRotation().x,
          cur ? cur.yaw : player.getRotation().y,
        );
        if (y === null) {
          finishSession(player, session, "TP失敗のため中止しました");
          return;
        }
        session.phase = "wait_input_clear";
        session.waitTicks = 0;
        player.sendMessage(
          `${CHAT_HEAD}[${TAG}] 滑空を検知、y=${Math.round(y)} へ TP しました。2 秒後に再 TP して検証を開始します（操作を離してください）`,
        );
        return;
      }
      session.phase = "measure";
      if (!session.waitNotified) {
        player.sendMessage(`${CHAT_HEAD}[${TAG}] 滑空を検知、記録を開始します`);
      }
      return;
    }

    session.waitTicks++;
    if (session.waitTicks >= WAIT_GLIDE_TIMEOUT) {
      finishSession(player, session, "滑空開始待ちがタイムアウトしました");
    }
    return;
  }

  if (session.phase === "wait_input_clear") {
    if (!gliding) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      session.waitNotified = true;
      player.sendMessage(`${CHAT_HEAD}[${TAG}] 滑空が解除されました。ジャンプで再滑空してください`);
      return;
    }
    session.waitTicks++;
    if (session.waitTicks >= INPUT_CLEAR_WAIT_TICKS) {
      if (session.origin) {
        const cur = FIT_PATTERNS[session.patternIndex];
        const y = teleportToTest(
          player,
          session.origin,
          cur ? cur.pitch : player.getRotation().x,
          cur ? cur.yaw : player.getRotation().y,
        );
        if (y === null) {
          finishSession(player, session, "TP失敗のため中止しました");
          return;
        }
      }
      session.phase = "settle";
      session.settleTicks = 0;
      player.sendMessage(`${CHAT_HEAD}[${TAG}] 再 TP 完了、残差検証を開始します`);
    }
    return;
  }

  if (session.phase === "settle") {
    if (!gliding) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      if (!session.waitNotified) {
        session.waitNotified = true;
        player.sendMessage(`${CHAT_HEAD}[${TAG}] 滑空が解除されました。ジャンプで再滑空してください`);
      }
      return;
    }
    if (player.isOnGround) {
      finishSession(player, session, "接地により終了");
      return;
    }
    session.settleTicks++;
    if (session.settleTicks >= SETTLE_TICKS) {
      session.phase = "apply_v0";
    }
    return;
  }

  if (session.phase === "apply_v0") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      return;
    }
    const pattern = FIT_PATTERNS[session.patternIndex];
    if (pattern) {
      const cur = player.getVelocity();
      try {
        player.applyImpulse({
          x: pattern.initVelocity.x - cur.x,
          y: pattern.initVelocity.y - cur.y,
          z: pattern.initVelocity.z - cur.z,
        });
      } catch {}
    }
    session.postV0Ticks = 0;
    session.phase = "post_v0_settle";
    return;
  }

  if (session.phase === "post_v0_settle") {
    if (!gliding || player.isOnGround) {
      session.phase = "wait_glide";
      session.waitTicks = 0;
      return;
    }
    session.postV0Ticks++;
    if (session.postV0Ticks >= POST_V0_SETTLE_TICKS) {
      session.phase = "measure";
    }
    return;
  }

  // measure phase
  if (!gliding || player.isOnGround) {
    if (session.mode === "scan" && session.samples.length >= 2) {
      advancePattern(player, session);
      return;
    }
    finishSession(player, session, player.isOnGround ? "接地により終了" : "滑空終了により終了");
    return;
  }

  const rot = player.getRotation();
  session.samples.push({
    tick: session.elapsed,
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
  });
  session.elapsed++;

  if (session.elapsed >= session.totalTicks) {
    if (session.mode === "scan") {
      advancePattern(player, session);
    } else {
      finishSession(player, session);
    }
  }
}

/**
 * Java 版エリトラ更新式の残差検証コマンドを登録します。
 */
export function initElytraFitCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(MODE_ENUM, [...MODE_VALUES]);
    registerElytraEffectEnum(event.customCommandRegistry);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "Java版エリトラ更新式（0.99/0.98/0.99・視線アライン0.1等）を当てはめて残差を確認します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: MODE_ENUM, type: CustomCommandParamType.Enum },
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "detail", type: CustomCommandParamType.Boolean },
          { name: ELYTRA_EFFECT_ENUM, type: CustomCommandParamType.Enum },
        ],
      },
      (origin, modeParam?: string, ticksParam?: number, detailParam?: boolean, effectParam?: string) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }

        system.run(() => {
          if (!player.isValid) return;

          const running = sessions.get(player.id);
          if (running) {
            finishSession(player, running, "検証を打ち切りました");
            return;
          }

          if (!hasElytraEquipped(player)) {
            player.sendMessage(
              `${CHAT_HEAD}[${TAG}] ${CHAT_BODY}チェストスロットにエリトラ（minecraft:elytra）を装備してから実行してください`,
            );
            return;
          }

          const mode: Mode = (MODE_VALUES as readonly string[]).includes(modeParam ?? "")
            ? (modeParam as Mode)
            : "scan";
          const defaultTicks = mode === "scan" ? DEFAULT_SCAN_TICKS : DEFAULT_FREE_TICKS;
          const totalTicks = Math.min(MAX_TICKS, Math.max(MIN_TICKS, Math.floor(ticksParam ?? defaultTicks)));
          const detail = detailParam ?? false;
          const effect = resolveElytraEffectState(player, effectParam);
          const wasGliding = player.isGliding;

          let savedOrigin: OriginState | null = null;
          if (mode === "scan") {
            savedOrigin = {
              location: { ...player.location },
              rotation: player.getRotation(),
              dimension: player.dimension,
            };
            if (wasGliding) {
              const first = FIT_PATTERNS[0];
              const y = teleportToTest(player, savedOrigin, first.pitch, first.yaw);
              if (y === null) return;
            }
          }

          const phase: Session["phase"] =
            mode === "scan" ? (wasGliding ? "settle" : "wait_glide") : wasGliding ? "measure" : "wait_glide";

          const session: Session = {
            mode,
            totalTicks,
            detail,
            effect,
            origin: savedOrigin,
            patternIndex: 0,
            phase,
            waitTicks: 0,
            waitNotified: false,
            settleTicks: 0,
            postV0Ticks: 0,
            elapsed: 0,
            samples: [],
            completedCount: 0,
          };
          sessions.set(player.id, session);

          const effTag = formatElytraEffectTag(effect);
          const note =
            mode === "scan"
              ? wasGliding
                ? `自動検証開始 (${FIT_PATTERNS.length} パターン × ${totalTicks}t)`
                : `滑空状態になるまで待機します（滑空開始後に y=5000 へ TP して ${FIT_PATTERNS.length} パターンを検証）`
              : wasGliding
                ? `手動滑空を記録開始 (${totalTicks}t)`
                : `滑空開始を待機しています (${totalTicks}t)`;
          player.sendMessage(`${CHAT_HEAD}[${TAG}] ${mode}${effTag}${detail ? " detail" : ""}: ${note}`);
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
