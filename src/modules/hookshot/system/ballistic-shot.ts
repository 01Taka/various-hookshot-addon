import { Vector3Utils } from "@minecraft/math";
import {
  BlockRaycastHit,
  Dimension,
  MolangVariableMap,
  Player,
  Vector3,
} from "@minecraft/server";
import { raycastBlock } from "../../../core";
import { LineRenderer } from "../../../core/render";
import { getItemCooldownSafe, isBlockGone } from "../../../lib/addon-utils";
import {
  ballisticPositionAt,
  BallisticVertex,
  buildBallisticPolyline,
  calculateBallisticGravity,
  calculateBallisticStraightTicks,
  findPolylineSegment,
  polylineLengthBetween,
  polylinePositionAt,
} from "../math/ballistic-math";
import {
  AnchorPosition,
  BallisticLandTarget,
  BallisticShotConfig,
  BallisticTrailStyle,
  HookshotContext,
  HookshotDefinition,
  HookshotId,
  HookshotState,
} from "../types";
import { getActiveState } from "./active-state";
import {
  endAfterEffect,
  getAfterEffect,
  registerAfterEffect,
  startAfterEffect,
} from "./after-effect";
import { calculateAnchorPosition } from "./anchor";
import { hasSwitchedItem } from "./durability";
import { resolveAnchorMode } from "./hook-types";
import { shouldKeepHookOnSwitch } from "./usage-gate";

/**
 * 装置系フックの山なり発射（放物線）。
 *
 * - 発射すると、装置は straightDistance までまっすぐ飛び、その先から放物線を描いて飛ぶ。着弾した瞬間に、そのブロックへつないだのと同じ扱いにする（onBallisticLand）。
 * - 軌道は放物線に沿った折れ線（頂点は放物線の上）。辺の長さは、本来の放物線から pathTolerance より離れない範囲で
 *   傾きに応じて決める（急な所ほど長い）。当たり判定のレイキャストは辺1本につき1回で、発射時にまとめて行う。
 *   飛んでいる間は撃ち直さず、着弾する直前に、着弾するブロックが残っているかだけを確かめる（壊されていたら、その先をたどり直す）。
 * - 飛んでいる間はクールタイムで撃てない（取り消し・回収もできない）。クールタイムは発射時に予測した飛翔時間。
 * - 射程の制限は飛んでいられる時間（maxFlightTicks）だけ。建築上限より上も飛び続ける。
 *   シミュレーション距離の外でも、ブロックが読める（見えている）範囲なら着弾する（scanMissed）。
 *   本当に読み込まれていないチャンクは、何もない空間として通り抜ける。
 * - 奈落の高度（ワールドの最下層）まで落ちたら、届いたその tick に即時回収する。
 * - 軌跡は、当たり判定の折れ線ではなく本来の放物線に沿って描き、着弾点の手前だけ折れ線へ寄せる（角を見せない）。
 * - 軌道は、通過した順にパーティクルを1回ずつ出して描く。各点は同じ寿命で消えるので、手前から描かれ手前から消える。
 * - 回収（startBallisticReturn）は、装置がまっすぐ手元へ戻る見た目と、戻るまでのクールタイム。効果はその場で切れる。
 *
 * 飛んでいる装置と戻ってくる装置は、フックショットごとの余韻エフェクト（`<id>.ballisticShot` / `<id>.ballisticReturn`）。
 * 死亡・ディメンション移動で消える。
 */

type DefinitionResolver = (id: HookshotId) => HookshotDefinition | undefined;

let resolveDefinition: DefinitionResolver = () => undefined;
let hookContext: HookshotContext | null = null;
const registeredHookshots = new Set<HookshotId>();

/** HookshotSystem.init から呼ぶ。着弾時にフック定義と共通操作を使うため */
export function configureBallisticShot(
  resolver: DefinitionResolver,
  ctx: HookshotContext,
): void {
  resolveDefinition = resolver;
  hookContext = ctx;
}

const shotEffectId = (id: HookshotId) => `${id}.ballisticShot`;
const returnEffectId = (id: HookshotId) => `${id}.ballisticReturn`;

/** 軌道をたどった結果（着弾・奈落・時間切れ） */
interface PathOutcome {
  kind: "land" | "abyss" | "timeout";
  /** 起きる時刻（発射からの tick。小数） */
  t: number;
  point: Vector3;
  /** 着弾した辺の始点と向き（surface の刺す位置の計算に使う） */
  segmentStart?: Vector3;
  segmentDir?: Vector3;
  hit?: { block: Vector3; point: Vector3; raw: BlockRaycastHit };
}

