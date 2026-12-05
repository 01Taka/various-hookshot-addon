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
import { getPlayerStep, PlayerMedium } from "../../lib/addon-utils";
import { CHAT_BODY, CHAT_HEAD } from "./chat-format";

/**
 * プレイヤーの物理（player-physics.ts）を確かめる自動計測コマンド。
 * 状態ごとに、
 * - 水平の抗力（インパルスなしの tick の v' / v）
 * - 水平のインパルスの効き（インパルスを加えた tick の (v' − 抗力·v) / I）
 * - 縦のインパルスの効き（下向き・上向きのキック。(v' − 縦のモデル) / I）
 * - 縦の計測済みのモデル（0.98·(v − 0.08) など）からのずれ（インパルスなしの tick）
 * - 毎 tick インパルスを加え続けたとき（重力の打ち消しで浮かせる）の、縦のずれと水平の効き
 * を測り、状態ごとに 1 行チャットに出します。
 *
 *   /various_hookshot_addon:physscan [runs] [airY] [waterY] [group]
 *
 * - runs: 状態ごとの計測回数（省略時 3、最大 40。1 回 6 秒）
 * - airY: 空中の計測で TP する高さ（省略時 300）。下まで 160 ブロックほど空気のある高さにする
 * - waterY: 水中の計測で TP する高さ（省略時 60）。上下とも十分に水のある高さにする
 *   （y16〜105 が水、y106 以上が空気の水のフラットワールドを想定）
 * - group: 測る状態（省略時 all）
 *   - base：空中・空中＋低速落下・水中・水中＋低速落下（縦のモデルを計測済みの 4 つ）
 *   - new：地面（石）・氷・氷塊・青氷・浮遊・はしご・溶岩・クモの巣・粉雪
 *   - all：両方（check は含まない）
 *   - check：まだ決められなかったことだけ（空中・地面・溶岩・はしご・クモの巣。下を参照）
 *   - effects：はしご（効果なし）と、地面・水中・溶岩・はしご・クモの巣・粉雪に低速落下・浮遊を付けたとき
 *     （all には含まない。下を参照）
 *   - verify：まだ決められないことを確かめる（all には含まない。下を参照）
 *
 * 地面・はしご・溶岩・クモの巣・粉雪は、空中（airY の近く）に一時的にブロックを置いて測り、回ごとに元に戻します
 * （置く前が空気の所にだけ置き、空気でない所があればその状態を飛ばす）。溶岩はガラスで囲い、耐火を付けます。
 * 粉雪では凍えのダメージを防ぐため、耐性 V を付けます。
 * クモの巣・粉雪は、動いた量が速度の読み取りと合わない（Java 版では、動いた後に速度を 0 にする）可能性があるので、
 * new の状態では、前の tick からの位置の変化 d と速度の読み取り v の比（`dr`）も出します。
 *
 * 1 回ごとに TP し、SETTLE_TICKS 待ってから記録します（長さは状態ごと。既定はキック 60 tick ＋ 浮かせる 40 tick）。
 * - キック（t0〜kickTicks − 1）：kickEvery tick ごとに、水平（x）のインパルス ±H_KICK（t ≡ 2）と、
 *   縦のインパルス ±V_KICK（t ≡ kickEvery / 2 + 2。下・上の交互）を加えます（地面は水平だけ）。
 * - 浮かせる（kickTicks〜）：最初の tick に縦の速度を 0 にするインパルスを加え、その後は毎 tick、
 *   重力の打ち消しと水平の押し（hoverPushes を順に、同じ長さずつ）を加え続けます（地面は水平だけ）。
 *
 * group check は、1 回の計測（v1.0.10038）でまだ決められなかったことだけを、キックを詰めて測ります：
 * 地面の抗力（0.5335 と 0.546）、溶岩の効き、はしごの落下の上限、毎 tick 加え続けた水平の効きが約 0.85 になる
 * 理由（押しの大きさ 0.01・0.03・0.1 で比べる）、空中で浮かせたときの縦のずれ（0.0816 の食い違い）。
 *
 * group effects は、状態ごとに低速落下・浮遊を付けたときに縦・水平が変わるかを見ます（効果なしの値は new・check と比べる）。
 * 縦は v' = a·v + b の近似（vf）で比べます（はしごは落下の上限があるので fall で比べる）。地面に浮遊を付けると
 * 浮き上がって地面の状態にならないので、地面は低速落下だけです。空中＋低速落下・水中＋低速落下・浮遊（空中）は
 * base・new で測ってあります。
 *
 * group verify は、まだ決められないことを確かめます：
 * - 毎 tick インパルスを加え続けると、1 tick に約 0.005 失われる（地面）理由。押しを毎 tick・2 tick ごと・4 tick ごとに
 *   加えて比べる（hoverSegments）。間を空けると失われなければ、続けて加えたときだけ起きる。空中では、浮かせるときの
 *   重力の打ち消しも同じ間隔でまとめて加え、0.0816 の食い違い（hov）が間隔で変わるかを見る。押しの向きは区間ごとに
 *   反対にする（床から出ないため）。
 * - はしごの、落下の上限より遅いときの縦の動き（上限で切られた組を除いた近似 vfc。縦のキックを 0.08 に小さくする）。
 * - 水中＋浮遊の縦の式（縦のキックを 0.1 にして、速度の幅を広げる）。
 *
 * 縦のモデルを計測していない状態（浮遊・はしご・溶岩）は、インパルスなしの tick の v' を v の 1 次式
 * v' = a·v + b で近似し（`vf`）、縦の効き・浮かせるときの打ち消し・浮かせている間のずれは、この式で計算します。
 * 「仮の値」は、今のコードが使う値です（浮遊・はしご・溶岩は見分けていないので空中、地面は地面の摩擦 0.546）。
 * 位置が前の tick とまったく同じ読み取り（古い読み取り）を挟む組と、状態が想定と違う tick の組は使いません。
 * 計測中は移動キーなどを押さないでください。もう一度実行すると打ち切ります。
 * 終わったら元の位置に戻し、付けた効果を消して、短い時間「耐性 V」と「耐火」を付けます。
 */

