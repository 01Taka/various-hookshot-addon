import { BlockPermutation, Dimension, Player, system, Vector3 } from "@minecraft/server";
import {
  calculateAxisModelImpulse,
  ContributeSnapshot,
  EngineSimulator,
  getPlayerAxisModels,
  MotionCore,
  motionOwner,
  MotionOutput,
  MotionSolveOptions,
  PlayerMedium,
  predictAxisModelVelocity,
  readPlayerMedium,
  tickMotionPlayer,
} from "../../../lib/addon-utils";
import { STALE_READING_MIN_SPEED as STALE_MIN_SPEED } from "../../../lib/addon-utils/physics/correction.constants";
import { CHAT_BODY, CHAT_HEAD, sendSeriesDetail } from "../chat-format";

/**
 * MotionSystem の実機検証（motiontest）の共通の部分：ケースを順に、場所の準備 → 計測 → 片付けで回し、
 * tick ごとの記録を残す。集計・表示はテストごと（tests-*.ts）。
 *
 * 1 ケースの流れ：
 *   1. 準備：基準の位置（実行した位置の真上の高い空）+ start へ移し、ブロックを置き、settle tick 止める。
 *      kick があれば、その次の tick（移さない tick）に、次の速度がちょうど kick になるインパルスを加える
 *      （移した tick に加えると、移すのに打ち消されて初速が入らないことがあった）。
 *      計測の初めの 3 tick に初速が半分も入っていなければ、ケースの note に書く。
 *   2. waitFor があれば、それが true になるまで待つ（止めない。P-3 のダッシュジャンプ・落下）
 *   3. 計測：毎 tick、記録 → 加える。
 *      - contribute だけ：システム（テスト用の MotionCore を tickMotionPlayer で）で加える
 *      - direct だけ：direct が返すインパルスを直接加える（システムを通さない）
 *      - 両方：システムで加えたあと、direct を「システムの外のインパルス」として加える（1-2）
 *      - 両方 + shadow：direct で加え、システムは裏で回すだけ（加えない。インパルスの差を記録）
 *   4. 片付け：置いたブロックを戻す
 *   5. simulate があれば、同じ contribute を理想のエンジン（EngineSimulator）で、計測の最初の tick の位置・速度から
 *      同じ tick 数だけ回し、run.sim に残す（実機とシミュレーターの違い＝エンジンの見込み違い、を見るため）
 *
 * チャットに出す行は、コンテンツログにも console.log で出す（チャットは遡れる行数に限りがあるので）。
 */

export interface BlockSpec {
  /** 基準の位置からのずれ（ブロックの座標） */
  min: Vector3;
  max?: Vector3;
  type: string;
}

export interface MotionTestRecord {
  t: number;
  location: Vector3;
  velocity: Vector3;
  onGround: boolean;
  medium: PlayerMedium;
  /** 古い読み取り（位置が前の tick と同じで、速さが 0.001 より大きいか、速度もまったく同じ） */
  stale: boolean;
  /** システムが予測で置き換えたか */
  predicted: boolean;
  /** システムが使った位置（予測込み） */
  position: Vector3;
  /** 予測した次の tick の速度（システムの次の速度、またはバニラ + 外のインパルスの分） */
  next: Vector3;
  /** 加えたインパルス（全部） */
  impulse: Vector3;
  systemImpulse: Vector3;
  externalImpulse: Vector3;
  /** 外のインパルスを加えた回数 */
  externalCalls: number;
  intervened: boolean;
  clamped: boolean;
  constraintImpulse: Vector3;
  /** 裏で回したシステムのインパルス（shadow のとき） */
  shadowImpulse: Vector3 | null;
  view: Vector3;
  input: { x: number; y: number } | null;
  jumping: boolean;
  sneaking: boolean;
  values: Record<string, number>;
}

export interface CaseContext {
  player: Player;
  /** 基準の位置（ブロックの角） */
  base: Vector3;
  /** 始めた位置（基準の位置 + start） */
  start: Vector3;
  /** 計測の tick（0 から） */
  t: number;
  records: MotionTestRecord[];
  /** ケースが自由に使う置き場所 */
  data: Record<string, unknown>;
}

