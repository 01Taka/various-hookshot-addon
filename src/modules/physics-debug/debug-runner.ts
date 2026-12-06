import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
  world,
} from "@minecraft/server";
import { clearDebugHud, DebugLogKind, emitDebugLog, refreshDebugHud } from "./chat-format";

/**
 * 物理デバッグ計測コマンド群を「連続実行 (`prun`)」と「単体引数呼び出し (`pcall`)」の
 * 2 コマンドへ統合する共通ランナー。
 *
 * - /various_hookshot_addon:prun <steps> [detail]
 * - /various_hookshot_addon:pcall <name> [args] [detail]
 */

export const DEBUG_CALLBACK_VALUES = [
  "elytra",
  "elytrafit",
  "elytrainput",
  "elytraverify",
  "effectverify",
  "airinput",
  "groundinput",
  "waterinput",
  "waterground",
  "swim",
  "jump",
  "physics_scan",
  "gravity_scan",
  "hold_scan",
] as const;

export type DebugCallbackName = (typeof DEBUG_CALLBACK_VALUES)[number];

const CALLBACK_ENUM = "various_hookshot_addon:debug_callback";
const PRUN_CMD = "various_hookshot_addon:prun";
const PCALL_CMD = "various_hookshot_addon:pcall";
const RUNNER_TAG = "PRun";
const INTER_CALLBACK_COOLDOWN_TICKS = 3;

export interface CallbackArgs {
  kv: Record<string, string>;
  positional: string[];
  detail: boolean;
  raw: string;
}

export interface DebugCallbackContext {
  player: Player;
  args: CallbackArgs;
  log: (kind: DebugLogKind, text: string, bare?: boolean) => void;
  done: () => void;
  enqueueNext: (name: DebugCallbackName, rawArgs?: string) => void;
}

export interface DebugCallbackInstance {
  step: () => void;
  cleanup: () => void;
}

export interface DebugCallbackDef {
  name: DebugCallbackName;
  tag: string;
  description: string;
  start: (ctx: DebugCallbackContext) => DebugCallbackInstance | null;
}

interface QueuedStep {
  name: DebugCallbackName;
  rawArgs: string;
}

interface RunnerSession {
  mode: "prun" | "pcall";
  detail: boolean | undefined;
  queue: QueuedStep[];
  index: number;
  current: DebugCallbackInstance | null;
  currentTag: string;
  cooldownTicks: number;
  finished: boolean;
}

const registry = new Map<DebugCallbackName, DebugCallbackDef>();
const activeSessions = new Map<string, RunnerSession>();
let runnerInitialized = false;

export function registerDebugCallback(def: DebugCallbackDef): void {
  registry.set(def.name, def);
}