const COMMAND_NAME = "various_hookshot_addon:physscan";
const TAG = "PScan";
const GROUP_ENUM = "various_hookshot_addon:physscan_group";
const GROUP_VALUES = ["all", "base", "new", "check", "effects", "verify"] as const;
type Group = (typeof GROUP_VALUES)[number];
const DEFAULT_RUNS = 3;
const MAX_RUNS = 40;
const DEFAULT_AIR_Y = 300;
const DEFAULT_WATER_Y = 60;
/** TP 直後に記録しない tick 数（TP 直後は読み取りが乱れ、TP 前の速度も消えるまで待つ） */
const SETTLE_TICKS = 20;
/** キックの段階の既定の長さ・キックの間隔、浮かせる段階の既定の長さ・水平の押し */
const DEFAULT_KICK_TICKS = 60;
const DEFAULT_KICK_EVERY = 20;
const DEFAULT_HOVER_TICKS = 40;
const DEFAULT_HOVER_PUSHES = [0.03];
/** 押しの大きさで比べるときの、水平の押し */
const PUSH_SWEEP = [0.01, 0.03, 0.1];
/** 水平・縦のキックの大きさ (blocks/tick) */
const H_KICK = 0.4;
const V_KICK = 0.2;
/** 水平の抗力を測るのに使う、tick の開始時の速さの下限 (blocks/tick) */
const MIN_DRAG_SPEED = 0.02;
/** 縦の 1 次式の近似に必要な組の数 */
const MIN_FIT_PAIRS = 8;
const EFFECT_TICKS = 20000;
const RESISTANCE_TICKS = 100;

/** 一時的に置く構造 */
type Setup = "none" | "floor" | "ladder" | "lava" | "fill";

interface Condition {
  label: string;
  group: ConditionGroup;
  /** TP 先：水中（waterY）か、それ以外（airY） */
  inWater: boolean;
  slowFalling: boolean;
  levitation: boolean;
  setup: Setup;
  /** floor のときの床のブロック、fill のときに埋めるブロック */
  floorBlock?: string;
  /** 縦のキックと浮かせる段階を行うか（地面は行わない） */
  vertical: boolean;
  /** 縦のモデルを計測済みか（false なら v' = a·v + b で近似する） */
  knownVertical: boolean;
  /** knownVertical でも、参考に v' = a·v + b の近似（vf）を出す */
  showFit?: boolean;
  /** キックの段階の長さとキックの間隔、浮かせる段階の長さと水平の押し（省略時は既定） */
  kickTicks?: number;
  kickEvery?: number;
  hoverTicks?: number;
  hoverPushes?: number[];
  /** 浮かせる段階の区間ごとの押しと間隔（period tick ごとに加える）。あれば hoverPushes の代わりに使う */
  hoverSegments?: Array<{ push: number; period: number }>;
  /** 縦のキックの大きさ（省略時 V_KICK） */
  vKick?: number;
}

type ConditionGroup = "base" | "new" | "check" | "effects" | "verify";

const BASE = { group: "base", slowFalling: false, levitation: false, setup: "none", vertical: true, knownVertical: true } as const;
const FLOOR = { group: "new", inWater: false, slowFalling: false, levitation: false, setup: "floor", vertical: false, knownVertical: true } as const;
const NEW_VERTICAL = { group: "new", inWater: false, slowFalling: false, levitation: false, vertical: true, knownVertical: false } as const;

const CONDITIONS: Condition[] = [
  { ...BASE, label: "air", inWater: false },
  { ...BASE, label: "air+slow", inWater: false, slowFalling: true },
  { ...BASE, label: "water", inWater: true },
  { ...BASE, label: "water+slow", inWater: true, slowFalling: true },
  { ...FLOOR, label: "ground", floorBlock: "minecraft:stone" },
  { ...FLOOR, label: "ice", floorBlock: "minecraft:ice" },
  { ...FLOOR, label: "packed_ice", floorBlock: "minecraft:packed_ice" },
  { ...FLOOR, label: "blue_ice", floorBlock: "minecraft:blue_ice" },
  { ...NEW_VERTICAL, label: "levitation", levitation: true, setup: "none" },
  // はしごは落下の速さに上限があり 1 次式で近似できないので、空中のモデルで計算する（落下の上限は fall で見る）
  { ...NEW_VERTICAL, label: "ladder", setup: "ladder", knownVertical: true, showFit: true },
  { ...NEW_VERTICAL, label: "lava", setup: "lava" },
  { ...NEW_VERTICAL, label: "cobweb", setup: "fill", floorBlock: "minecraft:web" },
  { ...NEW_VERTICAL, label: "powder_snow", setup: "fill", floorBlock: "minecraft:powder_snow" },
  // check：1 回では決められなかったことだけを、キックを詰めて測る
  // 空中：浮かせたときの縦のずれ（0.0816）と、押しの大きさごとの水平の効き
  { ...BASE, group: "check", label: "air", inWater: false, hoverTicks: 120, hoverPushes: PUSH_SWEEP },
  // 地面：抗力（速度がすぐ減るので 8 tick ごとにキック）と、押しの大きさごとの効き
  { ...FLOOR, group: "check", label: "ground", floorBlock: "minecraft:stone", kickTicks: 80, kickEvery: 8, hoverTicks: 60, hoverPushes: PUSH_SWEEP },
  // 溶岩：効き（抗力 0.5 なので 8 tick ごと）と、押しの大きさごとの効き
  { ...NEW_VERTICAL, group: "check", label: "lava", setup: "lava", kickTicks: 80, kickEvery: 8, hoverTicks: 60, hoverPushes: PUSH_SWEEP },
  // はしご：落下の上限（浮かせずに、キックと落下だけを長く見る）
  { ...NEW_VERTICAL, group: "check", label: "ladder", setup: "ladder", knownVertical: true, showFit: true, kickTicks: 100, kickEvery: 10, hoverTicks: 0 },
  // クモの巣：前の速度が残らないので、押しの大きさごとの水平の効きがきれいに測れる
  { ...NEW_VERTICAL, group: "check", label: "cobweb", setup: "fill", floorBlock: "minecraft:web", kickTicks: 40, kickEvery: 4, hoverTicks: 60, hoverPushes: PUSH_SWEEP },
  // effects：低速落下・浮遊を付けたときに変わるか
  { ...NEW_VERTICAL, group: "effects", label: "ladder", setup: "ladder", knownVertical: true, showFit: true, kickTicks: 100, kickEvery: 10, hoverTicks: 0 },
  { ...NEW_VERTICAL, group: "effects", label: "ladder+slow", setup: "ladder", slowFalling: true, knownVertical: true, showFit: true, kickTicks: 100, kickEvery: 10, hoverTicks: 0 },
  { ...NEW_VERTICAL, group: "effects", label: "ladder+lev", setup: "ladder", levitation: true, knownVertical: true, showFit: true, kickTicks: 100, kickEvery: 10, hoverTicks: 0 },
  { ...FLOOR, group: "effects", label: "ground+slow", floorBlock: "minecraft:stone", slowFalling: true, kickTicks: 80, kickEvery: 8 },
  { ...NEW_VERTICAL, group: "effects", label: "water+lev", inWater: true, levitation: true, setup: "none" },
  { ...NEW_VERTICAL, group: "effects", label: "lava+slow", setup: "lava", slowFalling: true, kickTicks: 80, kickEvery: 8 },
  { ...NEW_VERTICAL, group: "effects", label: "lava+lev", setup: "lava", levitation: true, kickTicks: 80, kickEvery: 8 },
  { ...NEW_VERTICAL, group: "effects", label: "cobweb+slow", setup: "fill", floorBlock: "minecraft:web", slowFalling: true, kickTicks: 40, kickEvery: 4 },
  { ...NEW_VERTICAL, group: "effects", label: "cobweb+lev", setup: "fill", floorBlock: "minecraft:web", levitation: true, kickTicks: 40, kickEvery: 4 },
  { ...NEW_VERTICAL, group: "effects", label: "powder_snow+slow", setup: "fill", floorBlock: "minecraft:powder_snow", slowFalling: true, kickTicks: 40, kickEvery: 4 },
  { ...NEW_VERTICAL, group: "effects", label: "powder_snow+lev", setup: "fill", floorBlock: "minecraft:powder_snow", levitation: true, kickTicks: 40, kickEvery: 4 },
  // verify：まだ決められないことを確かめる
  { ...BASE, group: "verify", label: "air", inWater: false, kickTicks: 20, hoverTicks: 200, hoverSegments: [
    { push: 0.03, period: 1 }, { push: 0.03, period: 2 }, { push: 0.03, period: 4 }, { push: 0.1, period: 1 }, { push: 0.1, period: 2 },
  ] },
  { ...FLOOR, group: "verify", label: "ground", floorBlock: "minecraft:stone", kickTicks: 16, kickEvery: 8, hoverTicks: 180, hoverSegments: [
    { push: 0.005, period: 1 }, { push: 0.03, period: 1 }, { push: 0.03, period: 2 }, { push: 0.03, period: 4 }, { push: 0.1, period: 1 }, { push: 0.1, period: 2 },
  ] },
  { ...NEW_VERTICAL, group: "verify", label: "cobweb", setup: "fill", floorBlock: "minecraft:web", kickTicks: 40, kickEvery: 4, hoverTicks: 180, hoverSegments: [
    { push: 0.01, period: 1 }, { push: 0.01, period: 2 }, { push: 0.03, period: 1 }, { push: 0.03, period: 2 }, { push: 0.1, period: 1 }, { push: 0.1, period: 4 },
  ] },
  { ...NEW_VERTICAL, group: "verify", label: "ladder", setup: "ladder", knownVertical: true, showFit: true, kickTicks: 120, kickEvery: 6, hoverTicks: 0, vKick: 0.08 },
  { ...NEW_VERTICAL, group: "verify", label: "water+lev", inWater: true, levitation: true, setup: "none", kickTicks: 100, kickEvery: 10, hoverTicks: 0, vKick: 0.1 },
];