export interface MotionTestCase {
  label: string;
  /** 集計で使う、ケースの条件 */
  meta?: Record<string, unknown>;
  ticks: number;
  /** 始める位置（基準の位置からのずれ） */
  start: Vector3;
  blocks?: BlockSpec[];
  /** 準備の後、移さない tick に与える初速（次の tick の速度がこれになるインパルスを加える） */
  kick?: Vector3;
  /** true で、同じ contribute を理想のエンジンでも回して run.sim に残す（空中だけ） */
  simulate?: boolean;
  /**
   * シミュレーターに、実機と同じ tick で古い読み取り（クライアントが進めない）を起こすか（2-4）。
   * 古い読み取りの種類は混ざっている（v1.0.482・483）ので、既定は起こさない（理想のエンジン）
   */
  simStale?: boolean;
  /** 準備で止める tick 数（省略時 3） */
  settleTicks?: number;
  /** 始める前に出すメッセージ */
  prompt?: string;
  /** 計測の途中で出すメッセージ（t の tick に） */
  messages?: { at: number; text: string }[];
  /** true になるまで計測を始めない（止めない） */
  waitFor?: (ctx: CaseContext) => boolean;
  /** waitFor の上限（省略時 400 tick） */
  waitTimeout?: number;
  /** 計測の最初の tick に 1 回呼ぶ（始めた位置を覚えるなど） */
  onStart?: (ctx: CaseContext) => void;
  solveOptions?: MotionSolveOptions;
  contribute?: (ctx: CaseContext, snapshot: ContributeSnapshot, out: MotionOutput) => void;
  /** 直接加えるインパルス（配列なら別々に applyImpulse する） */
  direct?: (ctx: CaseContext) => Vector3 | Vector3[] | null;
  /** contribute を裏で回すだけにして、direct で動かす */
  shadow?: boolean;
  /** tick ごとの追加の値 */
  values?: (ctx: CaseContext, record: MotionTestRecord) => Record<string, number>;
  /** true で早めに終える */
  stop?: (ctx: CaseContext, record: MotionTestRecord) => boolean;
}

export interface CaseRun {
  testCase: MotionTestCase;
  records: MotionTestRecord[];
  base: Vector3;
  data: Record<string, unknown>;
  /** 終わった理由（ticks・stop 以外なら書く）や、初速が入らなかったこと */
  note: string;
  /** simulate のとき、理想のエンジンで回した tick ごとの位置・速度（records と同じ長さ） */
  sim?: { location: Vector3; velocity: Vector3 }[];
}

export interface MotionTest {
  id: string;
  /** チャットの見出し（例：1-1） */
  tag: string;
  title: string;
  /** プレイヤーの入力が要る（all では走らせない） */
  input?: boolean;
  /** 確かめ終わった理由（書いてあれば all では走らせない。単独では走らせられる） */
  settled?: string;
  cases: () => MotionTestCase[];
  report: (out: ReportOutput, runs: CaseRun[], detail: boolean) => void;
}

export interface ReportOutput {
  head(text: string): void;
  line(text: string): void;
}

/** チャットに出した行（まとめて流すときに、判定だけを後で出し直すため） */
export interface ReportLine {
  head: boolean;
  text: string;
}

/** テストが終わったときに呼ぶ。stopped は、もう一度実行して止めたとき */
export type TestDoneCallback = (lines: ReportLine[], stopped: boolean) => void;

const ZERO: Vector3 = { x: 0, y: 0, z: 0 };
const BASE_Y = 260;
const DEFAULT_SETTLE = 3;
const DEFAULT_WAIT_TIMEOUT = 400;
/** 基準の位置からこれより下に落ちたら止める */
const FALL_LIMIT = 80;
const OWNER = motionOwner("motiontest");

type Phase = "prepare" | "kick" | "wait" | "run";