export function parseCallbackArgs(raw: string | undefined, detailParam?: boolean): CallbackArgs {
  const cleaned = (raw ?? "").trim();
  const kv: Record<string, string> = {};
  const positional: string[] = [];

  if (cleaned.length > 0) {
    const tokens = cleaned.split(/[\s,、]+/).filter((t) => t.length > 0);
    for (const rawTok of tokens) {
      const tok = rawTok.replace(/^["']|["']$/g, "");
      const eq = tok.indexOf("=");
      if (eq > 0) {
        const k = tok.slice(0, eq).trim().toLowerCase();
        const v = tok.slice(eq + 1).trim();
        kv[k] = v;
      } else {
        positional.push(tok);
      }
    }
  }

  let detail = detailParam ?? false;
  if (detailParam === undefined && kv.detail !== undefined) {
    detail = kv.detail === "true" || kv.detail === "1";
  }

  return { kv, positional, detail, raw: cleaned };
}

export function argStr(args: CallbackArgs, key: string, posIdx?: number): string | undefined {
  if (args.kv[key] !== undefined) return args.kv[key];
  if (posIdx !== undefined && args.positional[posIdx] !== undefined) return args.positional[posIdx];
  return undefined;
}

export function argNum(args: CallbackArgs, key: string, posIdx?: number): number | undefined {
  const s = argStr(args, key, posIdx);
  if (s === undefined) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

export function argBool(args: CallbackArgs, key: string, posIdx?: number): boolean | undefined {
  const s = argStr(args, key, posIdx);
  if (s === undefined) return undefined;
  if (s === "true" || s === "1") return true;
  if (s === "false" || s === "0") return false;
  return undefined;
}

function stopSession(player: Player, session: RunnerSession, reason?: string): void {
  if (session.finished) return;
  session.finished = true;
  activeSessions.delete(player.id);
  clearDebugHud(player);
  if (session.current) {
    try {
      session.current.cleanup();
    } catch {
      // ignore
    }
    session.current = null;
  }
  if (reason) {
    emitDebugLog(player, { tag: RUNNER_TAG, kind: "warn", text: reason });
  }
}

function startNextStep(player: Player, session: RunnerSession): void {
  if (session.finished) return;
  if (session.index >= session.queue.length) {
    if (session.mode === "prun" && session.queue.length > 1) {
      emitDebugLog(player, {
        tag: RUNNER_TAG,
        kind: "head",
        text: `連続検証完了 (${session.queue.length}/${session.queue.length})`,
      });
    }
    stopSession(player, session);
    return;
  }

  const item = session.queue[session.index];
  const def = registry.get(item.name);
  if (!def) {
    emitDebugLog(player, {
      tag: RUNNER_TAG,
      kind: "error",
      text: `未登録のコールバック: ${item.name}`,
    });
    session.index++;
    startNextStep(player, session);
    return;
  }

  if (session.mode === "prun" && session.queue.length > 1) {
    emitDebugLog(player, {
      tag: RUNNER_TAG,
      kind: "status",
      text: `(${session.index + 1}/${session.queue.length}) ${def.name} 開始`,
    });
  }

  const parsed = parseCallbackArgs(item.rawArgs, session.detail);
  let stepEnded = false;
  const ctx: DebugCallbackContext = {
    player,
    args: parsed,
    log: (kind, text, bare) => emitDebugLog(player, { tag: def.tag, kind, text, bare }),
    done: () => {
      if (stepEnded || session.finished) return;
      stepEnded = true;
      session.current = null;
      clearDebugHud(player);
      try {
        player.clearVelocity();
      } catch {}
      session.index++;
      if (session.index < session.queue.length) {
        // コールバック間の独立性を保つため数 tick クールダウンを挟む
        session.cooldownTicks = INTER_CALLBACK_COOLDOWN_TICKS;
      } else {
        startNextStep(player, session);
      }
    },
    enqueueNext: (name, rawArgs = "") => {
      session.queue.splice(session.index + 1, 0, { name, rawArgs });
    },
  };

  session.currentTag = def.tag;
  const instance = def.start(ctx);
  if (!instance) {
    if (!stepEnded && !session.finished) {
      stepEnded = true;
      session.index++;
      startNextStep(player, session);
    }
    return;
  }
  if (!stepEnded && !session.finished) {
    session.current = instance;
  }
}

function launchSession(
  player: Player,
  mode: "prun" | "pcall",
  queue: QueuedStep[],
  detail: boolean | undefined,
): void {
  const existing = activeSessions.get(player.id);
  if (existing) {
    stopSession(player, existing, "計測を打ち切りました");
    return;
  }

  const session: RunnerSession = {
    mode,
    detail,
    queue,
    index: 0,
    current: null,
    currentTag: RUNNER_TAG,
    cooldownTicks: 0,
    finished: false,
  };
  activeSessions.set(player.id, session);
  startNextStep(player, session);
}

/**
 * `/various_hookshot_addon:prun` と `/various_hookshot_addon:pcall` を登録し、1 tick ループを開始します。
 */
export function initDebugRunner(): void {
  if (runnerInitialized) return;
  runnerInitialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(CALLBACK_ENUM, [...DEBUG_CALLBACK_VALUES]);

    event.customCommandRegistry.registerCommand(
      {
        name: PRUN_CMD,
        description:
          "検証コールバック名を空白・カンマ区切りで並べて順番に連続実行します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        mandatoryParameters: [{ name: "steps", type: CustomCommandParamType.String }],
        optionalParameters: [{ name: "detail", type: CustomCommandParamType.Boolean }],
      },
      (origin, stepsParam: string, detailParam?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          if (!player.isValid) return;
          const running = activeSessions.get(player.id);
          if (running) {
            stopSession(player, running, "計測を打ち切りました");
            return;
          }
          const tokens = (stepsParam ?? "")
            .split(/[\s,、]+/)
            .map((s) => s.trim())
            .filter((s) => s.length > 0);
          if (tokens.length === 0) {
            emitDebugLog(player, {
              tag: RUNNER_TAG,
              kind: "error",
              text: `コールバック名を 1 つ以上指定してください。候補: ${DEBUG_CALLBACK_VALUES.join(", ")}`,
            });
            return;
          }
          const invalid = tokens.filter(
            (t) => !(DEBUG_CALLBACK_VALUES as readonly string[]).includes(t),
          );
          if (invalid.length > 0) {
            emitDebugLog(player, {
              tag: RUNNER_TAG,
              kind: "error",
              text: `不明なコールバック: ${invalid.join(", ")} / 候補: ${DEBUG_CALLBACK_VALUES.join(", ")}`,
            });
            return;
          }
          const queue: QueuedStep[] = tokens.map((t) => ({
            name: t as DebugCallbackName,
            rawArgs: "",
          }));
          launchSession(player, "prun", queue, detailParam);
        });
        return { status: CustomCommandStatus.Success };
      },
    );

    event.customCommandRegistry.registerCommand(
      {
        name: PCALL_CMD,
        description:
          "指定した検証コールバック 1 つを引数付きで呼び出します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        mandatoryParameters: [{ name: CALLBACK_ENUM, type: CustomCommandParamType.Enum }],
        optionalParameters: [
          { name: "args", type: CustomCommandParamType.String },
          { name: "detail", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, nameParam: string, argsParam?: string, detailParam?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return { status: CustomCommandStatus.Failure, message: "プレイヤーのみ実行できます。" };
        }
        system.run(() => {
          if (!player.isValid) return;
          const running = activeSessions.get(player.id);
          if (running) {
            stopSession(player, running, "計測を打ち切りました");
            return;
          }
          if (!(DEBUG_CALLBACK_VALUES as readonly string[]).includes(nameParam)) {
            emitDebugLog(player, {
              tag: RUNNER_TAG,
              kind: "error",
              text: `不明なコールバック: ${nameParam}`,
            });
            return;
          }
          launchSession(
            player,
            "pcall",
            [{ name: nameParam as DebugCallbackName, rawArgs: argsParam ?? "" }],
            detailParam,
          );
        });
        return { status: CustomCommandStatus.Success };
      },
    );
  });

  let hudTick = 0;
  system.runInterval(() => {
    if (activeSessions.size === 0) return;
    hudTick = (hudTick + 1) % 10;
    for (const player of world.getAllPlayers()) {
      const session = activeSessions.get(player.id);
      if (!session) continue;
      if (session.cooldownTicks > 0) {
        session.cooldownTicks--;
        if (session.cooldownTicks === 0) startNextStep(player, session);
        continue;
      }
      if (session.current) {
        if (hudTick === 0) refreshDebugHud(player);
        session.current.step();
      }
    }
    for (const [id, session] of activeSessions.entries()) {
      if (!world.getEntity(id)) {
        if (session.current) {
          try {
            session.current.cleanup();
          } catch {}
        }
        activeSessions.delete(id);
      }
    }
  }, 1);
}