function kickTicksOf(c: Condition): number {
  return c.kickTicks ?? DEFAULT_KICK_TICKS;
}

function measureTicksOf(c: Condition): number {
  return kickTicksOf(c) + (c.hoverTicks ?? DEFAULT_HOVER_TICKS);
}

/**
 * 浮かせている tick t の区間：水平の押し（hoverSegments では区間ごとに向きを反対にする）、間隔、この tick に加えるか、
 * 結果をまとめる名前（押し/間隔）
 */
function hoverSegmentAt(c: Condition, t: number): { push: number; period: number; onTick: boolean; key: string } {
  const segments = c.hoverSegments ?? (c.hoverPushes ?? DEFAULT_HOVER_PUSHES).map((push) => ({ push, period: 1 }));
  const hoverTicks = c.hoverTicks ?? DEFAULT_HOVER_TICKS;
  const span = Math.max(1, Math.ceil((hoverTicks - 1) / segments.length));
  const offset = t - kickTicksOf(c) - 1;
  const index = Math.min(segments.length - 1, Math.floor(offset / span));
  const { push, period } = segments[index];
  const sign = c.hoverSegments && index % 2 === 1 ? -1 : 1;
  return {
    push: sign * push,
    period,
    onTick: (offset - index * span) % period === 0,
    key: c.hoverSegments ? `${push}/${period}` : String(push),
  };
}

/**
 * 床：x は ±FLOOR_HALF_X、z は ±1。青氷では 1 回のキックで約 4 ブロック、浮かせる段階の押し（+0.03 を 40 tick）で
 * 約 10 ブロック滑るので、x に長くする
 */
const FLOOR_HALF_X = 20;
/** はしご：x は ±LADDER_HALF_X、高さ LADDER_HEIGHT（上の端が airY − 1） */
const LADDER_HALF_X = 12;
const LADDER_HEIGHT = 32;
/** 浮遊のときに TP する、はしごの上の端からの深さ（上に 20 ブロックほど余裕を残す） */
const LADDER_LEVITATION_DEPTH = 24;
/** 溶岩：内側は x ±LAVA_HALF_X・z ±LAVA_HALF、深さ LAVA_DEPTH（上の端が airY − 1）。TP 先は上の端から LAVA_ENTRY 下 */
const LAVA_HALF_X = 8;
const LAVA_HALF = 2;
const LAVA_DEPTH = 16;
const LAVA_ENTRY = 4;
/** クモの巣・粉雪：x ±FILL_HALF_X・z ±FILL_HALF、深さ FILL_DEPTH（上の端が airY − 1）。TP 先は上の端から FILL_ENTRY 下 */
const FILL_HALF_X = 6;
const FILL_HALF = 2;
const FILL_DEPTH = 14;
const FILL_ENTRY = 4;
/** dr（位置の変化 / 速度）に使う、速度の読み取りの下限 (blocks/tick) */
const MIN_DR_SPEED = 0.005;

interface Sample {
  location: Vector3;
  velocity: Vector3;
  /** 状態が想定どおりか */
  ok: boolean;
  /** この tick に加えたインパルス */
  impulse: Vector3;
  /** 浮かせ始めの tick（縦の速度を 0 にする。計算には使わない） */
  stop: boolean;
  /** 浮かせている tick（毎 tick インパルスを加え続ける） */
  hover: boolean;
  /** 浮かせている tick の区間の名前（押し/間隔） */
  hoverKey?: string;
}

type Pair = { before: number; after: number; impulse: number; key?: string };