/** 本来の放物線（軌跡の見た目に使う） */
interface BallisticFlight {
  origin: Vector3;
  velocity: Vector3;
  gravity: number;
  straightTicks: number;
}

interface BallisticShotData {
  hookshotId: HookshotId;
  slotIndex: number;
  flight: BallisticFlight;
  vertices: BallisticVertex[];
  outcome: PathOutcome;
  /** 描き終えた時刻（tick） */
  drawnT: number;
  /** 発射時に予測した飛翔時間 (ticks)。クールタイムはこれで始める */
  plannedTicks: number;
}

interface BallisticReturnData {
  hookshotId: HookshotId;
  from: Vector3;
  last: Vector3;
  totalTicks: number;
}

/** そのフックショットの装置が飛んでいる最中か */
export function isBallisticInFlight(
  player: Player,
  hookshotId: HookshotId,
): boolean {
  return getAfterEffect(player, shotEffectId(hookshotId)) !== null;
}

/**
 * 飛んでいる装置を取り消します（何も起きずに消える。外れの音・見た目もない）。飛翔中のクールタイムも終える。
 * 飛んでいなければ何もしない。
 */
export function cancelBallisticShot(player: Player, hookshotId: HookshotId): void {
  if (!isBallisticInFlight(player, hookshotId)) return;
  endAfterEffect(player, shotEffectId(hookshotId));
  hookContext?.startCooldown(player, hookshotId, 0);
}

/** 発射時の予測 */
export interface BallisticPrediction {
  /** 着弾できるブロックに届くか（validateTarget を含む） */
  willLand: boolean;
  /** 着弾まで（届かなければ奈落・飛んでいられる最大時間まで）の tick 数 */
  flightTicks: number;
  /** 当たり判定に使ったレイキャストの本数（確認用） */
  raycasts: number;
  /** 発射に使う軌道（同じ tick の launchBallisticShot で使い回す） */
  flight: BallisticFlight;
  vertices: BallisticVertex[];
  outcome: PathOutcome;
}

// ---------------------------------------------------------------------------
// 軌道の当たり判定
// ---------------------------------------------------------------------------

/**
 * シミュレーション距離の外では、getBlockFromRay が（getBlock では読める）ブロックを取りこぼす（note/docs/system/bug.md §4）。
 * プレイヤーから水平にこれより遠い辺だけ、取りこぼしたときに 0.5m 刻みで調べ直す（scanMissed）。
 * 近くでは取りこぼさないので調べない（ブロックの探索を減らす）。bug.md の実測で取りこぼしが始まったのは約 54m から
 */
const SCAN_MISSED_MIN_HORIZONTAL_DISTANCE = 40;