interface Session {
  test: MotionTest;
  cases: MotionTestCase[];
  index: number;
  detail: boolean;
  origin: Vector3;
  dimension: Dimension;
  /** 今のケースの計測中に飛んでいた tick 数 */
  flyingTicks: number;
  base: Vector3;
  phase: Phase;
  phaseTicks: number;
  ctx: CaseContext | null;
  core: MotionCore<Player> | null;
  shadowCore: MotionCore<Player> | null;
  placed: { location: Vector3; permutation: BlockPermutation }[];
  runs: CaseRun[];
  intervalId: number;
  log: ReportLine[];
  onDone?: TestDoneCallback;
  /** チャットに本文を出さない（all） */
  quiet: boolean;
}

const sessions = new Map<string, Session>();

function copy(v: Vector3): Vector3 {
  return { x: v.x, y: v.y, z: v.z };
}

function add(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function isZero(v: Vector3): boolean {
  return v.x === 0 && v.y === 0 && v.z === 0;
}

export function isRunning(player: Player): boolean {
  return sessions.has(player.id);
}

export function stopTest(player: Player): void {
  const s = sessions.get(player.id);
  if (!s) return;
  finish(player, s, "停止", true);
}

/** quiet のときはチャットに出さず、コンテンツログ（console.log）と log だけに残す（all で、チャットが流れないように） */
function out(player: Player, tag: string, log?: ReportLine[], quiet = false): ReportOutput {
  return {
    head: (text) => {
      log?.push({ head: true, text });
      if (!quiet) player.sendMessage(`${CHAT_HEAD}[MT ${tag}] ${text}`);
      console.log(`[MT ${tag}] ${text}`);
    },
    line: (text) => {
      log?.push({ head: false, text });
      if (!quiet) player.sendMessage(`${CHAT_BODY}${text}`);
      console.log(`[MT ${tag}]   ${text}`);
    },
  };
}

function restoreBlocks(s: Session): void {
  for (let i = s.placed.length - 1; i >= 0; i--) {
    const p = s.placed[i];
    try {
      s.dimension.getBlock(p.location)?.setPermutation(p.permutation);
    } catch {}
  }
  s.placed = [];
}

function placeBlocks(s: Session, blocks: BlockSpec[] | undefined): void {
  if (!blocks) return;
  for (const spec of blocks) {
    const max = spec.max ?? spec.min;
    for (let x = Math.min(spec.min.x, max.x); x <= Math.max(spec.min.x, max.x); x++) {
      for (let y = Math.min(spec.min.y, max.y); y <= Math.max(spec.min.y, max.y); y++) {
        for (let z = Math.min(spec.min.z, max.z); z <= Math.max(spec.min.z, max.z); z++) {
          const location = { x: s.base.x + x, y: s.base.y + y, z: s.base.z + z };
          try {
            const block = s.dimension.getBlock(location);
            if (!block) continue;
            s.placed.push({ location, permutation: block.permutation });
            block.setType(spec.type);
          } catch {}
        }
      }
    }
  }
}

function finish(player: Player, s: Session, message: string, stopped = false): void {
  system.clearRun(s.intervalId);
  sessions.delete(player.id);
  restoreBlocks(s);
  if (!player.isValid) return;
  try {
    player.teleport(s.origin, { dimension: s.dimension, keepVelocity: false });
  } catch {}
  const o = out(player, s.test.tag, s.log, s.quiet);
  if (s.runs.length > 0) {
    try {
      s.test.report(o, s.runs, s.detail);
    } catch (e) {
      // 失敗は quiet でもチャットに出し、まとめにも出るよう「判定」の見出しで出す
      o.head(`判定：集計で失敗: ${String(e)}`);
      if (s.quiet) player.sendMessage(`${CHAT_HEAD}[MT ${s.test.tag}]${CHAT_BODY} 集計で失敗: ${String(e)}`);
    }
    // 飛行中・読み取りが止まっていたケースは、どのテストでも結果を使わない（まとめに出るよう「判定」の見出しで出す）
    const unusable = s.runs.filter((r) => /飛んでいた|読み取りが止まっていた/.test(r.note));
    if (unusable.length > 0) {
      o.head(`判定：${unusable.length}/${s.runs.length} ケースは結果を使わない → 飛行中・スリープの後などでクライアントが止まっていた。ワールドに入り直して走らせ直す`);
      const shown = unusable.slice(0, 5).map((r) => `${r.testCase.label}（${r.note}）`);
      o.line(shown.join("、") + (unusable.length > 5 ? ` ほか ${unusable.length - 5} ケース` : ""));
    }
    // 古い読み取りが多い回は、損失・効き・制約のどれも揺れが大きい（v1.0.483 の 2 回：2-1 で 55・58/200、1-2 が −18〜−37）。
    // 結果を参考にとどめるよう、まとめに出す
    const total = s.runs.reduce((a, r) => a + r.records.length, 0);
    const stale = s.runs.reduce((a, r) => a + r.records.filter((x) => x.stale).length, 0);
    if (total > 0 && stale / total > HEAVY_STALE_RATIO) {
      o.head(`判定：古い読み取りが多い回（${Math.round((stale / total) * 100)}%、${stale}/${total}）→ この回の値は参考。ゲームが重くない状態で走らせ直す`);
    }
    if (s.detail) sendDetail(player, s);
  }
  o.head(`${CHAT_BODY}${message}（${s.runs.length}/${s.cases.length} ケース）`);
  s.onDone?.(s.log, stopped);
}

/** tick ごとの予測と実測の差（古い読み取りの tick は "-"） */
function sendDetail(player: Player, s: Session): void {
  for (const run of s.runs) {
    const recs = run.records;
    const series = (["x", "y", "z"] as const).map((a) => ({
      label: `r${a}`,
      values: recs.map((r, i): number | string => {
        const prev = recs[i - 1];
        if (!prev || r.stale || prev.stale) return "-";
        return r.velocity[a] - prev.next[a];
      }),
    }));
    sendSeriesDetail(player, `MT ${s.test.tag}`, `${run.testCase.label} 予測と実測の差`, series);
  }
}

function startCase(player: Player, s: Session): void {
  restoreBlocks(s);
  if (s.index >= s.cases.length) {
    finish(player, s, "完了");
    return;
  }
  const c = s.cases[s.index];
  s.phase = "prepare";
  s.phaseTicks = 0;
  s.ctx = { player, base: s.base, start: add(s.base, c.start), t: 0, records: [], data: {} };
  s.core = null;
  s.shadowCore = null;
  if (c.prompt) out(player, s.test.tag, undefined, s.quiet).head(`${CHAT_BODY}${c.label}：${c.prompt}`);
}

function makeCore(s: Session, c: MotionTestCase): MotionCore<Player> {
  const core = new MotionCore<Player>(c.solveOptions ?? {});
  core.register(OWNER, {
    order: 0,
    contribute: (_player, snapshot, output) => {
      if (s.ctx && c.contribute) c.contribute(s.ctx, snapshot, output);
    },
  });
  return core;
}

function vanillaNext(medium: PlayerMedium, velocity: Vector3, onGround: boolean, impulse: Vector3): Vector3 {
  const models = getPlayerAxisModels(medium, velocity.y, onGround, { holdGravityBias: 0 });
  return predictAxisModelVelocity(models, velocity, impulse);
}

function readInput(player: Player): { x: number; y: number } | null {
  try {
    const v = player.inputInfo.getMovementVector();
    return { x: v.x, y: v.y };
  } catch {
    return null;
  }
}

function runTick(player: Player, s: Session): void {
  const c = s.cases[s.index];
  const ctx = s.ctx!;
  const startLocation = add(s.base, c.start);

  if (s.phase === "prepare") {
    const settle = c.settleTicks ?? DEFAULT_SETTLE;
    try {
      // 止めている間は毎 tick 始める位置に戻す（重力で落ちた分を残さない）
      player.teleport(startLocation, { dimension: s.dimension, keepVelocity: false });
      if (s.phaseTicks === 1) placeBlocks(s, c.blocks);
      player.clearVelocity();
    } catch {}
    s.phaseTicks++;
    if (s.phaseTicks > settle) {
      s.phase = c.kick && !isZero(c.kick) ? "kick" : c.waitFor ? "wait" : "run";
      s.phaseTicks = 0;
    }
    return;
  }

  if (s.phase === "kick") {
    // 移さない tick に、次の速度がちょうど kick になるインパルスを加え、読み取りに初速が見えるまで待ってから計測を始める
    // （移した直後や古い読み取りで、初速が 1〜2 tick 遅れて見える・入らないことがあった。v1.0.474 の 2-2）。
    // 4 tick 見えなければもう一度加え、8 tick で諦めて始める（kickMissed が note に書く）
    const k = c.kick!;
    const size = Math.hypot(k.x, k.y, k.z);
    let v: Vector3 = copy(ZERO);
    try {
      v = player.getVelocity();
    } catch {}
    const along = (v.x * k.x + v.y * k.y + v.z * k.z) / size;
    if (s.phaseTicks > 0 && along >= size * 0.5) {
      // 見えた tick から、そのまま計測を始める（1 tick でも待つと、制約なしで飛んでしまう。2-2 の 1.5）
      s.phase = c.waitFor ? "wait" : "run";
      s.phaseTicks = 0;
    } else {
      if (s.phaseTicks === 0 || s.phaseTicks === 4) {
        try {
          const models = getPlayerAxisModels(readPlayerMedium(player), v.y, player.isOnGround, { holdGravityBias: 0 });
          player.applyImpulse(calculateAxisModelImpulse(models, v, k));
        } catch {}
      }
      s.phaseTicks++;
      if (s.phaseTicks > 8) {
        s.phase = c.waitFor ? "wait" : "run";
        s.phaseTicks = 0;
      }
      return;
    }
  }

  if (s.phase === "wait") {
    s.phaseTicks++;
    if (c.waitFor!(ctx)) {
      s.phase = "run";
      s.phaseTicks = 0;
    } else if (s.phaseTicks > (c.waitTimeout ?? DEFAULT_WAIT_TIMEOUT)) {
      s.runs.push({ testCase: c, records: [], base: s.base, data: ctx.data, note: "待ち時間切れ" });
      s.index++;
      startCase(player, s);
      return;
    } else {
      return;
    }
  }

  // 計測
  if (ctx.t === 0) {
    s.core = c.contribute ? makeCore(s, c) : null;
    if (c.shadow) {
      s.shadowCore = s.core;
      s.core = null;
    }
    c.onStart?.(ctx);
  }
  for (const m of c.messages ?? []) {
    if (m.at === ctx.t) out(player, s.test.tag, undefined, s.quiet).head(`${CHAT_BODY}${m.text}`);
  }

  if (ctx.t === 0) s.flyingTicks = 0;
  try {
    if (player.isFlying) s.flyingTicks++;
  } catch {}
  const medium = readPlayerMedium(player);
  const location = copy(player.location);
  const velocity = copy(player.getVelocity());
  const onGround = player.isOnGround;
  const last = ctx.records[ctx.records.length - 1];
  const stale =
    last !== undefined &&
    last.location.x === location.x &&
    last.location.y === location.y &&
    last.location.z === location.z &&
    (Math.hypot(velocity.x, velocity.y, velocity.z) > STALE_MIN_SPEED ||
      // 止まりかけでも、速度までまったく同じなら古い読み取りとみなす（集計から外すだけ。システムの判定とは別）
      (last.velocity.x === velocity.x && last.velocity.y === velocity.y && last.velocity.z === velocity.z));

  let systemImpulse = copy(ZERO);
  let next: Vector3 | null = null;
  let predicted = false;
  let position = location;
  let intervened = false;
  let clamped = false;
  let constraintImpulse = copy(ZERO);
  let shadowImpulse: Vector3 | null = null;

  if (s.core) {
    s.core.beginTick();
    const { result } = tickMotionPlayer(s.core, player, true);
    predicted = result.snapshot.predicted;
    position = copy(result.snapshot.position);
    intervened = result.intervened;
    if (result.intervened) systemImpulse = copy(result.impulse);
    if (result.solve) {
      clamped = result.solve.clamped;
      for (const r of result.solve.constraintResults.values()) constraintImpulse = add(constraintImpulse, r.impulse);
      if (result.intervened) next = copy(result.solve.nextVelocity);
    }
  }
  if (s.shadowCore) {
    s.shadowCore.beginTick();
    const { result } = tickMotionPlayer(s.shadowCore, player, false);
    shadowImpulse = result.intervened ? copy(result.impulse) : copy(ZERO);
  }

  let externalImpulse = copy(ZERO);
  let externalCalls = 0;
  if (c.direct) {
    const d = c.direct(ctx);
    const list = d === null ? [] : Array.isArray(d) ? d : [d];
    for (const i of list) {
      if (isZero(i)) continue;
      try {
        player.applyImpulse(i);
        externalImpulse = add(externalImpulse, i);
        externalCalls++;
      } catch {}
    }
  }

  // 予測した次の速度：システムの次の速度（介入しなければバニラ）+ 外のインパルスの分
  const base = next ?? vanillaNext(medium, velocity, onGround, ZERO);
  const models = getPlayerAxisModels(medium, velocity.y, onGround, { holdGravityBias: 0 });
  next = {
    x: base.x + models.x.efficiency * externalImpulse.x,
    y: base.y + models.y.efficiency * externalImpulse.y,
    z: base.z + models.z.efficiency * externalImpulse.z,
  };

  const record: MotionTestRecord = {
    t: ctx.t,
    location,
    velocity,
    onGround,
    medium,
    stale,
    predicted,
    position,
    next,
    impulse: add(systemImpulse, externalImpulse),
    systemImpulse,
    externalImpulse,
    externalCalls,
    intervened,
    clamped,
    constraintImpulse,
    shadowImpulse,
    view: copy(player.getViewDirection()),
    input: readInput(player),
    jumping: player.isJumping,
    sneaking: player.isSneaking,
    values: {},
  };
  if (c.values) record.values = c.values(ctx, record);
  ctx.records.push(record);
  ctx.t++;

  const fell = location.y < s.base.y - FALL_LIMIT;
  if (ctx.t >= c.ticks || c.stop?.(ctx, record) || fell) {
    // 動いているはずなのに位置が変わらない tick（止まっている・接地中は数えない。天井に押しつけて止まっているのは本当に止まっている）
    const stale = ctx.records.filter(
      (r) => r.stale && !r.onGround && Math.hypot(r.velocity.x, r.velocity.y, r.velocity.z) > 0.02,
    ).length;
    const notes = [
      fell ? "落ちすぎで中断" : "",
      s.flyingTicks > 0 ? `飛んでいた（${s.flyingTicks} tick）` : "",
      // 半分を超える tick が古い読み取りなら、位置がほとんど届いていない（スリープの後にクライアントが止まった・重い）。結果は使わない
      stale > ctx.records.length / 2 ? `読み取りが止まっていた（動いているのに古い ${stale}/${ctx.records.length}）` : "",
      kickMissed(c, ctx.records) ? "初速が入らなかった" : "",
    ].filter(Boolean);
    s.runs.push({
      testCase: c,
      records: ctx.records,
      base: s.base,
      data: ctx.data,
      note: notes.join("・"),
      sim: simulateCase(c, ctx),
    });
    s.index++;
    startCase(player, s);
  }
}

/** 計測の初めの 3 tick に、kick の向きの速さが kick の半分にも届かなかった */
function kickMissed(c: MotionTestCase, records: MotionTestRecord[]): boolean {
  if (!c.kick || isZero(c.kick)) return false;
  const size = Math.hypot(c.kick.x, c.kick.y, c.kick.z);
  const along = (v: Vector3) => (v.x * c.kick!.x + v.y * c.kick!.y + v.z * c.kick!.z) / size;
  return !records.slice(0, 3).some((r) => along(r.velocity) >= size * 0.5);
}

/** 同じ contribute を、理想のエンジンで、計測の最初の tick の位置・速度から回す */
/** これより多くの tick が古い読み取りなら「古い読み取りが多い回」とする（落ち着いた回は 0〜12%） */
const HEAVY_STALE_RATIO = 0.15;

function simulateCase(c: MotionTestCase, ctx: CaseContext): CaseRun["sim"] {
  // 最初の新しい読み取りから回す（古い読み取りから始めると、初速の入る前の速度 0 から回してしまう。v1.0.474 の 2-1）。
  // それより前の tick は実機の値で埋める
  const start = ctx.records.slice(0, 4).findIndex((r) => !r.stale);
  const first = start >= 0 ? ctx.records[start] : undefined;
  if (!c.simulate || !c.contribute || !first) return undefined;
  const simCtx: CaseContext = { ...ctx, t: 0, records: [], data: { ...ctx.data } };
  const core = new MotionCore<Player>(c.solveOptions ?? {});
  core.register(OWNER, {
    order: 0,
    contribute: (_player, snapshot, output) => c.contribute!(simCtx, snapshot, output),
  });
  // 実機と同じ tick に古い読み取り（クライアントが進めない、skip）を起こす。シミュレーターだけ毎 tick 進むと、
  // 速く動く中心（2-4）などで、実機だけクライアントが失った tick の分ずれて見える
  const sim = new EngineSimulator({
    position: first.location,
    velocity: first.velocity,
    medium: first.medium,
    stale: c.simStale ? (tick) => ctx.records[start + tick]?.stale ?? false : undefined,
    staleModel: "skip",
  });
  const result: NonNullable<CaseRun["sim"]> = ctx.records
    .slice(0, start)
    .map((r) => ({ location: copy(r.location), velocity: copy(r.velocity) }));
  try {
    for (let t = start; t < ctx.records.length; t++) {
      simCtx.t = t;
      const reading = sim.read();
      result.push({ location: copy(reading.location), velocity: copy(reading.velocity) });
      core.beginTick();
      const r = core.tickPlayer("sim", ctx.player, reading, () => sim.medium);
      sim.step(r.intervened ? r.impulse : ZERO);
    }
  } catch {
    return undefined;
  }
  return result;
}

/** quiet：本文をチャットに出さない（all から。判定は onDone に渡す log からまとめに出る） */
export function startTest(player: Player, test: MotionTest, detail: boolean, onDone?: TestDoneCallback, quiet = false): void {
  const origin = copy(player.location);
  const dimension = player.dimension;
  const maxY = dimension.heightRange.max;
  const base = {
    x: Math.floor(origin.x),
    y: Math.min(BASE_Y, maxY - 50),
    z: Math.floor(origin.z),
  };
  const cases = test.cases();
  const s: Session = {
    test,
    cases,
    index: 0,
    detail,
    origin,
    dimension,
    flyingTicks: 0,
    base,
    phase: "prepare",
    phaseTicks: 0,
    ctx: null,
    core: null,
    shadowCore: null,
    placed: [],
    runs: [],
    intervalId: 0,
    log: [],
    onDone,
    quiet,
  };
  sessions.set(player.id, s);
  const ticks = cases.reduce((n, c) => n + c.ticks + (c.settleTicks ?? DEFAULT_SETTLE) + 1, 0);
  out(player, test.tag, undefined, quiet).head(
    `${CHAT_BODY}${test.title}：開始、${cases.length} ケース、約 ${Math.ceil(ticks / 20)} 秒（もう一度実行で停止）`,
  );
  startCase(player, s);
  s.intervalId = system.runInterval(() => {
    if (!player.isValid) {
      system.clearRun(s.intervalId);
      sessions.delete(player.id);
      restoreBlocks(s);
      return;
    }
    try {
      runTick(player, s);
    } catch (e) {
      finish(player, s, `失敗: ${String(e)}`);
    }
  }, 1);
}