interface ConditionResult {
  runs: number;
  /** 状態が想定と違った tick の数（水中のはずが水の外など） */
  wrongTicks: number;
  staleTicks: number;
  hDrag: number[];
  /** インパルスなしの tick の水平の組（|v| → 同じ向きの v'）。一定の量で減るかを見る */
  hFree: Pair[];
  hKicks: Pair[];
  hoverH: Pair[];
  /** インパルスなしの tick の縦の組（before → after） */
  vFree: Pair[];
  vKicks: Pair[];
  vHover: Pair[];
  /** 浮かせている間の、インパルスを加えなかった tick の組（間隔 2 以上の区間）。水平と縦 */
  hoverRestH: Pair[];
  vHoverRest: Pair[];
  /** 位置の変化 / 速度の読み取り（同じ tick の新しい読み取り）。x と y */
  moveRatioX: number[];
  moveRatioY: number[];
  /** 観測した速度の範囲（はしごの上限などを見る） */
  maxAbsVx: number;
  minVy: number;
  maxVy: number;
}

interface PlacedBlock {
  location: Vector3;
  previous: string;
}

interface Session {
  origin: { location: Vector3; rotation: Vector2; dimension: Dimension };
  runs: number;
  airY: number;
  waterY: number;
  /** 測る状態（CONDITIONS の番号） */
  conditions: number[];
  /** conditions の何番目か */
  index: number;
  run: number;
  phase: "settle" | "measure";
  phaseTick: number;
  samples: Sample[];
  results: Map<number, ConditionResult>;
  /** 今の回のために置いたブロック（回ごとに戻す） */
  placed: PlacedBlock[];
  /** 浮かせるときの縦の打ち消しに使う、この回の縦の近似（knownVertical が false のとき） */
  hoverFit: { a: number; b: number } | null;
  /** 浮かせるときに使う、この回のキックで測った縦の効き（knownVertical が false のとき。それ以外は 1） */
  hoverEff: number;
}

const sessions = new Map<string, Session>();
let initialized = false;

function emptyResult(): ConditionResult {
  return {
    runs: 0,
    wrongTicks: 0,
    staleTicks: 0,
    hDrag: [],
    hFree: [],
    hKicks: [],
    hoverH: [],
    vFree: [],
    vKicks: [],
    vHover: [],
    hoverRestH: [],
    vHoverRest: [],
    moveRatioX: [],
    moveRatioY: [],
    maxAbsVx: 0,
    minVy: Infinity,
    maxVy: -Infinity,
  };
}

function currentCondition(session: Session): Condition {
  return CONDITIONS[session.conditions[session.index]];
}

function conditionMedium(condition: Condition): PlayerMedium {
  const medium: PlayerMedium = { inWater: condition.inWater, slowFalling: condition.slowFalling };
  if (condition.levitation) medium.levitation = 1;
  if (condition.setup === "lava") medium.surrounding = "lava";
  if (condition.setup === "ladder") medium.surrounding = "ladder";
  if (condition.setup === "fill") medium.surrounding = condition.floorBlock === "minecraft:powder_snow" ? "powder_snow" : "cobweb";
  if (condition.floorBlock === "minecraft:ice" || condition.floorBlock === "minecraft:packed_ice") medium.floor = "ice";
  if (condition.floorBlock === "minecraft:blue_ice") medium.floor = "blue_ice";
  return medium;
}