function horizontalDistance(a: Vector3, b: Vector3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/**
 * 折れ線の軌道を、時刻 fromT からたどって、最初に起きること（着弾・奈落・時間切れ）を求めます。
 * レイキャストは辺1本につき1回。
 */
function tracePath(
  dimension: Dimension,
  observer: Vector3,
  vertices: BallisticVertex[],
  fromT: number,
): { outcome: PathOutcome; raycasts: number } {
  let raycasts = 0;
  const lastT = vertices[vertices.length - 1].t;
  for (
    let i = findPolylineSegment(vertices, fromT);
    i < vertices.length - 1;
    i++
  ) {
    const startT = Math.max(fromT, vertices[i].t);
    const endT = vertices[i + 1].t;
    if (endT <= startT) continue;
    const start = polylinePositionAt(vertices, startT);
    const end = vertices[i + 1].pos;
    const diff = Vector3Utils.subtract(end, start);
    const length = Vector3Utils.magnitude(diff);
    if (length <= 1e-6) continue;
    const dir = Vector3Utils.scale(diff, 1 / length);

    const far =
      Math.max(horizontalDistance(observer, start), horizontalDistance(observer, end)) >
      SCAN_MISSED_MIN_HORIZONTAL_DISTANCE;
    // 途中から（壊されたブロックの表面から）たどり直すときは、少し下がって撃つ（bug.md §2 の密着すり抜け）
    const result = raycastBlock(dimension, start, dir, {
      maxDistance: length,
      scanMissed: far,
      backOffset: startT > vertices[i].t ? 0.05 : 0,
    });
    raycasts++;
    if (result) {
      const t = startT + (endT - startT) * Math.min(1, result.distance / length);
      return {
        raycasts,
        outcome: {
          kind: "land",
          t,
          point: result.point,
          segmentStart: start,
          segmentDir: dir,
          hit: {
            block: {
              x: Math.floor(result.hit.block.x),
              y: Math.floor(result.hit.block.y),
              z: Math.floor(result.hit.block.z),
            },
            point: result.point,
            raw: result.hit,
          },
        },
      };
    }

    const abyssRatio = findAbyssRatio(dimension, start, end);
    if (abyssRatio !== undefined) {
      const t = startT + (endT - startT) * abyssRatio;
      return {
        raycasts,
        outcome: { kind: "abyss", t, point: polylinePositionAt(vertices, t) },
      };
    }
  }
  return {
    raycasts,
    outcome: {
      kind: "timeout",
      t: lastT,
      point: vertices[vertices.length - 1].pos,
    },
  };
}

/**
 * 区間が奈落の高度（dimension.heightRange.min）を下へ越えたら、越えた位置の割合を返します。
 * 射程の制限は飛翔時間だけなので、読み込まれていないチャンクや建築上限より上は、何もない空間として飛び続ける。
 */
function findAbyssRatio(
  dimension: Dimension,
  start: Vector3,
  end: Vector3,
): number | undefined {
  let minY: number;
  try {
    minY = dimension.heightRange.min;
  } catch {
    return undefined;
  }
  if (end.y >= minY) return undefined;
  if (start.y <= minY) return 0;
  return (start.y - minY) / (start.y - end.y);
}

function resolveLandTarget(
  player: Player,
  def: HookshotDefinition,
  outcome: PathOutcome,
): Omit<BallisticLandTarget, "slotIndex"> | null {
  const hit = outcome.hit;
  if (outcome.kind !== "land" || !hit) return null;
  const anchor: AnchorPosition =
    resolveAnchorMode(def) === "blockCenter" || !outcome.segmentStart || !outcome.segmentDir
      ? {
          dimensionId: player.dimension.id,
          x: hit.block.x + 0.5,
          y: hit.block.y + 0.5,
          z: hit.block.z + 0.5,
        }
      : calculateAnchorPosition(
          player.dimension.id,
          outcome.segmentStart,
          outcome.segmentDir,
          hit.raw,
        );
  const valid = def.validateTarget?.(player, hit.raw, anchor) ?? true;
  if (!valid) return null;
  return { hit: hit.raw, anchor, blockPos: hit.block, point: hit.point };
}

// ---------------------------------------------------------------------------
// 描画
// ---------------------------------------------------------------------------

function createTrailVars(
  style: BallisticTrailStyle,
  size: number,
  lifetimeSeconds: number,
): MolangVariableMap {
  const vars = new MolangVariableMap();
  vars.setFloat("variable.trail_size", size);
  vars.setFloat("variable.trail_life", lifetimeSeconds);
  vars.setFloat("variable.color_r", style.color.r);
  vars.setFloat("variable.color_g", style.color.g);
  vars.setFloat("variable.color_b", style.color.b);
  vars.setFloat("variable.color_a", style.color.a);
  return vars;
}

function spawn(
  dimension: Dimension,
  particleId: string,
  location: Vector3,
  vars: MolangVariableMap,
): void {
  try {
    dimension.spawnParticle(particleId, location, vars);
  } catch {}
}

/**
 * プレイヤーの目からの距離に応じた大きさの倍率。
 * 近く（nearDistance 以内）は nearScale、fullSizeDistance から先は 1 で、その間はなめらかにつなぐ。
 * 発射直後の点が視界をふさがないように近くだけ小さくし、遠くの点は見やすい大きさのままにする。
 */
function sizeScaleAt(
  style: BallisticTrailStyle,
  eye: Vector3,
  location: Vector3,
): number {
  const near = style.nearSize;
  if (!near) return 1;
  const span = near.fullSizeDistance - near.nearDistance;
  const distance = Vector3Utils.distance(eye, location);
  const ratio =
    span > 1e-6
      ? Math.min(1, Math.max(0, (distance - near.nearDistance) / span))
      : distance >= near.fullSizeDistance
        ? 1
        : 0;
  const eased = ratio * ratio * (3 - 2 * ratio);
  return near.nearScale + (1 - near.nearScale) * eased;
}

/**
 * 曲線 pointAt(s)（s は 0 → 1）を、length に応じた間隔で区切って軌跡の点を出し、終点に先頭の点を出します。
 * 始点の点は前の区間で出しているので出さない。点の大きさは撃ったプレイヤーの目からの距離で変える。
 */
function drawTrail(
  player: Player,
  style: BallisticTrailStyle,
  length: number,
  pointAt: (s: number) => Vector3,
): void {
  const dimension = player.dimension;
  const eye = player.getHeadLocation();
  const count = Math.max(1, Math.ceil(length / style.pointSpacing));
  for (let i = 1; i <= count; i++) {
    const location = pointAt(i / count);
    spawn(
      dimension,
      style.particleId,
      location,
      createTrailVars(
        style,
        style.trailSize * sizeScaleAt(style, eye, location),
        style.trailLifetimeSeconds,
      ),
    );
  }
  const head = pointAt(1);
  spawn(
    dimension,
    style.particleId,
    head,
    createTrailVars(
      style,
      style.headSize * sizeScaleAt(style, eye, head),
      style.headLifetimeSeconds,
    ),
  );
}

/** 消えた位置（外れ）に、少し大きめの点を残す */
function drawFizzle(
  player: Player,
  style: BallisticTrailStyle,
  location: Vector3,
): void {
  spawn(
    player.dimension,
    style.particleId,
    location,
    createTrailVars(
      style,
      style.headSize * 1.5 * sizeScaleAt(style, player.getHeadLocation(), location),
      style.trailLifetimeSeconds,
    ),
  );
}

// ---------------------------------------------------------------------------
// 発射
// ---------------------------------------------------------------------------

function buildFlight(
  player: Player,
  config: BallisticShotConfig,
): { flight: BallisticFlight; vertices: BallisticVertex[] } {
  const flight: BallisticFlight = {
    origin: player.getHeadLocation(),
    velocity: Vector3Utils.scale(player.getViewDirection(), config.speed),
    gravity: calculateBallisticGravity(config),
    straightTicks: calculateBallisticStraightTicks(config),
  };
  const vertices = buildBallisticPolyline(
    flight.origin,
    flight.velocity,
    flight.gravity,
    flight.straightTicks,
    config.maxFlightTicks,
    {
      tolerance: config.pathTolerance,
      maxSegmentLength: config.maxSegmentLength,
    },
  );
  return { flight, vertices };
}

/** 起きる時刻を、クールタイム・着弾の tick 数にする（その tick の更新で起きる） */
function toFlightTicks(t: number): number {
  return Math.max(1, Math.ceil(t - 1e-6));
}

/**
 * 今の視線で撃ったときに、どこまで飛んで着弾できるかを予測します。
 * 発射時の当たり判定そのもの（launchBallisticShot に渡すと、同じ軌道と結果で飛ぶ）。
 */
export function predictBallisticShot(
  player: Player,
  def: HookshotDefinition,
): BallisticPrediction | null {
  const config = def.ballistic;
  if (!config) return null;
  const { flight, vertices } = buildFlight(player, config);
  const { outcome, raycasts } = tracePath(
    player.dimension,
    player.location,
    vertices,
    0,
  );
  return {
    willLand: resolveLandTarget(player, def, outcome) !== null,
    flightTicks: toFlightTicks(outcome.t),
    raycasts,
    flight,
    vertices,
    outcome,
  };
}

/**
 * 装置を山なりに発射します。飛翔時間ぶんのクールタイムを始め、発射音を鳴らします。
 * 耐久値はここでは消費しない（いつ消費するかはフック側が決める。magnet は解除時）。
 * prediction は同じ tick に predictBallisticShot で求めたもの（視線が同じなので使い回せる）。
 * 返り値は飛翔時間 (ticks)。ballistic の設定がなければ null。
 */
export function launchBallisticShot(
  player: Player,
  def: HookshotDefinition,
  prediction: BallisticPrediction | null = predictBallisticShot(player, def),
): number | null {
  const config = def.ballistic;
  if (!config || !prediction) return null;
  ensureRegistered(def.id);

  startAfterEffect<BallisticShotData>(player, shotEffectId(def.id), {
    hookshotId: def.id,
    slotIndex: player.selectedSlotIndex,
    flight: prediction.flight,
    vertices: prediction.vertices,
    outcome: prediction.outcome,
    drawnT: 0,
    plannedTicks: prediction.flightTicks,
  });
  extendCooldown(player, def, prediction.flightTicks);
  hookContext?.playSound(player, def.shotSoundId);
  return prediction.flightTicks;
}

/**
 * 回収: 装置が from からまっすぐ手元へ戻る見た目と、戻るまでのクールタイムを始めます。
 * 効果（つながり）はその場で切る前提で、ここでは見た目とクールタイムだけを扱う。
 * 発射と同時に回収するフック（magnet・anti-gravity）は launchBallisticShot と一緒に、
 * 設置と回収が分かれているフック（cyclone）は回収の操作のときだけ呼ぶ。
 * 返り値は戻るまでの tick 数（0 なら即時回収で、何もしない）。
 */
export function startBallisticReturn(
  player: Player,
  def: HookshotDefinition,
  from: Vector3,
): number {
  const config = def.ballistic;
  if (!config || config.maxReturnTicks <= 0 || config.returnSpeed <= 0) return 0;
  ensureRegistered(def.id);

  const hand = LineRenderer.getHandPosition(player);
  const distance = Vector3Utils.distance(from, hand);
  const ticks = Math.min(
    config.maxReturnTicks,
    Math.max(1, Math.ceil(distance / config.returnSpeed)),
  );
  startAfterEffect<BallisticReturnData>(player, returnEffectId(def.id), {
    hookshotId: def.id,
    from: { x: from.x, y: from.y, z: from.z },
    last: { x: from.x, y: from.y, z: from.z },
    totalTicks: ticks,
  });
  extendCooldown(player, def, ticks);
  return ticks;
}

/** クールタイムを、今の残りより長いときだけ ticks に延ばす（発射と回収が重なっても長い方になる） */
function extendCooldown(
  player: Player,
  def: HookshotDefinition,
  ticks: number,
): void {
  if (getItemCooldownSafe(player, def.cooldownCategory) >= ticks) return;
  hookContext?.startCooldown(player, def.id, ticks);
}

// ---------------------------------------------------------------------------
// 毎 tick の更新
// ---------------------------------------------------------------------------

function ensureRegistered(hookshotId: HookshotId): void {
  if (registeredHookshots.has(hookshotId)) return;
  registeredHookshots.add(hookshotId);

  registerAfterEffect<BallisticShotData>({
    id: shotEffectId(hookshotId),
    hookshotId,
    endOn: { dimension: true },
    onTick: (player, data) => tickShot(player, data),
  });

  registerAfterEffect<BallisticReturnData>({
    id: returnEffectId(hookshotId),
    hookshotId,
    endOn: { dimension: true },
    onTick: (player, data, info) => tickReturn(player, data, info.elapsedTicks),
  });
}

/**
 * 軌跡の見た目は、折れ線ではなく本来の放物線に沿って描く（角が見えないように）。
 * 当たり判定は折れ線なので、着弾・消える位置（折れ線の上）の手前 TRAIL_BLEND_TICKS だけ、
 * 放物線から折れ線へなめらかに寄せて、軌跡の終わりを着弾点にぴったり合わせる（ずれは pathTolerance 以内）。
 */
const TRAIL_BLEND_TICKS = 1;

function trailPositionAt(data: BallisticShotData, t: number): Vector3 {
  const { origin, velocity, gravity, straightTicks } = data.flight;
  const curve = ballisticPositionAt(origin, velocity, gravity, t, straightTicks);
  const endT = data.outcome.t;
  const r = Math.min(1, Math.max(0, (t - (endT - TRAIL_BLEND_TICKS)) / TRAIL_BLEND_TICKS));
  if (r <= 0) return curve;
  const blend = r * r * (3 - 2 * r);
  const poly = polylinePositionAt(data.vertices, t);
  return {
    x: curve.x + (poly.x - curve.x) * blend,
    y: curve.y + (poly.y - curve.y) * blend,
    z: curve.z + (poly.z - curve.z) * blend,
  };
}

/** 軌跡を、時刻 from → to の間だけ描く */
function drawPath(
  player: Player,
  style: BallisticTrailStyle,
  data: BallisticShotData,
  from: number,
  to: number,
): void {
  if (to <= from) return;
  drawTrail(
    player,
    style,
    polylineLengthBetween(data.vertices, from, to),
    (s) => trailPositionAt(data, from + (to - from) * s),
  );
}

function tickShot(player: Player, data: BallisticShotData): boolean {
  const def = resolveDefinition(data.hookshotId);
  const config = def?.ballistic;
  if (!def || !config || !hookContext) return false;
  try {
    def.onBallisticFlightTick?.(player);
  } catch {}
  const tickEnd = data.drawnT === 0 ? 1 : Math.floor(data.drawnT + 1e-6) + 1;

  // この tick の間に起きることを処理する。着弾するブロックが壊されていたら、その先をたどり直す
  for (let guard = 0; guard < 8; guard++) {
    const outcome = data.outcome;
    if (outcome.t > tickEnd) break;
    drawPath(player, config.trail, data, data.drawnT, outcome.t);
    data.drawnT = outcome.t;

    if (outcome.kind === "land") {
      if (outcome.hit && isBlockGone(player.dimension, outcome.hit.block)) {
        data.outcome = tracePath(
          player.dimension,
          player.location,
          data.vertices,
          outcome.t,
        ).outcome;
        continue;
      }
      land(player, def, data, outcome);
    } else if (outcome.kind === "abyss") {
      retrieveAtAbyss(player, def, outcome.point);
    } else {
      miss(player, def, outcome.point);
    }
    return false;
  }

  drawPath(player, config.trail, data, data.drawnT, tickEnd);
  data.drawnT = tickEnd;
  if (data.drawnT >= data.plannedTicks) keepCooldownWhileFlying(player, def);
  return true;
}

/** 予測より長く飛んだとき（着弾するはずのブロックが壊されたなど）も、飛んでいる間はクールタイムを切らさない */
function keepCooldownWhileFlying(player: Player, def: HookshotDefinition): void {
  if (getItemCooldownSafe(player, def.cooldownCategory) <= 1) {
    hookContext?.startCooldown(player, def.id, 2);
  }
}

function land(
  player: Player,
  def: HookshotDefinition,
  data: BallisticShotData,
  outcome: PathOutcome,
): void {
  const target = resolveLandTarget(player, def, outcome);
  if (!target || !hookContext) {
    miss(player, def, outcome.point);
    return;
  }

  const checkHookState = !def.ballistic?.landRegardlessOfHookState;
  // 持ち替えていたら、フックブレースで維持できるときだけつなぐ
  if (
    checkHookState &&
    hasSwitchedItem(player, def.itemTypeId, data.slotIndex) &&
    !shouldKeepHookOnSwitch(
      player,
      { slotIndex: data.slotIndex } as HookshotState,
      def,
    )
  ) {
    miss(player, def, target.point);
    return;
  }

  // 飛んでいる間に別のフックショットを使っていたら、そちらを優先する
  const active = checkHookState ? getActiveState(player) : null;
  if (active && active.hookshotId !== def.id) {
    miss(player, def, target.point);
    return;
  }

  const attached =
    def.onBallisticLand?.(player, { ...target, slotIndex: data.slotIndex }, hookContext) ??
    false;
  if (!attached) miss(player, def, target.point);
}

/**
 * 奈落の高度まで落ちた装置は、届いたその tick に即時回収する（戻る見た目はなく、クールタイムもその場で終える）。
 */
function retrieveAtAbyss(
  player: Player,
  def: HookshotDefinition,
  location: Vector3,
): void {
  miss(player, def, location);
  hookContext?.startCooldown(player, def.id, 0);
}

function miss(player: Player, def: HookshotDefinition, location: Vector3): void {
  const config = def.ballistic;
  if (!config) return;
  drawFizzle(player, config.trail, location);
  hookContext?.playSound(player, config.missSoundId);
}

function tickReturn(
  player: Player,
  data: BallisticReturnData,
  elapsedTicks: number,
): boolean {
  const def = resolveDefinition(data.hookshotId);
  const config = def?.ballistic;
  if (!config) return false;

  const hand = LineRenderer.getHandPosition(player);
  const progress = Math.min(1, (elapsedTicks + 1) / data.totalTicks);
  const next: Vector3 = {
    x: data.from.x + (hand.x - data.from.x) * progress,
    y: data.from.y + (hand.y - data.from.y) * progress,
    z: data.from.z + (hand.z - data.from.z) * progress,
  };
  const start = data.last;
  drawTrail(
    player,
    config.trail,
    Vector3Utils.distance(start, next),
    (s) => ({
      x: start.x + (next.x - start.x) * s,
      y: start.y + (next.y - start.y) * s,
      z: start.z + (next.z - start.z) * s,
    }),
  );
  data.last = next;
  return progress < 1;
}