function sameLocation(a: Vector3, b: Vector3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

// ---- 一時的なブロック ----

type Place = (dimension: Dimension, location: Vector3) => void;

function setType(type: string): Place {
  return (dimension, location) => dimension.setBlockType(location, type);
}

/** 空気の所にだけ置きます。置けなければ false */
function placeBlock(session: Session, location: Vector3, place: Place): boolean {
  const dimension = session.origin.dimension;
  try {
    const block = dimension.getBlock(location);
    if (!block || block.typeId !== "minecraft:air") return false;
    session.placed.push({ location, previous: block.typeId });
    place(dimension, location);
    return true;
  } catch {
    return false;
  }
}

/** 置いたブロックを戻します（溶岩などの液体を先に消してから、残りを後から置いたものから） */
function removePlaced(session: Session): void {
  const dimension = session.origin.dimension;
  for (const liquidPass of [true, false]) {
    for (let i = session.placed.length - 1; i >= 0; i--) {
      const p = session.placed[i];
      let isLiquid = false;
      try {
        const typeId = dimension.getBlock(p.location)?.typeId ?? "";
        isLiquid = typeId.includes("lava") || typeId.includes("water");
      } catch {}
      if (isLiquid !== liquidPass) continue;
      try {
        dimension.setBlockType(p.location, p.previous);
      } catch {}
    }
  }
  session.placed = [];
}

/** 状態に必要なブロックを置き、TP 先を返します。置けない所があれば undefined */
function buildSetup(session: Session, condition: Condition): Vector3 | undefined {
  const { location } = session.origin;
  const o = { x: Math.floor(location.x), y: session.airY, z: Math.floor(location.z) };
  let blocked = false;
  const put = (x: number, y: number, z: number, place: Place) => {
    if (!placeBlock(session, { x, y, z }, place)) blocked = true;
  };

  switch (condition.setup) {
    case "none":
      return {
        x: location.x,
        y: condition.inWater ? session.waterY : session.airY,
        z: location.z,
      };
    case "floor": {
      const place = setType(condition.floorBlock ?? "minecraft:stone");
      for (let dx = -FLOOR_HALF_X; dx <= FLOOR_HALF_X; dx++) {
        for (let dz = -1; dz <= 1; dz++) put(o.x + dx, o.y - 1, o.z + dz, place);
      }
      return blocked ? undefined : { x: o.x + 0.5, y: o.y, z: o.z + 0.5 };
    }
    case "ladder": {
      // 壁を z + 1 に置き、z の列に北向き（facing_direction 2）のはしごを付ける
      let ladder: Place = setType("minecraft:ladder");
      try {
        const permutation = BlockPermutation.resolve("minecraft:ladder", { facing_direction: 2 });
        ladder = (d, l) => d.setBlockPermutation(l, permutation);
      } catch {
        // 向きを指定できなければ、既定の向きで置く
      }
      const stone = setType("minecraft:stone");
      for (let dy = 1; dy <= LADDER_HEIGHT; dy++) {
        for (let dx = -LADDER_HALF_X; dx <= LADDER_HALF_X; dx++) put(o.x + dx, o.y - dy, o.z + 1, stone);
      }
      for (let dy = 1; dy <= LADDER_HEIGHT; dy++) {
        for (let dx = -LADDER_HALF_X; dx <= LADDER_HALF_X; dx++) {
          put(o.x + dx, o.y - dy, o.z, ladder);
        }
      }
      // 浮遊では上っていくので、下の方（上の端から 24 ブロック下）に TP する
      const dy = condition.levitation ? LADDER_LEVITATION_DEPTH : 2;
      return blocked ? undefined : { x: o.x + 0.5, y: o.y - dy, z: o.z + 0.5 };
    }
    case "lava": {
      const top = o.y - 1;
      const bottom = top - LAVA_DEPTH + 1;
      const ringX = LAVA_HALF_X + 1;
      const ring = LAVA_HALF + 1;
      const glass = setType("minecraft:glass");
      const lava = setType("minecraft:lava");
      // 囲い（ガラス）：底と 4 方の壁。上は開けておく
      for (let dx = -ringX; dx <= ringX; dx++) {
        for (let dz = -ring; dz <= ring; dz++) put(o.x + dx, bottom - 1, o.z + dz, glass);
      }
      for (let y = bottom; y <= top; y++) {
        for (let dx = -ringX; dx <= ringX; dx++) {
          for (let dz = -ring; dz <= ring; dz++) {
            if (Math.abs(dx) === ringX || Math.abs(dz) === ring) put(o.x + dx, y, o.z + dz, glass);
          }
        }
      }
      for (let y = bottom; y <= top; y++) {
        for (let dx = -LAVA_HALF_X; dx <= LAVA_HALF_X; dx++) {
          for (let dz = -LAVA_HALF; dz <= LAVA_HALF; dz++) put(o.x + dx, y, o.z + dz, lava);
        }
      }
      return blocked ? undefined : { x: o.x + 0.5, y: top - LAVA_ENTRY, z: o.z + 0.5 };
    }
    case "fill": {
      const top = o.y - 1;
      const fill = setType(condition.floorBlock ?? "minecraft:web");
      for (let y = top - FILL_DEPTH + 1; y <= top; y++) {
        for (let dx = -FILL_HALF_X; dx <= FILL_HALF_X; dx++) {
          for (let dz = -FILL_HALF; dz <= FILL_HALF; dz++) put(o.x + dx, y, o.z + dz, fill);
        }
      }
      return blocked ? undefined : { x: o.x + 0.5, y: top - FILL_ENTRY, z: o.z + 0.5 };
    }
  }
}

// ---- 効果と状態 ----

function setEffect(player: Player, id: string, on: boolean): void {
  try {
    if (on) player.addEffect(id, EFFECT_TICKS, { amplifier: 0, showParticles: false });
    else player.removeEffect(id);
  } catch {
    // 付けられなかった場合は、状態の判定（ok）で外れる
  }
}

function hasEffect(player: Player, id: string): boolean {
  try {
    return player.getEffect(id) !== undefined;
  } catch {
    return false;
  }
}

/** 足元か頭のブロックの typeId に text を含むか */
function touchingBlock(player: Player, text: string): boolean {
  try {
    const p = player.location;
    for (const dy of [0, 1]) {
      const typeId =
        player.dimension.getBlock({ x: Math.floor(p.x), y: Math.floor(p.y + dy), z: Math.floor(p.z) })?.typeId ?? "";
      if (typeId.includes(text)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function inLava(player: Player): boolean {
  try {
    const p = player.location;
    const typeId =
      player.dimension.getBlock({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })?.typeId ?? "";
    return typeId.includes("lava");
  } catch {
    return false;
  }
}

function isExpectedState(player: Player, condition: Condition): boolean {
  if (hasEffect(player, "slow_falling") !== condition.slowFalling) return false;
  if (hasEffect(player, "levitation") !== condition.levitation) return false;
  if (player.isInWater !== condition.inWater) return false;
  switch (condition.setup) {
    case "floor":
      return player.isOnGround;
    case "ladder":
      return player.isClimbing && !player.isOnGround;
    case "lava":
      return inLava(player) && !player.isOnGround;
    case "fill":
      return touchingBlock(player, condition.floorBlock ?? "minecraft:web") && !player.isOnGround;
    case "none":
      return !player.isOnGround && !player.isClimbing && !inLava(player);
  }
}

// ---- 1 回の流れ ----

/** 状態の効果を付けます */
function startCondition(player: Player, session: Session): void {
  const condition = currentCondition(session);
  setEffect(player, "slow_falling", condition.slowFalling);
  setEffect(player, "levitation", condition.levitation);
  setEffect(player, "water_breathing", condition.inWater);
  setEffect(player, "fire_resistance", condition.setup === "lava");
  // 粉雪の凍えのダメージを防ぐ（耐性 V）。それ以外の状態では、終わったときにだけ付ける
  try {
    if (condition.floorBlock === "minecraft:powder_snow") {
      player.addEffect("resistance", EFFECT_TICKS, { amplifier: 4, showParticles: false });
    } else {
      player.removeEffect("resistance");
    }
  } catch {}
}

/** 1 回を始めます（ブロックを置き直して TP）。ブロックを置けなければ false */
function startRun(player: Player, session: Session): boolean {
  const condition = currentCondition(session);
  session.phase = "settle";
  session.phaseTick = 0;
  session.samples = [];
  session.hoverFit = null;
  session.hoverEff = 1;
  // ブロックは毎回置き直す（はしごや溶岩の状態を前の回から持ち越さない）
  removePlaced(session);
  const destination = buildSetup(session, condition);
  if (!destination) {
    removePlaced(session);
    player.sendMessage(
      `${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${condition.label}: 空気でない所があり、ブロックを置けなかったので飛ばしました（airY を変えてください）`,
    );
    return false;
  }
  player.teleport(destination, { dimension: session.origin.dimension, keepVelocity: false });
  return true;
}

/** 次の回（または次の状態）へ進みます。全部終わったら false */
function advance(player: Player, session: Session): boolean {
  session.run++;
  if (session.run >= session.runs) {
    session.run = 0;
    session.index++;
    if (session.index >= session.conditions.length) return false;
    startCondition(player, session);
  }
  // ブロックを置けない状態は飛ばす
  while (!startRun(player, session)) {
    session.run = 0;
    session.index++;
    if (session.index >= session.conditions.length) return false;
    startCondition(player, session);
  }
  return true;
}

function readSample(
  player: Player,
  condition: Condition,
): Omit<Sample, "impulse" | "stop" | "hover" | "hoverKey"> {
  const v = player.getVelocity();
  const p = player.location;
  return {
    location: { x: p.x, y: p.y, z: p.z },
    velocity: { x: v.x, y: v.y, z: v.z },
    ok: isExpectedState(player, condition),
  };
}

/** 縦の 1 次式 v' = a·v + b の最小二乗近似 */
function fitLine(pairs: Pair[]): { a: number; b: number } | null {
  if (pairs.length < MIN_FIT_PAIRS) return null;
  const n = pairs.length;
  const mx = pairs.reduce((s, p) => s + p.before, 0) / n;
  const my = pairs.reduce((s, p) => s + p.after, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const p of pairs) {
    sxx += (p.before - mx) ** 2;
    sxy += (p.before - mx) * (p.after - my);
  }
  if (sxx < 1e-9) return { a: 0, b: my };
  const a = sxy / sxx;
  return { a, b: my - a * mx };
}

/** 使える組（前後どちらも新しい読み取りで、状態が想定どおり） */
function usablePairs(samples: Sample[]): Array<[Sample, Sample]> {
  const fresh = (k: number) => k > 0 && !sameLocation(samples[k].location, samples[k - 1].location);
  const pairs: Array<[Sample, Sample]> = [];
  for (let k = 1; k + 1 < samples.length; k++) {
    if (!fresh(k) || !fresh(k + 1) || !samples[k].ok || !samples[k + 1].ok) continue;
    pairs.push([samples[k], samples[k + 1]]);
  }
  return pairs;
}

/** この回のキックの段階の、インパルスなしの tick から縦の近似を作ります（浮かせるときに使う） */
function fitCurrentRun(session: Session): { a: number; b: number } | null {
  const pairs: Pair[] = [];
  for (const [a, b] of usablePairs(session.samples)) {
    if (a.impulse.y === 0 && !a.stop && !a.hover) {
      pairs.push({ before: a.velocity.y, after: b.velocity.y, impulse: 0 });
    }
  }
  return fitLine(pairs);
}

/**
 * この回のキックで測った縦の効き（fit で計算）。クモの巣（0.05）・粉雪（1.5）のように 1 でない状態で、
 * 浮かせるときの打ち消しをこれで割る。測れなければ 1
 */
function currentRunEff(session: Session, fit: { a: number; b: number }): number {
  const effs: number[] = [];
  for (const [a, b] of usablePairs(session.samples)) {
    if (a.impulse.y !== 0 && !a.stop && !a.hover) {
      effs.push((b.velocity.y - (fit.a * a.velocity.y + fit.b)) / a.impulse.y);
    }
  }
  const eff = median(effs);
  return eff === null || !Number.isFinite(eff) || Math.abs(eff) < 0.01 ? 1 : eff;
}

/** 1 回分の記録を、状態ごとの結果に足す */
function analyzeRun(session: Session): void {
  const conditionIndex = session.conditions[session.index];
  let result = session.results.get(conditionIndex);
  if (!result) {
    result = emptyResult();
    session.results.set(conditionIndex, result);
  }
  const s = session.samples;
  result.runs++;
  for (let k = 0; k < s.length; k++) {
    if (!s[k].ok) result.wrongTicks++;
    if (k > 0 && sameLocation(s[k].location, s[k - 1].location)) result.staleTicks++;
    if (s[k].ok) {
      result.maxAbsVx = Math.max(result.maxAbsVx, Math.abs(s[k].velocity.x));
      result.minVy = Math.min(result.minVy, s[k].velocity.y);
      result.maxVy = Math.max(result.maxVy, s[k].velocity.y);
    }
  }

  for (const [a, b] of usablePairs(s)) {
    // 位置の変化（a → b）と、b で読んだ速度の比（ふつうは 1）
    const dx = b.location.x - a.location.x;
    const dy = b.location.y - a.location.y;
    if (Math.abs(b.velocity.x) >= MIN_DR_SPEED) result.moveRatioX.push(dx / b.velocity.x);
    if (Math.abs(b.velocity.y) >= MIN_DR_SPEED) result.moveRatioY.push(dy / b.velocity.y);
    if (a.stop) continue;
    const h: Pair = { before: a.velocity.x, after: b.velocity.x, impulse: a.impulse.x, key: a.hoverKey };
    const v: Pair = { before: a.velocity.y, after: b.velocity.y, impulse: a.impulse.y, key: a.hoverKey };
    if (a.hover) {
      if (a.impulse.x !== 0) result.hoverH.push(h);
      else result.hoverRestH.push(h);
      if (a.impulse.y !== 0) result.vHover.push(v);
      else if (CONDITIONS[conditionIndex].vertical) result.vHoverRest.push(v);
      continue;
    }
    if (a.impulse.x !== 0) result.hKicks.push(h);
    else if (Math.abs(a.velocity.x) >= MIN_DRAG_SPEED) {
      result.hDrag.push(b.velocity.x / a.velocity.x);
      const sign = Math.sign(a.velocity.x);
      result.hFree.push({ before: Math.abs(a.velocity.x), after: b.velocity.x * sign, impulse: 0 });
    }
    if (a.impulse.y !== 0) result.vKicks.push(v);
    else result.vFree.push(v);
  }
}

// ---- 表示 ----

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function std(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, v) => a + v, 0) / values.length;
  return Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / (values.length - 1));
}

function stat(values: number[], assumed: number | null, digits = 4): string {
  const m = median(values);
  if (m === null) return "-";
  const assumedPart = assumed === null ? "" : `/${assumed.toFixed(digits)}`;
  return `${m.toFixed(digits)}${assumedPart} n${values.length} sd${std(values).toFixed(digits)}`;
}

/** 0.001 単位、符号付き・小数 1 桁 */
function signedMilli(n: number | null): string {
  if (n === null) return "-";
  const v = Math.round(n * 10000) / 10;
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
}

/** 0.001 単位、整数 */
function milli(n: number): string {
  return String(Math.round(n * 1000));
}

function sendResult(player: Player, conditionIndex: number, result: ConditionResult): void {
  const condition = CONDITIONS[conditionIndex];
  const medium = conditionMedium(condition);
  const onGround = condition.setup === "floor";
  // 仮の値（今のコードが使う値）：縦の効きは落下中の値で比べる
  const assumed = getPlayerStep(medium, -0.1, onGround);
  const hDrag = median(result.hDrag);
  // 水平の効きは、この状態で測った抗力で計算する（測れなければ仮の値）
  const dragForEff = hDrag ?? assumed.horizontal.drag;
  const hEff = result.hKicks.map((k) => (k.after - dragForEff * k.before) / k.impulse);
  const hoverEffOf = (k: Pair) => (k.after - dragForEff * k.before) / k.impulse;
  const hoverEff = result.hoverH.map(hoverEffOf);

  const parts = [
    `${result.runs}r`,
    `st${result.staleTicks}`,
    `ng${result.wrongTicks}`,
    `hd ${stat(result.hDrag, assumed.horizontal.drag)}`,
    `he ${stat(hEff, assumed.horizontal.efficiency)}`,
  ];

  if (condition.vertical) {
    // 今のコードの縦のモデル（見分けていない状態では空中のもの）
    const codeModel = (v: number) => {
      const step = getPlayerStep(medium, v, false).vertical;
      return step.drag * v + step.offset;
    };
    // 効きとずれの計算に使う縦のモデル：計測済みならそれ、そうでなければこの状態の 1 次式
    const shownFit = condition.knownVertical && !condition.showFit ? null : fitLine(result.vFree);
    const fit = condition.knownVertical ? null : shownFit;
    const model = (v: number) => (fit ? fit.a * v + fit.b : codeModel(v));
    const effOf = (k: Pair) => (k.after - model(k.before)) / k.impulse;
    const effDown = result.vKicks.filter((k) => k.impulse < 0).map(effOf);
    const effUp = result.vKicks.filter((k) => k.impulse > 0).map(effOf);
    // 浮かせている間のずれ：縦のモデルが分からない状態は、キックで測った効きを使う（1 でない状態があるため）
    const effAll = condition.knownVertical ? 1 : median([...effDown, ...effUp]) ?? 1;
    const vResidual = result.vFree.map((k) => k.after - codeModel(k.before));
    const hoverResidual = result.vHover.map((k) => k.after - model(k.before) - effAll * k.impulse);
    parts.push(
      `veD ${stat(effDown, assumed.vertical.efficiency)}`,
      `veU ${stat(effUp, assumed.vertical.efficiency)}`,
      `vr ${signedMilli(median(vResidual))} n${vResidual.length}`,
    );
    if (!condition.knownVertical || condition.showFit) {
      parts.push(shownFit ? `vf ${fit === null && condition.showFit ? "(" : ""}${shownFit.a.toFixed(4)}/${signedMilli(shownFit.b)}${fit === null && condition.showFit ? ")" : ""}` : "vf -");
    }
    if (condition.group !== "base" && result.vFree.length > 0) {
      // インパルスなしの tick の後の、縦の速度の最小（落下の速さの上限を見る）
      parts.push(`fall ${milli(Math.min(...result.vFree.map((k) => k.after)))}`);
    }
    parts.push(
      `hov ${signedMilli(median(hoverResidual))} n${hoverResidual.length} sd${signedMilli(std(hoverResidual)).replace("+", "")}`,
    );
    if (condition.setup === "ladder") {
      // 上限（−0.2）で切られた組を除いた近似
      const capped = fitLine(result.vFree.filter((k) => k.before > -0.19 && k.after > -0.195));
      const n = result.vFree.filter((k) => k.before > -0.19 && k.after > -0.195).length;
      parts.push(capped ? `vfc ${capped.a.toFixed(4)}/${signedMilli(capped.b)} n${n}` : `vfc - n${n}`);
    }
    if (condition.hoverSegments) {
      // 区間ごとの縦のずれ：加えた tick（x1000）/ 加えなかった tick（x1000）
      const keys = [...new Set(result.vHover.map((k) => k.key ?? ""))];
      const each = keys.map((key) => {
        const on = result.vHover.filter((k) => k.key === key).map((k) => k.after - model(k.before) - effAll * k.impulse);
        const off = result.vHoverRest.filter((k) => k.key === key).map((k) => k.after - model(k.before));
        return `${key}:${signedMilli(median(on))}/${off.length > 0 ? signedMilli(median(off)) : "-"}`;
      });
      parts.push(`hv ${each.join(" ")}`);
    }
  }
  const pushes = [...new Set(result.hoverH.map((k) => k.impulse))].sort((a, b) => a - b);
  if (condition.hoverSegments) {
    // 区間（押し/間隔）ごと：加えた tick の効き、失われた量（x1000、倍率をかける前）、加えなかった tick のずれ（x1000）
    const kickEff = median(hEff) ?? 1;
    const keys = [...new Set(result.hoverH.map((k) => k.key ?? ""))];
    const each = keys.map((key) => {
      const on = result.hoverH.filter((k) => k.key === key);
      const effs = on.map(hoverEffOf);
      const m = median(effs);
      const push = on.length > 0 ? Math.abs(on[0].impulse) : 0;
      const off = result.hoverRestH.filter((k) => k.key === key).map((k) => (k.after - dragForEff * k.before) * Math.sign(k.before || 1));
      const offPart = off.length > 0 ? ` r${signedMilli(median(off))}` : "";
      return m === null
        ? `${key}:-`
        : `${key}:${m.toFixed(3)} n${effs.length} lost${signedMilli(((kickEff - m) / kickEff) * push)}${offPart}`;
    });
    parts.push(`hc ${each.join(" ")}`);
  } else if (pushes.length > 1) {
    // 押しの大きさごと：効き、と、失われた量（x1000）。失われた量はキック 1 回の効きとの差を、
    // 倍率をかける前の量に直したもの（(he − 効き) / he · 押し。クモの巣のように he が 1 でない状態のため）
    const kickEff = median(hEff) ?? 1;
    const each = pushes.map((push) => {
      const effs = result.hoverH.filter((k) => k.impulse === push).map(hoverEffOf);
      const m = median(effs);
      return m === null
        ? `${push}:-`
        : `${push}:${m.toFixed(3)} n${effs.length} sd${std(effs).toFixed(3)} lost${signedMilli(((kickEff - m) / kickEff) * push)}`;
    });
    parts.push(`hc ${each.join(" ")}`);
  } else if (result.hoverH.length > 0) {
    parts.push(`hc ${stat(hoverEff, assumed.horizontal.efficiency)}`);
  }
  const hFit = fitLine(result.hFree);
  // クモの巣・粉雪は速度が毎 tick 0 に戻るので、減り方の近似は意味がない
  if (hFit && condition.group !== "base" && condition.setup !== "fill") {
    // 水平の減り方 |v'| = a·|v| + b（b が負なら、一定の量ずつ減っている）
    parts.push(`hf ${hFit.a.toFixed(4)}/${signedMilli(hFit.b)}`);
  }
  if (condition.group === "new" || condition.group === "effects") {
    const rx = median(result.moveRatioX);
    const ry = median(result.moveRatioY);
    parts.push(
      `dr x${rx === null ? "-" : rx.toFixed(3)} n${result.moveRatioX.length} y${ry === null ? "-" : ry.toFixed(3)} n${result.moveRatioY.length}`,
    );
  }
  if ((condition.group === "new" || condition.group === "effects") && Number.isFinite(result.minVy)) {
    parts.push(`lim x${milli(result.maxAbsVx)} y${milli(result.minVy)}/${milli(result.maxVy)}`);
  }
  player.sendMessage(`${CHAT_HEAD}[${TAG}] ${condition.label}${CHAT_BODY}, ${parts.join(", ")}`);
}

function endSession(player: Player, session: Session, aborted: boolean): void {
  sessions.delete(player.id);
  removePlaced(session);
  const { location, rotation, dimension } = session.origin;
  try {
    for (const id of ["slow_falling", "levitation", "water_breathing", "resistance"]) setEffect(player, id, false);
    player.teleport(location, { dimension, rotation, keepVelocity: false });
    player.addEffect("resistance", RESISTANCE_TICKS, { amplifier: 4, showParticles: false });
    player.addEffect("fire_resistance", RESISTANCE_TICKS, { amplifier: 0, showParticles: false });
  } catch {
    player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} 元の位置に戻せませんでした`);
  }
  player.sendMessage(
    `${CHAT_HEAD}[${TAG}]${CHAT_BODY} ${aborted ? "打ち切り" : "終了"}（測った値/仮の値、x1000 は vr・vf の b・fall・hov・lim だけ）`,
  );
  for (const conditionIndex of session.conditions) {
    const result = session.results.get(conditionIndex);
    if (result && result.runs > 0) sendResult(player, conditionIndex, result);
  }
}

function stepSession(player: Player, session: Session): void {
  if (session.phase === "settle") {
    session.phaseTick++;
    if (session.phaseTick >= SETTLE_TICKS) {
      session.phase = "measure";
      session.phaseTick = 0;
    }
    return;
  }

  const t = session.phaseTick;
  const condition = currentCondition(session);
  const sample = readSample(player, condition);
  const medium = conditionMedium(condition);
  const kickTicks = kickTicksOf(condition);
  const hasHover = (condition.hoverTicks ?? DEFAULT_HOVER_TICKS) > 0;
  const stop = hasHover && t === kickTicks;
  const hover = hasHover && t > kickTicks;
  if (stop && !condition.knownVertical) {
    session.hoverFit = fitCurrentRun(session);
    session.hoverEff = session.hoverFit ? currentRunEff(session, session.hoverFit) : 1;
  }
  // 浮かせるときの縦のモデル（何もしないときの次の速度）
  const free = (v: number) => {
    const fit = session.hoverFit;
    if (!condition.knownVertical && fit) return fit.a * v + fit.b;
    const step = getPlayerStep(medium, v, false).vertical;
    return step.drag * v + step.offset;
  };
  let impulse: Vector3;
  if (stop) {
    // 縦の速度を 0 にする（効きが 1 でない状態は、その効きで割る）
    impulse = { x: 0, y: condition.vertical ? -free(sample.velocity.y) / session.hoverEff : 0, z: 0 };
  } else if (hover) {
    // 重力の打ち消し（速度 0 のまま保つ量）と、水平の一定の押し
    // 間隔が 2 以上の区間では、加える tick に間隔の分をまとめて加える
    const seg = hoverSegmentAt(condition, t);
    impulse = seg.onTick
      ? { x: seg.push, y: condition.vertical ? (-free(0) * seg.period) / session.hoverEff : 0, z: 0 }
      : { x: 0, y: 0, z: 0 };
  } else {
    const every = condition.kickEvery ?? DEFAULT_KICK_EVERY;
    const k = Math.floor(t / every);
    const hKick = t % every === 2 % every;
    const vKick = condition.vertical && t % every === (Math.floor(every / 2) + 2) % every;
    impulse = {
      // 水平は +・−、縦は下・上の交互
      x: hKick ? (k % 2 === 0 ? H_KICK : -H_KICK) : 0,
      y: vKick ? (k % 2 === 0 ? -1 : 1) * (condition.vKick ?? V_KICK) : 0,
      z: 0,
    };
  }
  session.samples.push({ ...sample, impulse, stop, hover, hoverKey: hover ? hoverSegmentAt(condition, t).key : undefined });
  if (impulse.x !== 0 || impulse.y !== 0) {
    try {
      player.applyImpulse(impulse);
    } catch {
      // 加えられなかった tick もそのまま記録する
    }
  }

  session.phaseTick++;
  if (session.phaseTick < measureTicksOf(condition)) return;

  analyzeRun(session);
  if (!advance(player, session)) endSession(player, session, false);
}

/**
 * プレイヤーの物理を確かめる自動計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initPhysicsScanCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerEnum(GROUP_ENUM, [...GROUP_VALUES]);
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "空中・水中・低速落下・地面・氷・浮遊・はしご・溶岩・クモの巣・粉雪で、抗力とインパルスの効きを自動で計測します（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "runs", type: CustomCommandParamType.Integer },
          { name: "airY", type: CustomCommandParamType.Integer },
          { name: "waterY", type: CustomCommandParamType.Integer },
          { name: GROUP_ENUM, type: CustomCommandParamType.Enum },
        ],
      },
      (origin, runs?: number, airY?: number, waterY?: number, group?: string) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }

        system.run(() => {
          if (!player.isValid) return;

          const running = sessions.get(player.id);
          if (running) {
            endSession(player, running, true);
            return;
          }
          if (player.isFlying) {
            player.sendMessage(`${CHAT_HEAD}[${TAG}]${CHAT_BODY} 飛行を解除してから実行してください`);
            return;
          }

          const chosen: Group = (GROUP_VALUES as readonly string[]).includes(group ?? "")
            ? (group as Group)
            : "all";
          const conditions = CONDITIONS.map((c, i) => ({ c, i }))
            .filter(({ c }) => (chosen === "all" ? c.group !== "check" && c.group !== "effects" && c.group !== "verify" : c.group === chosen))
            .map(({ i }) => i);
          const session: Session = {
            origin: {
              location: { ...player.location },
              rotation: player.getRotation(),
              dimension: player.dimension,
            },
            runs: Math.min(MAX_RUNS, Math.max(1, runs ?? DEFAULT_RUNS)),
            airY: airY ?? DEFAULT_AIR_Y,
            waterY: waterY ?? DEFAULT_WATER_Y,
            conditions,
            index: 0,
            run: -1,
            phase: "settle",
            phaseTick: 0,
            samples: [],
            results: new Map(),
            placed: [],
            hoverFit: null,
            hoverEff: 1,
          };
          sessions.set(player.id, session);
          const seconds = Math.ceil(
            (session.runs *
              conditions.reduce((sum, i) => sum + SETTLE_TICKS + measureTicksOf(CONDITIONS[i]), 0)) /
              20,
          );
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}]${CHAT_BODY} 計測開始, ${chosen}, ${session.runs} runs × ${conditions.length}, ` +
              `air y${session.airY}, water y${session.waterY}, 約 ${seconds} 秒（キーに触らないでください）`,
          );
          startCondition(player, session);
          if (!advance(player, session)) endSession(player, session, false);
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
    // 退出したプレイヤーのセッションは、置いたブロックを戻して破棄
    for (const [id, session] of sessions) {
      if (!world.getEntity(id)) {
        removePlaced(session);
        sessions.delete(id);
      }
    }
  }, 1);
}
