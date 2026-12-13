import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { MEASURED_PLAYER_VERTICAL, type PlayerMedium } from "../../../../core/physics/player-physics";
import { relativeDragFromAir, relativeGravityFromAir, stuckForceScale } from "../../../../core/physics/motion/resolve";
import type { MotionSituation } from "../../../../core/physics/motion/types";
import { EPSILON } from "../../constants";
import {
  AntiGravityBodyConfig,
  AntiGravityBrakeConfig,
  AntiGravityFieldConfig,
  AntiGravityHoverConfig,
} from "./type";

/** バニラ重力の向き */
export const VANILLA_GRAVITY_DIR: Vector3 = { x: 0, y: -1, z: 0 };

/** バニラの空中の空気抵抗（各軸） */
export const VANILLA_AIR_DRAG: Vector3 = {
  x: 0.91,
  y: MEASURED_PLAYER_VERTICAL.air.drag,
  z: 0.91,
};

/** プレイヤーの当たり判定（幅の半分・高さ） */
export const PLAYER_HALF_WIDTH = 0.3;
export const PLAYER_HEIGHT = 1.8;

/**
 * ベクトルの成分が最も大きい軸の向き（東西南北上下の6方向の単位ベクトル）を返します。
 * 同じ大きさなら縦（y）を優先します。ゼロベクトルなら真下を返します。
 */
export function toDominantAxis(v: Vector3): Vector3 {
  const ax = Math.abs(v.x);
  const ay = Math.abs(v.y);
  const az = Math.abs(v.z);
  if (Math.max(ax, ay, az) < EPSILON) return VANILLA_GRAVITY_DIR;
  if (ay >= ax && ay >= az) return { x: 0, y: Math.sign(v.y), z: 0 };
  if (ax >= az) return { x: Math.sign(v.x), y: 0, z: 0 };
  return { x: 0, y: 0, z: Math.sign(v.z) };
}

/** 6方向（同じ内積なら縦を優先するため、縦を先に並べる） */
const AXIS_DIRECTIONS: Vector3[] = [
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
];

function isSameAxis(a: Vector3, b: Vector3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

/**
 * 6方向のうち、v との内積が最も大きい向きを返します（成分が最も大きい軸の向き）。
 * excluded があれば、その向きを候補から除く（今受けている体の重力と同じ向きにしない）。
 */
export function toDominantAxisExcluding(
  v: Vector3,
  excluded: Vector3 | null,
): Vector3 {
  if (!excluded) return toDominantAxis(v);
  let best: Vector3 | null = null;
  let bestDot = -Infinity;
  for (const axis of AXIS_DIRECTIONS) {
    if (isSameAxis(axis, excluded)) continue;
    const d = Vector3Utils.dot(v, axis);
    if (d > bestDot + EPSILON) {
      best = axis;
      bestDot = d;
    }
  }
  return best ?? toDominantAxis(v);
}

/** 向き v が、単位ベクトル dir から angleDeg 以内か */
export function isWithinAngle(
  v: Vector3,
  dir: Vector3,
  angleDeg: number,
): boolean {
  const length = Vector3Utils.magnitude(v);
  if (length < EPSILON) return false;
  return (
    Vector3Utils.dot(v, dir) / length >= Math.cos((angleDeg * Math.PI) / 180)
  );
}

/**
 * 重力場が加速させる、重力の向きの速さの上限を当てはめます。predicted（このまま進んだときの次の tick の速さ）が
 * cap を超えるなら cap に抑える。ただし今すでに cap を超えている分は減速させず、空気抵抗（dragN）で減るだけにする。
 */
export function capFieldNormalSpeed(
  predicted: number,
  normalSpeed: number,
  dragN: number,
  cap: number,
): number {
  if (predicted <= cap) return predicted;
  return Math.min(predicted, Math.max(cap, normalSpeed * dragN));
}

/**
 * ワープのタイマーを 1 tick 進めます: 速さの割合 ratio（v_N / しきい値）が 1 以上なら 1 増やし、下回れば 0 に戻す。
 */
export function stepWarpTimer(timer: number, ratio: number): number {
  return ratio >= 1 ? timer + 1 : 0;
}

/**
 * この tick にワープの予告の音を鳴らすか: しきい値を超えてからの時間（タイマー）が、holdTicks を (beats + 1) 等分した
 * k 番目のタイミング（k = 1〜beats）にちょうどなったら k、それ以外は null。
 * 等間隔に beats 回鳴り、その次の拍（holdTicks）でワープする（2026-12-13 に人が決めた）。
 */
export function getWarpWarnBeat(
  timer: number,
  holdTicks: number,
  beats: number,
): number | null {
  if (timer <= 0 || beats <= 0) return null;
  for (let k = 1; k <= beats; k++) {
    if (timer === Math.round((holdTicks * k) / (beats + 1))) return k;
  }
  return null;
}

/**
 * 軸の直線・流れる円を描く範囲の中心（軸の上の位置）。プレイヤーの位置 playerAlong から、軸に沿った速さ axisSpeed
 * （軸の上の位置が増える向きが正）で lookaheadTicks tick 進む分だけ、進む向きへずらす（進む先を早く見られるように）。
 * ずらす量は範囲の半分 half の maxShiftRatio 倍まで（プレイヤーが範囲の中に残るように。1 未満にする）。
 */
export function getLookaheadAlong(
  playerAlong: number,
  axisSpeed: number,
  lookaheadTicks: number,
  half: number,
  maxShiftRatio: number,
): number {
  const max = Math.max(0, half * Math.min(1, maxShiftRatio));
  const shift = Math.min(max, Math.max(-max, axisSpeed * Math.max(0, lookaheadTicks)));
  return playerAlong + shift;
}

/**
 * アンカーの面（TP の面）に描く、交差した 2 本の棒の点（面の上の 2 次元の座標。アンカーの中心が原点）。
 * 棒は角度 angle（ラジアン）と angle + 90° の向きに、中心を通って半径 radius の両端まで伸びる。
 * 1 本の棒の片側に pointsPerHalf 点を等間隔に置き（端を含む）、中心の点は 1 つだけ置く
 */
export function getRotatingCrossOffsets(
  angle: number,
  radius: number,
  pointsPerHalf: number,
): [number, number][] {
  const out: [number, number][] = [[0, 0]];
  const n = Math.max(0, Math.floor(pointsPerHalf));
  for (let bar = 0; bar < 2; bar++) {
    const a = angle + (bar * Math.PI) / 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    for (let k = 1; k <= n; k++) {
      const d = (radius * k) / n;
      out.push([c * d, s * d], [-c * d, -s * d]);
    }
  }
  return out;
}

/** 展開してからの経過 tick t での円柱の半径 R(t) */
export function getCylinderRadius(
  elapsedTicks: number,
  config: AntiGravityFieldConfig,
): number {
  const progress = Math.min(
    1,
    Math.max(0, elapsedTicks / Math.max(config.radiusGrowTicks, 1)),
  );
  // EaseOut: 展開してすぐ速く広がり、終わりに向けて遅くなる（1 − (1 − u)^p）
  const eased = 1 - Math.pow(1 - progress, config.cylinderRadiusEasePower);
  return (
    config.cylinderRadiusMin +
    (config.cylinderRadiusMax - config.cylinderRadiusMin) * eased
  );
}

/**
 * 点が円柱の中にあるかを返します。
 * 円柱の軸は center を通り axisDir の向き、半径 radius。軸の向きには無限に続く（アンカーの裏も中）。
 */
export function isInsideCylinder(
  point: Vector3,
  center: Vector3,
  axisDir: Vector3,
  radius: number,
): boolean {
  const rel = Vector3Utils.subtract(point, center);
  const along = Vector3Utils.dot(rel, axisDir);
  const radial = Vector3Utils.magnitude(
    Vector3Utils.subtract(rel, Vector3Utils.scale(axisDir, along)),
  );
  return radial <= radius;
}

/**
 * 体の重力の強さ s(t)。保持時間は 1、その後の減衰時間で 0 まで線形に下がります。
 */
export function getBodyStrength(
  elapsedTicks: number,
  config: AntiGravityBodyConfig,
): number {
  if (elapsedTicks <= config.holdTicks) return 1;
  if (config.fadeTicks <= 0) return 0;
  return Math.max(0, 1 - (elapsedTicks - config.holdTicks) / config.fadeTicks);
}

/** 2つのベクトルを線形補間します */
export function lerpVector(a: Vector3, b: Vector3, t: number): Vector3 {
  return Vector3Utils.add(a, Vector3Utils.scale(Vector3Utils.subtract(b, a), t));
}

/**
 * 重力の軸を along、それ以外の2軸を across とした、各軸の空気抵抗を返します。
 */
export function getAxisDrag(
  gravityDir: Vector3,
  along: number,
  across: number,
): Vector3 {
  return {
    x: Math.abs(gravityDir.x) > 0.5 ? along : across,
    y: Math.abs(gravityDir.y) > 0.5 ? along : across,
    z: Math.abs(gravityDir.z) > 0.5 ? along : across,
  };
}

/**
 * 体の重力の、今の重力と空気抵抗を返します（強さ s でバニラと補間）。
 *   g_body = (1 - s)·g·(0, -1, 0) + s·g·N
 */
export function getBodyPhysics(
  gravityDir: Vector3,
  strength: number,
  config: AntiGravityBodyConfig,
): { gravity: Vector3; drag: Vector3 } {
  const g = config.gravityMagnitude;
  return {
    gravity: lerpVector(
      Vector3Utils.scale(VANILLA_GRAVITY_DIR, g),
      Vector3Utils.scale(gravityDir, g),
      strength,
    ),
    drag: lerpVector(
      VANILLA_AIR_DRAG,
      getAxisDrag(gravityDir, config.dragAlongGravity, config.dragAcrossGravity),
      strength,
    ),
  };
}

/** fallSpeedScale の値（有限で 0 以上の数だけ使う。それ以外は媒質に合わせる） */
export function bodyFallSpeedScale(
  config: Pick<AntiGravityBodyConfig, "fallSpeedScale">,
  situation: MotionSituation,
): number | undefined {
  const k = config.fallSpeedScale(situation);
  return typeof k === "number" && Number.isFinite(k) && k >= 0 ? k : undefined;
}

/**
 * 空気中での重力の大きさを、今の状況での大きさにします。
 * fallSpeedScale があればその倍率、なければ媒質に合わせて換算する（MotionSystem の method "relative" と同じ）。
 */
export function bodyGravityInMedium(
  airGravity: number,
  medium: PlayerMedium,
  situation: MotionSituation,
  config: Pick<AntiGravityBodyConfig, "fallSpeedScale">,
): number {
  const k = bodyFallSpeedScale(config, situation);
  return k === undefined ? relativeGravityFromAir(airGravity, medium) : airGravity * k;
}

/**
 * 体の重力と空気抵抗（空気中での値、getBodyPhysics）を、今の状況での値にします。
 * - fallSpeedScale があれば：重力は空中の倍率倍、重力の軸の抵抗は空中のまま、それ以外の軸は媒質に合わせる。
 *   MotionSystem には method "override" で渡す（fixed: true）
 * - なければ：MotionSystem の method "relative" と同じ換算（fixed: false。空中の値を "relative" で渡す）
 * 自分で先を読む計算（ホバー・ブレーキ・速さの上限）と MotionSystem に渡す値は、どちらもここから取る。
 */
export function bodyPhysicsInMedium(
  physics: { gravity: Vector3; drag: Vector3 },
  medium: PlayerMedium,
  situation: MotionSituation,
  config: Pick<AntiGravityBodyConfig, "fallSpeedScale">,
): { gravity: Vector3; drag: Vector3; fixed: boolean } {
  const magnitude = Vector3Utils.magnitude(physics.gravity);
  const dir = magnitude > EPSILON ? Vector3Utils.scale(physics.gravity, 1 / magnitude) : VANILLA_GRAVITY_DIR;
  const relDrag = relativeDragFromAir(physics.drag, medium, dir);
  const k = bodyFallSpeedScale(config, situation);
  if (k === undefined) {
    return { gravity: Vector3Utils.scale(dir, relativeGravityFromAir(magnitude, medium)), drag: relDrag, fixed: false };
  }
  // 重力の軸の成分（dir の 2 乗）だけ空中の抵抗、残りは媒質の抵抗
  const mix = (air: number, rel: number, d: number) => d * d * air + (1 - d * d) * rel;
  return {
    gravity: Vector3Utils.scale(dir, magnitude * k),
    drag: {
      x: mix(physics.drag.x, relDrag.x, dir.x),
      y: mix(physics.drag.y, relDrag.y, dir.y),
      z: mix(physics.drag.z, relDrag.z, dir.z),
    },
    fixed: true,
  };
}

/**
 * 浮く力の大きさ f（-N の向き）を返します。
 *   f = s·clamp(g + k·(h - d) + c·v_N, 0, f_max)
 * - distance: 床の面までの距離 d（面が見つからなければ Infinity）
 * - normalSpeed: 床の面へ向かう速度 v_N（正で近づいている）
 * 面が h + probeExtra より遠い、または浮く高さが 0 以下なら 0 を返します。
 */
/** 各軸の値 v の、ワールド座標軸に沿った向き axis での値 */
function alongAxis(v: Vector3, axis: Vector3): number {
  return Math.abs(axis.x) * v.x + Math.abs(axis.y) * v.y + Math.abs(axis.z) * v.z;
}

/**
 * 体の重力と自前の移動だけで（ホバー・ブレーキ・上限なし）、次の tick の重力の向き n の速度を先読みします。
 * MotionSystem の solver と同じ式（v' = d·v + 重力の 1 tick の変化 + 力の効き·移動の加速度）。
 * - ふつうは (v + g + a)·d
 * - クモの巣・粉雪（速度が毎 tick 0 に戻る）では、d = 0 でも重力と移動がバニラの倍率で効く。
 *   relative の重力は倍率を掛けた後の 1 tick の変化なのでそのまま。移動の加速度は、d が 0 の軸だけバニラの倍率を掛ける
 *   （solver の ResolvedDrag.forceScale と同じ）
 */
export function predictBodyNormalSpeed(
  normalSpeed: number,
  moveAccel: Vector3,
  n: Vector3,
  inMedium: { gravity: Vector3; drag: Vector3; fixed: boolean },
  medium: PlayerMedium,
): number {
  const dragN = alongAxis(inMedium.drag, n);
  const gravityN = Vector3Utils.dot(inMedium.gravity, n);
  const moveN = Vector3Utils.dot(moveAccel, n);
  const stuck = stuckForceScale(medium);
  if (!stuck) return (normalSpeed + gravityN + moveN) * dragN;
  const gravityStepN = inMedium.fixed ? gravityN * dragN : gravityN;
  const force = {
    x: inMedium.drag.x || stuck.x,
    y: inMedium.drag.y || stuck.y,
    z: inMedium.drag.z || stuck.z,
  };
  return normalSpeed * dragN + gravityStepN + moveN * alongAxis(force, n);
}

export function calculateHoverAccel(
  distance: number,
  hoverHeight: number,
  normalSpeed: number,
  strength: number,
  gravityMagnitude: number,
  config: AntiGravityHoverConfig,
): number {
  if (hoverHeight <= 0 || strength <= 0) return 0;
  if (!(distance <= hoverHeight + config.probeExtra)) return 0;
  const raw =
    gravityMagnitude +
    config.spring * (hoverHeight - distance) +
    config.damping * normalSpeed;
  return strength * Math.min(config.maxAccel, Math.max(0, raw));
}

/**
 * 接近ブレーキをかけた後の v_N を返します。
 * v_N > v_b かつ d - v_N <= H_b のとき max(v_b, (1 - s·p)·v_N)、それ以外はそのまま。
 */
export function applyApproachBrake(
  normalSpeed: number,
  distance: number,
  strength: number,
  config: AntiGravityBrakeConfig,
): number {
  if (normalSpeed <= config.speed) return normalSpeed;
  if (!(distance - normalSpeed <= config.height)) return normalSpeed;
  return Math.max(config.speed, (1 - strength * config.ratio) * normalSpeed);
}

/**
 * 軸 axisDir に垂直な単位ベクトル2本（円を描くための基底）を返します。
 */
export function getPerpendicularBasis(axisDir: Vector3): [Vector3, Vector3] {
  const helper =
    Math.abs(axisDir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const u = Vector3Utils.normalize(Vector3Utils.cross(axisDir, helper));
  const v = Vector3Utils.normalize(Vector3Utils.cross(axisDir, u));
  return [u, v];
}

/**
 * 当たり判定の、重力の向き N に向いた側の面（床側の面）の中心を返します。
 * feet はプレイヤーの足元（player.location）。
 */
export function getFloorFaceCenter(feet: Vector3, gravityDir: Vector3): Vector3 {
  const faceOffsetY =
    gravityDir.y < -0.5 ? 0 : gravityDir.y > 0.5 ? PLAYER_HEIGHT : PLAYER_HEIGHT / 2;
  return {
    x: feet.x + gravityDir.x * PLAYER_HALF_WIDTH,
    y: feet.y + faceOffsetY,
    z: feet.z + gravityDir.z * PLAYER_HALF_WIDTH,
  };
}

/** 床までの距離を測る線の数（正八角形の頂点） */
export const PROBE_COUNT = 8;

/**
 * 床までの距離を測る線の始点の、床側の面の中心からのずれを返します（§6.3）。
 * 重力の向き N に垂直な面の上の、半径 radius の正八角形の頂点。
 * 頂点は基底の軸の向き（ワールドの軸）と斜め 45° に置く。ブロックの縁はワールドの軸に沿うので、
 * 縁に垂直な向きにも、角を斜めに越える向きにも、半径いっぱいまで届く。
 * 横向きの重力では、真上・真下・真横に 1 つずつと、斜めに 4 つ並ぶ。
 * プレイヤーの当たり判定とは関係なく、radius は Shift で変わる（probeRadiusMin〜probeRadiusMax）。
 */
export function getProbeOffsets(gravityDir: Vector3, radius: number): Vector3[] {
  const [u, v] = getPerpendicularBasis(gravityDir);
  const offsets: Vector3[] = [];
  for (let i = 0; i < PROBE_COUNT; i++) {
    const angle = (i / PROBE_COUNT) * Math.PI * 2;
    offsets.push(
      Vector3Utils.add(
        Vector3Utils.scale(u, Math.cos(angle) * radius),
        Vector3Utils.scale(v, Math.sin(angle) * radius),
      ),
    );
  }
  return offsets;
}

/** 内側の 4 点の、中心からの距離の外側の半径に対する割合 */
export const PROBE_INNER_RATIO = 0.5;

/** 内側の点の数（外側の八角形の斜め 45° の頂点と同じ向きに 1 つずつ） */
export const PROBE_INNER_COUNT = 4;

/**
 * 床までの距離を測る線の始点すべての、八角形の中心からのずれを返します:
 * 外側の正八角形の 8 点（getProbeOffsets）と、内側の 4 点（外側の斜め 45° の頂点と同じ向きで、
 * 半径 × PROBE_INNER_RATIO）。
 * 外側の半径が 1 を超えると、外側の点の間に 1 マスのブロックがすっぽり入って見落とすので、
 * 内側の点で間を埋める（中心が八角形の内側にあるブロックは必ずどれかの点の下にある）。
 * 内側を斜めに置くと、中心の点がなくても埋まる（真横・上下に置くと埋まらない）。
 * 点 k の向きの番号は getProbeDirectionIndex(k)。
 */
export function getProbePointOffsets(
  gravityDir: Vector3,
  radius: number,
): Vector3[] {
  const outer = getProbeOffsets(gravityDir, radius);
  const inner: Vector3[] = [];
  for (let j = 0; j < PROBE_INNER_COUNT; j++) {
    inner.push(Vector3Utils.scale(outer[2 * j + 1], PROBE_INNER_RATIO));
  }
  return [...outer, ...inner];
}

/**
 * getProbePointOffsets の点 k が、中心からどの向き（外側の点の番号 0〜7）にあるかを返します。
 * 同じ向きの外側と内側の点は、中心から同じ線の上にあるので、遮られているかを 1 本の線で調べられる。
 */
export function getProbeDirectionIndex(k: number): number {
  return k < PROBE_COUNT ? k : 2 * (k - PROBE_COUNT) + 1;
}

/**
 * 遮られていないかを確かめる向き（外側の点の番号）を返します。
 * 点がブロックの中や向こう側にあって困るのは、その点が「ほかの点より近い床」を見たときだけ
 * （浮く高さは一番近い床で決まる）。そこで、一番遠い床より sameFloorEpsilon 以上近い床を見た点の向きだけを返す。
 * 何にも当たらなかった点は「無限に遠い床」とみなす。地面がないとき壁に埋まった点だけが当たると、
 * それが一番遠い床になって確かめを飛ばし、壁を登ってしまうため。当たらない点が 1 つでもあれば、
 * 当たった点の向きはすべて確かめる。
 * 平らな床（全部の点が同じ距離に当たる）では、確かめる線はいらない。
 * hitDistances は点ごとの床までの距離（当たらなければ undefined）。
 */
export function selectProbeDirectionsToCheck(
  hitDistances: (number | undefined)[],
  sameFloorEpsilon: number,
): Set<number> {
  let farthest = -Infinity;
  for (const d of hitDistances) {
    const distance = d ?? Infinity;
    if (distance > farthest) farthest = distance;
  }
  const directions = new Set<number>();
  hitDistances.forEach((d, k) => {
    if (d !== undefined && d < farthest - sameFloorEpsilon) {
      directions.add(getProbeDirectionIndex(k));
    }
  });
  return directions;
}

/**
 * 横向きの重力で、八角形の中心を足元からどれだけ下げて置くか（半径からの差）。
 * 中心の高さを radius - これ にすると、八角形の一番下の辺が体の足元の角（横 ±0.3・高さ 0）を
 * ちょうど通る（一番下の頂点は足元より少し下）。頂点が真下にあるので 0.3 × tan 22.5°。
 */
export const WALL_PROBE_FOOT_MARGIN = PLAYER_HALF_WIDTH * Math.tan(Math.PI / 8);

/**
 * 八角形の中心を返します。
 * - 上下の重力: 床側の面の中心
 * - 横向きの重力: 床側の面の上で、足元から radius - WALL_PROBE_FOOT_MARGIN の高さ。
 *   一番下が足元にそろい、半径を大きくした分だけ上へ伸びる。目（足元から 1.62）が体の上のほうにあるので、
 *   上へ伸ばすほど、ブロックの縁の下へ目を出せて、下の面にブロックを置きやすくなる
 */
export function getProbeCenter(
  feet: Vector3,
  gravityDir: Vector3,
  radius: number,
): Vector3 {
  const face = getFloorFaceCenter(feet, gravityDir);
  if (Math.abs(gravityDir.y) > 0.5) return face;
  return { x: face.x, y: feet.y + radius - WALL_PROBE_FOOT_MARGIN, z: face.z };
}

/** 床までの距離を測る線の始点（八角形の中心 + getProbePointOffsets）を返します */
export function getProbeOrigins(
  feet: Vector3,
  gravityDir: Vector3,
  radius: number,
): Vector3[] {
  const center = getProbeCenter(feet, gravityDir, radius);
  return getProbePointOffsets(gravityDir, radius).map((o) =>
    Vector3Utils.add(center, o),
  );
}

/**
 * Shift で八角形の半径を変えます: 押している間は min へ縮み、離すと max へ戻る（1 tick に step ずつ）。
 */
export function stepProbeRadius(
  radius: number,
  shrinking: boolean,
  config: { probeRadiusMin: number; probeRadiusMax: number; probeRadiusStep: number },
): number {
  return shrinking
    ? Math.max(config.probeRadiusMin, radius - config.probeRadiusStep)
    : Math.min(config.probeRadiusMax, radius + config.probeRadiusStep);
}

// ---------------------------------------------------------------------------
// 自前の移動（バニラの移動を、軸だけ変えて置き換える）
// ---------------------------------------------------------------------------

/** 自前の移動の「前」の向きが決まらないとみなす長さ */
const MOVE_FORWARD_EPSILON = 0.05;

/**
 * 視点の回転（度。x: pitch、y: yaw）から、視線・画面の上・画面の右の向きを返します。
 * 視線は (-sin yaw·cos pitch, -sin pitch, cos yaw·cos pitch)、画面の上は視線を pitch で微分した向き、
 * 画面の右は 視線 × 上（視点は傾かないので常に水平）。
 */
export function getCameraBasis(rotation: { x: number; y: number }): {
  view: Vector3;
  up: Vector3;
  right: Vector3;
  yawForward: Vector3;
} {
  const pitch = (rotation.x * Math.PI) / 180;
  const yaw = (rotation.y * Math.PI) / 180;
  const sinPitch = Math.sin(pitch);
  const cosPitch = Math.cos(pitch);
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);
  const view = { x: -sinYaw * cosPitch, y: -sinPitch, z: cosYaw * cosPitch };
  const up = { x: -sinYaw * sinPitch, y: cosPitch, z: cosYaw * sinPitch };
  const yawForward = { x: -sinYaw, y: 0, z: cosYaw };
  return { view, up, right: Vector3Utils.cross(view, up), yawForward };
}

/** v から gravityDir の成分を除いたもの（床の面に沿った成分） */
function projectOntoFloor(v: Vector3, gravityDir: Vector3): Vector3 {
  return Vector3Utils.subtract(
    v,
    Vector3Utils.scale(gravityDir, Vector3Utils.dot(v, gravityDir)),
  );
}

/** 壁の真正面とみなす水平角度の余弦（左右 15°） */
const WALL_FRONT_DEADZONE_COS = Math.cos((15 * Math.PI) / 180);

/**
 * 自前の移動の「前」の向き F（床の面に沿った単位ベクトル）を返します。
 * - 床・天井（上下の重力）: 視線の pitch に影響されず、常に水平前向き（yawForward）を前とする
 * - 壁（横向きの重力）:
 *   - 壁に向かう側で水平向き（yawForward）が正面から左右 15° 以内の縦帯: pitch に関わらず常に上向き（+Y）を前とする
 *   - それ以外: 視線の壁面への投影を前とする（投影が小さすぎる場合は上向き +Y にフォールバック）
 */
export function getMoveForward(
  view: Vector3,
  yawForward: Vector3,
  gravityDir: Vector3,
): Vector3 {
  if (Math.abs(gravityDir.y) > 0.5) {
    return yawForward;
  }
  if (Vector3Utils.dot(yawForward, gravityDir) >= WALL_FRONT_DEADZONE_COS) {
    return { x: 0, y: 1, z: 0 };
  }
  const viewOnFloor = projectOntoFloor(view, gravityDir);
  const length = Vector3Utils.magnitude(viewOnFloor);
  if (length >= MOVE_FORWARD_EPSILON) {
    return Vector3Utils.scale(viewOnFloor, 1 / length);
  }
  return { x: 0, y: 1, z: 0 };
}

/**
 * 前の向きの代わり: 前の tick の向きを今の N の面に倒したもの。なければ N に垂直な適当な向き。
 */
export function getFallbackMoveForward(
  previous: Vector3 | undefined,
  gravityDir: Vector3,
): Vector3 {
  if (previous) {
    const onFloor = projectOntoFloor(previous, gravityDir);
    const length = Vector3Utils.magnitude(onFloor);
    if (length >= MOVE_FORWARD_EPSILON) {
      return Vector3Utils.scale(onFloor, 1 / length);
    }
  }
  return getPerpendicularBasis(gravityDir)[0];
}

/** 右の向きを画面の右に合わせるとき、向きが決まらないとみなす内積 */
const MOVE_RIGHT_EPSILON = 0.1;

/**
 * 自前の移動の「右」の向き R を返します。
 * - 床・天井（上下の重力）: 床の面に沿って F に垂直な ±(N × F) のうち、画面の右に近いほう
 * - 壁（横向きの重力）: 画面の右（cameraRight）を壁面に投影した水平方向の平行移動（上下に暴れないようにする）
 */
export function getMoveRight(
  forward: Vector3,
  gravityDir: Vector3,
  cameraRight: Vector3 | null,
): Vector3 {
  if (Math.abs(gravityDir.y) <= 0.5 && cameraRight) {
    return projectOntoFloor(cameraRight, gravityDir);
  }
  const bodyRight = Vector3Utils.cross(gravityDir, forward);
  if (!cameraRight) return bodyRight;
  return Vector3Utils.dot(bodyRight, cameraRight) < -MOVE_RIGHT_EPSILON
    ? Vector3Utils.scale(bodyRight, -1)
    : bodyRight;
}

/**
 * 移動の入力（getMovementVector。y: 前が +1、x: 左右）を、床の面に沿った向き（前 F・右 R）にします。
 */
export function getMoveDirection(
  input: { x: number; y: number },
  forward: Vector3,
  right: Vector3,
  inputXIsLeft: boolean,
): Vector3 {
  const rightAmount = inputXIsLeft ? -input.x : input.x;
  return Vector3Utils.add(
    Vector3Utils.scale(forward, input.y),
    Vector3Utils.scale(right, rightAmount),
  );
}

/** 床までの距離を測る線が床に当たった点 */
export interface ProbeHit {
  point: Vector3;
}

/**
 * 床までの距離を測る点（外側 8 点・内側 4 点）のうち、床の面（重力の向きの座標が floorCoord の面）に乗っている点を返します。
 * probeHits は各点から飛ばした線の当たり（当たらない・点がブロックの向こうにあって使わないなら null）。
 * 一段下の床に当たった点は乗っていない。floorCoord がなければ全部乗っていない。
 */
export function getSupportedProbes(
  probeHits: (ProbeHit | null)[],
  gravityDir: Vector3,
  floorCoord: number | undefined,
  sameFloorEpsilon: number,
): boolean[] {
  return probeHits.map(
    (hit) =>
      hit !== null &&
      floorCoord !== undefined &&
      Math.abs(Vector3Utils.dot(hit.point, gravityDir) - floorCoord) <=
        sameFloorEpsilon,
  );
}

/**
 * 点ごとの「薄く描く」残り tick 数を進めます。
 * 乗っていない点は holdTicks にし、乗っている点は 1 減らす（0 まで）。0 より大きい点を薄く描く。
 * 縁ぎりぎりで乗る・乗らないが行き来しても、薄いまま保ってちらつかせない。
 */
export function nextProbeFaintTicks(
  prev: number[] | undefined,
  supported: boolean[],
  holdTicks: number,
): number[] {
  return supported.map((ok, i) =>
    ok ? Math.max(0, (prev?.[i] ?? 0) - 1) : holdTicks,
  );
}

/** 段差とみなす床面の軸座標の差 (blocks) */
export const STEP_HEIGHT_THRESHOLD = 0.2;

/** 段差の切り替えの状態（体の重力が持つ） */
export interface StepFloorState {
  /** 今採用している床面の軸座標 */
  stableFloorCoord?: number;
  /** 段差を見つけた位置（ここから stepMargin 以上動いたら切り替える） */
  stepSwitchOrigin?: Vector3;
  /** 段差を見つけてからの tick 数（stepSwitchTicks に達したら切り替える） */
  stepSwitchTicks?: number;
}

/**
 * 段差付近でのぶれ防止（ヒステリシス）を適用して採用する距離を返します（state を更新する）。
 * 前回採用した床面と今回の最短床面に段差があり、両方の床面が点に見えている（境界を跨いでいる）場合、
 * 次のどちらかになるまで前回の床面の距離を保つ:
 * - 段差を見つけた位置から床面に沿って stepMargin 以上動いた
 * - 段差を見つけてから stepSwitchTicks たった（止まったまま点の下にブロックを置いたときも切り替わるように）
 * nearestDist / prevDist は一番近い床・前回の床までの距離（見えなければ Infinity）。
 */
export function resolveStepFloorDistance(
  state: StepFloorState,
  originBase: Vector3,
  gravityDir: Vector3,
  nearestDist: number,
  nearestFloorCoord: number,
  prevDist: number,
  config: { stepMargin: number; stepSwitchTicks: number },
): number {
  const prevFloorCoord = state.stableFloorCoord;
  if (
    prevFloorCoord !== undefined &&
    Number.isFinite(nearestDist) &&
    Number.isFinite(prevDist) &&
    Math.abs(nearestFloorCoord - prevFloorCoord) >= STEP_HEIGHT_THRESHOLD
  ) {
    if (!state.stepSwitchOrigin) {
      state.stepSwitchOrigin = { x: originBase.x, y: originBase.y, z: originBase.z };
      state.stepSwitchTicks = 0;
    }
    const ticks = (state.stepSwitchTicks ?? 0) + 1;
    state.stepSwitchTicks = ticks;
    const delta = Vector3Utils.subtract(originBase, state.stepSwitchOrigin);
    const tangentDelta = Vector3Utils.subtract(
      delta,
      Vector3Utils.scale(gravityDir, Vector3Utils.dot(delta, gravityDir)),
    );
    if (
      Vector3Utils.magnitude(tangentDelta) < config.stepMargin &&
      ticks <= config.stepSwitchTicks
    ) {
      return prevDist;
    }
  }

  state.stableFloorCoord = Number.isFinite(nearestFloorCoord)
    ? nearestFloorCoord
    : undefined;
  state.stepSwitchOrigin = undefined;
  state.stepSwitchTicks = undefined;
  return nearestDist;
}

// ---------------------------------------------------------------------------
// 投げた装置のカウントダウン
// ---------------------------------------------------------------------------

/** 投げた装置の段階: 飛翔猶予（音なし）→ 効果音付き猶予 → 展開 */
export type AntiGravityDeviceStage = "flight" | "charge" | "deploy";

/**
 * 投げてから elapsedTicks たった装置の段階を返します。
 * 効果音付き猶予は、飛翔猶予（flightTicks）が終わったとき、またはそれより先にブロックに当たったとき（landedAtTicks）に始まる。
 * 効果音付き猶予に入ってから当たっても、展開は遅れない（全体で flightTicks + chargeTicks を超えない）。
 */
export function getDeviceStage(
  elapsedTicks: number,
  landedAtTicks: number | undefined,
  config: { flightTicks: number; chargeTicks: number },
): AntiGravityDeviceStage {
  const chargeStart = Math.min(
    config.flightTicks,
    landedAtTicks ?? Infinity,
  );
  if (elapsedTicks < chargeStart) return "flight";
  if (elapsedTicks < chargeStart + config.chargeTicks) return "charge";
  return "deploy";
}

/** 効果音付き猶予に入った tick（elapsedTicks の値）。飛翔猶予のうちに当たったら、当たった tick */
export function getDeviceChargeStart(
  landedAtTicks: number | undefined,
  config: { flightTicks: number },
): number {
  return Math.min(config.flightTicks, landedAtTicks ?? Infinity);
}

/**
 * 展開・回収の待ち時間の音: 待ち時間が始まってから offset tick 目（始まった tick が 0）に鳴らす音の高さ（ピッチ）。
 * 鳴らさない tick は null。intervalTicks ごとに、semitones の音（baseSemitone からの半音の数）を順に 1 つずつ鳴らし、
 * 使い切ったら鳴らさない。ピッチは 2^(半音 / 12) なので、音階に乗る（等間隔のピッチは音程が半音の途中に落ちて音痴になる）。
 * 始まってからの tick で決めるので、投げてからの tick の偶奇（当たった tick）で音が変わらない（2026-12-13）。
 */
export function getCountdownNotePitch(
  offset: number,
  intervalTicks: number,
  semitones: readonly number[],
  baseSemitone: number,
): number | null {
  if (offset < 0 || intervalTicks <= 0 || offset % intervalTicks !== 0) return null;
  const i = offset / intervalTicks;
  if (i >= semitones.length) return null;
  return 2 ** ((baseSemitone + semitones[i]) / 12);
}

// ---------------------------------------------------------------------------
// 高さの範囲（最低高度〜最高高度。この外にはパーティクルが出ないので、重力場もこの中だけにする）
// ---------------------------------------------------------------------------

/** 高さの範囲（dimension.heightRange。min 以上・max 未満） */
export interface HeightRange {
  min: number;
  max: number;
}

/** 高さ y が範囲の中か（min 以上・max 未満） */
export function isWithinHeightRange(y: number, range: HeightRange): boolean {
  return y >= range.min && y < range.max;
}

/**
 * 線分 from → to が高さの範囲から出る位置の割合（0〜1）を返します。出なければ undefined。
 * from がすでに範囲の外なら 0（その場で止まる）。
 */
export function findHeightRangeExit(
  from: Vector3,
  to: Vector3,
  range: HeightRange,
): number | undefined {
  if (!isWithinHeightRange(from.y, range)) return 0;
  if (isWithinHeightRange(to.y, range)) return undefined;
  const plane = to.y >= range.max ? range.max : range.min;
  return Math.min(1, Math.max(0, (plane - from.y) / (to.y - from.y)));
}

/** 高さ y のマスの y 座標を、範囲の中のマス（min 〜 max − 1）に収める */
export function clampCellYToHeightRange(y: number, range: HeightRange): number {
  return Math.min(range.max - 1, Math.max(range.min, Math.floor(y)));
}

// ---------------------------------------------------------------------------
// 境界の近くの詳しい点（自分から境界へ垂直に下ろした直線のまわりの、決まった大きさの範囲だけ描く）
// ---------------------------------------------------------------------------

/**
 * 高さ y の水平な面のうち、center を通る縦の直線から水平に patchRadius 以内の格子の点（x・z が spacing の倍数）を返します。
 * 面までの距離が showDistance より遠ければ空。範囲の大きさは距離によらないので、点の数は近づいても増えない。
 * 格子はワールドにそろえる（プレイヤーが動いてもちらつかない）。
 */
export function getPlanePatchPoints(
  center: Vector3,
  y: number,
  patchRadius: number,
  showDistance: number,
  spacing: number,
): Vector3[] {
  if (Math.abs(y - center.y) > showDistance || spacing <= 0) return [];
  const points: Vector3[] = [];
  const fromX = Math.ceil((center.x - patchRadius) / spacing) * spacing;
  const fromZ = Math.ceil((center.z - patchRadius) / spacing) * spacing;
  for (let x = fromX; x <= center.x + patchRadius; x += spacing) {
    for (let z = fromZ; z <= center.z + patchRadius; z += spacing) {
      if ((x - center.x) ** 2 + (z - center.z) ** 2 <= patchRadius * patchRadius) {
        points.push({ x, y, z });
      }
    }
  }
  return points;
}

/**
 * 円柱（軸は axisCenter を通り axisDir の向き・半径 radius・軸の向きに無限）の側面のうち、
 * 軸から center を通って垂直に伸ばした直線から patchRadius 以内の格子の点を返します
 * （その直線を軸にした半径 patchRadius の円柱と、側面が交わる面）。
 * 側面までの距離が showDistance より遠ければ空。範囲の大きさは距離によらないので、点の数は近づいても増えない。
 * 格子は、軸の向きに axisCenter から spacing ごと、まわりの向きに弧の長さがおよそ spacing になる角度ごと
 * （一周をちょうど割り切る）で、ワールドにそろえる。center が軸の上にいるときは、まわりの向きを決めず一周を見る。
 */
export function getCylinderPatchPoints(
  center: Vector3,
  axisCenter: Vector3,
  axisDir: Vector3,
  radius: number,
  patchRadius: number,
  showDistance: number,
  spacing: number,
): Vector3[] {
  if (radius <= EPSILON || spacing <= 0) return [];
  const rel = Vector3Utils.subtract(center, axisCenter);
  const along0 = Vector3Utils.dot(rel, axisDir);
  const radialVec = Vector3Utils.subtract(rel, Vector3Utils.scale(axisDir, along0));
  const radial = Vector3Utils.magnitude(radialVec);
  if (Math.abs(radial - radius) > showDistance) return [];

  const [u, v] = getPerpendicularBasis(axisDir);
  const count = Math.max(8, Math.round((2 * Math.PI * radius) / spacing));
  const step = (2 * Math.PI) / count;
  const onAxis = radial <= EPSILON;
  const theta0 = onAxis
    ? 0
    : Math.atan2(Vector3Utils.dot(radialVec, v), Vector3Utils.dot(radialVec, u));
  // 直線からの距離は √(a² + (R sin(θ − θ0))²)。|θ − θ0| ≤ asin(r / R) の向きだけを見る（直線の反対側は除く）
  const halfSpan = onAxis
    ? Math.PI
    : patchRadius >= radius
      ? Math.PI / 2
      : Math.asin(patchRadius / radius);
  const kFrom = Math.ceil((theta0 - halfSpan) / step);
  const kTo = Math.floor((theta0 + halfSpan) / step);
  const kCount = Math.min(kTo - kFrom + 1, count);

  const points: Vector3[] = [];
  const aFrom = Math.ceil((along0 - patchRadius) / spacing) * spacing;
  for (let i = 0; i < kCount; i++) {
    const theta = (kFrom + i) * step;
    const sideways = onAxis ? 0 : radius * Math.sin(theta - theta0);
    const offset = Vector3Utils.add(
      Vector3Utils.scale(u, Math.cos(theta) * radius),
      Vector3Utils.scale(v, Math.sin(theta) * radius),
    );
    for (let a = aFrom; a <= along0 + patchRadius; a += spacing) {
      const da = a - along0;
      if (!onAxis && da * da + sideways * sideways > patchRadius * patchRadius) continue;
      if (onAxis && Math.abs(da) > patchRadius) continue;
      points.push(
        Vector3Utils.add(axisCenter, Vector3Utils.add(Vector3Utils.scale(axisDir, a), offset)),
      );
    }
  }
  return points;
}

/**
 * 境界の点の大きさ: 目からの距離が 0 で near、showDistance で far になるよう、その間は直線でつなぐ（範囲の外は端の値）。
 * 遠くの点も見え、近くの点は奥をふさがないように。
 */
export function getBoundaryPointSize(
  distance: number,
  showDistance: number,
  near: number,
  far: number,
): number {
  const t = Math.min(1, Math.max(0, distance / Math.max(showDistance, EPSILON)));
  return near + (far - near) * t;
}

/**
 * 投げた瞬間の装置の速度 (blocks/tick) を返します: 飛ぶ向き direction（単位ベクトル）へ speed に、
 * 投げたときのプレイヤーの速度 playerVelocity をのせる。飛ぶ向きに沿った成分は正のときだけ足し
 * （後ろへ投げても speed より遅くならない）、それ以外の成分（横向き）はそのままのせる（飛んでいる間に空気抵抗で減る）。
 */
export function getDeviceLaunchVelocity(
  direction: Vector3,
  speed: number,
  playerVelocity: Vector3,
): Vector3 {
  const along = Vector3Utils.dot(playerVelocity, direction);
  const across = Vector3Utils.subtract(
    playerVelocity,
    Vector3Utils.scale(direction, along),
  );
  return Vector3Utils.add(
    Vector3Utils.scale(direction, speed + Math.max(0, along)),
    across,
  );
}

/**
 * 飛んでいる装置の速度を 1 tick 進めます（この tick に進む速度を返す）。
 * - 飛ぶ向きに沿った速さは減らさない（speed より遅ければ speed にする）。長押しで向きを変えたら、その速さのまま新しい向き newDirection へ回す
 *   （曲げても遅くならない）。
 * - それ以外の成分（横向き）は、空気抵抗で 1 tick ごとに (1 − crossDrag) 倍にし、新しい向きに垂直な成分だけを残す。
 * 速度はだんだん飛ぶ向きへそろっていく。
 */
export function stepDeviceVelocity(
  velocity: Vector3,
  direction: Vector3,
  newDirection: Vector3,
  speed: number,
  crossDrag: number,
): Vector3 {
  const along = Vector3Utils.dot(velocity, direction);
  const across = Vector3Utils.scale(
    Vector3Utils.subtract(velocity, Vector3Utils.scale(direction, along)),
    1 - Math.min(1, Math.max(0, crossDrag)),
  );
  const acrossNew = Vector3Utils.subtract(
    across,
    Vector3Utils.scale(newDirection, Vector3Utils.dot(across, newDirection)),
  );
  return Vector3Utils.add(
    Vector3Utils.scale(newDirection, Math.max(speed, along)),
    acrossNew,
  );
}

/**
 * 境界の点を描く範囲の半径を、境界までの距離 distance で決めます。
 * showDistance で 0（見え始め）、fullDistance で maxRadius になるよう、その間は直線で広げる
 * （近づくほど範囲が広がる。fullDistance より近ければ maxRadius のまま。showDistance より遠ければ 0）。
 */
export function getBoundaryPatchRadius(
  distance: number,
  showDistance: number,
  fullDistance: number,
  maxRadius: number,
): number {
  if (distance > showDistance) return 0;
  const span = showDistance - fullDistance;
  if (span <= EPSILON) return maxRadius;
  const t = Math.min(1, Math.max(0, (showDistance - distance) / span));
  return maxRadius * t;
}

/** 円柱（軸は axisCenter を通り axisDir の向き・半径 radius）の側面までの、点 center からの距離 */
export function getCylinderSideDistance(
  center: Vector3,
  axisCenter: Vector3,
  axisDir: Vector3,
  radius: number,
): number {
  const rel = Vector3Utils.subtract(center, axisCenter);
  const along = Vector3Utils.dot(rel, axisDir);
  const radial = Vector3Utils.magnitude(
    Vector3Utils.subtract(rel, Vector3Utils.scale(axisDir, along)),
  );
  return Math.abs(radial - radius);
}

/**
 * 向き from（単位ベクトル）を、向き target（単位ベクトル）へ、最大 maxAngleRad だけ回します（単位ベクトルを返す）。
 * 間の角度が maxAngleRad 以下なら target そのもの。2 つを含む平面の中で回す（ちょうど逆向きなら、from に垂直な向きへ回す）。
 */
export function rotateTowards(
  from: Vector3,
  target: Vector3,
  maxAngleRad: number,
): Vector3 {
  const cos = Math.min(1, Math.max(-1, Vector3Utils.dot(from, target)));
  const angle = Math.acos(cos);
  if (angle <= maxAngleRad) return target;
  if (maxAngleRad <= 0) return from;
  // from に垂直で、target 側を向く単位ベクトル
  let perp = Vector3Utils.subtract(target, Vector3Utils.scale(from, cos));
  const perpLength = Vector3Utils.magnitude(perp);
  perp =
    perpLength > EPSILON
      ? Vector3Utils.scale(perp, 1 / perpLength)
      : getPerpendicularBasis(from)[0];
  return Vector3Utils.add(
    Vector3Utils.scale(from, Math.cos(maxAngleRad)),
    Vector3Utils.scale(perp, Math.sin(maxAngleRad)),
  );
}

/**
 * 展開する重力の向きを、装置の軌跡の最後の数 tick で決めます: path（tick ごとの位置。古い順）の最初から最後までに
 * 進んだ向きに、一番平行な 6 軸（toDominantAxis）。ほとんど進んでいなければ（位置が 1 つだけなど）fallback の向きの一番平行な軸。
 * 爆発した瞬間に動いていた向きへ引き伸ばされて軸になったように見せる。
 */
export function getTrajectoryGravityDir(
  path: Vector3[],
  fallback: Vector3,
): Vector3 {
  if (path.length >= 2) {
    const moved = Vector3Utils.subtract(path[path.length - 1], path[0]);
    if (Vector3Utils.magnitude(moved) > EPSILON) return toDominantAxis(moved);
  }
  return toDominantAxis(fallback);
}

/** 高さ y を、高さの範囲の内側（端から margin 内側）に寄せます */
export function clampYToHeightRange(
  y: number,
  range: HeightRange,
  margin: number,
): number {
  return Math.min(range.max - margin, Math.max(range.min + margin, y));
}

/**
 * 展開直前の自動操作の 1 tick: 飛ぶ向き direction を軸の向き axis へ、残りの tick 数 remainingTicks（この tick を含む）で
 * 均等に回す（残りの角度 ÷ remainingTicks だけ曲げてから進む。最後の tick は axis と同じ向き）。
 * 飛ぶ向きに沿った速さは保ち（minSpeed より遅くしない）、最後の tick だけ finalSpeed まで上げる。
 * それ以外の成分（横向き）は、最後の tick で 0 になるよう (remainingTicks − 1) / remainingTicks 倍にする。
 * 最後の tick の軌跡は軸と同じ直線の上に乗る（軸は展開した点を通るので）。
 */
export function stepDeviceAutopilot(
  velocity: Vector3,
  direction: Vector3,
  axis: Vector3,
  remainingTicks: number,
  minSpeed: number,
  finalSpeed: number,
): { direction: Vector3; velocity: Vector3 } {
  const remaining = Math.max(1, remainingTicks);
  const angle = Math.acos(
    Math.min(1, Math.max(-1, Vector3Utils.dot(direction, axis))),
  );
  const newDirection =
    remaining <= 1 ? axis : rotateTowards(direction, axis, angle / remaining);
  const along = Math.max(minSpeed, Vector3Utils.dot(velocity, direction));
  const speed = remaining <= 1 ? Math.max(along, finalSpeed) : along;
  const across = Vector3Utils.subtract(
    velocity,
    Vector3Utils.scale(direction, Vector3Utils.dot(velocity, direction)),
  );
  const acrossScaled = Vector3Utils.scale(across, (remaining - 1) / remaining);
  const acrossNew = Vector3Utils.subtract(
    acrossScaled,
    Vector3Utils.scale(newDirection, Vector3Utils.dot(acrossScaled, newDirection)),
  );
  return {
    direction: newDirection,
    velocity: Vector3Utils.add(Vector3Utils.scale(newDirection, speed), acrossNew),
  };
}

/**
 * 曲がっている勢いのまま、向き direction が ticks tick 曲がり続けた向きを返します（単位ベクトル）。
 * 直前の tick に previousDirection から direction へ曲がった角度を、同じ平面の中で同じ向きへ ticks 回足す（最大 90°）。
 * 曲がっていなければ（同じ向き・ちょうど逆向き）direction のまま。
 */
export function extrapolateTurn(
  direction: Vector3,
  previousDirection: Vector3,
  ticks: number,
): Vector3 {
  const cos = Math.min(1, Math.max(-1, Vector3Utils.dot(previousDirection, direction)));
  const angle = Math.acos(cos);
  // direction に垂直で、曲がっている向き（previousDirection から離れる向き）の単位ベクトル
  const away = Vector3Utils.subtract(Vector3Utils.scale(direction, cos), previousDirection);
  const awayLength = Vector3Utils.magnitude(away);
  if (angle <= EPSILON || awayLength <= EPSILON || ticks <= 0) return direction;
  const perp = Vector3Utils.scale(away, 1 / awayLength);
  const turn = Math.min(Math.PI / 2, angle * ticks);
  return Vector3Utils.add(
    Vector3Utils.scale(direction, Math.cos(turn)),
    Vector3Utils.scale(perp, Math.sin(turn)),
  );
}

/**
 * 展開する重力の向きを、前に展開した向き previous を避けて決めます（同じ向きに続けて展開できない）。
 * - 装置の向き heading を渡すと（自動操作に入るとき。曲がっている勢いを足した向き extrapolateTurn）、それに一番平行な軸。
 *   軌跡は向きより遅れ、曲げている途中なら曲げ切れていないので、軌跡で決めると自動操作が元の向きへ曲げ戻して S 字になる
 *   （狙った L 字にならない）。視線で決めると、十分曲げたと思って目線を外した先へ急に曲がる（どちらも 2026-12-13）
 * - 渡さなければ（自動操作の前に当たったとき）、軌跡で決めた向き（getTrajectoryGravityDir）
 * その向きが previous と同じなら、previous を除いた 5 方向のうち、heading（または軌跡に進んだ向き。
 * ほとんど進んでいなければ fallback）に一番平行な向きにする（forced = true）。
 */
export function chooseDeployGravityDir(
  path: Vector3[],
  fallback: Vector3,
  previous: Vector3 | undefined,
  heading?: Vector3,
): { gravityDir: Vector3; forced: boolean } {
  const view =
    heading && Vector3Utils.magnitude(heading) > EPSILON ? heading : undefined;
  const gravityDir = view ? toDominantAxis(view) : getTrajectoryGravityDir(path, fallback);
  if (!previous || !isSameAxis(gravityDir, previous)) {
    return { gravityDir, forced: false };
  }
  const moved =
    path.length >= 2
      ? Vector3Utils.subtract(path[path.length - 1], path[0])
      : fallback;
  const toward = view ?? (Vector3Utils.magnitude(moved) > EPSILON ? moved : fallback);
  return { gravityDir: toDominantAxisExcluding(toward, previous), forced: true };
}

/**
 * 前に展開した向きの記録を消すか: 水に触れている、体の重力がなく地面に立っている、
 * または体の重力があってホバーしている。
 */
export function shouldResetPreviousDeployDir(
  hasBody: boolean,
  hovering: boolean,
  onGround: boolean,
  inWater: boolean,
): boolean {
  return inWater || (hasBody ? hovering : onGround);
}

/** 色（RGBA） */
export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * 向きに制限がある装置の軌跡の色: 描いてから age tick たった部分を、from（先頭の色）から to（いつもの紫）へ
 * steps tick かけて近づける（age 0 で from、steps 以上で to）。
 */
export function getTrailGradientColor(
  from: RgbaColor,
  to: RgbaColor,
  age: number,
  steps: number,
): RgbaColor {
  const t = steps <= 0 ? 1 : Math.min(1, Math.max(0, age / steps));
  if (t <= 0) return { ...from };
  if (t >= 1) return { ...to };
  return {
    r: from.r + (to.r - from.r) * t,
    g: from.g + (to.g - from.g) * t,
    b: from.b + (to.b - from.b) * t,
    a: from.a + (to.a - from.a) * t,
  };
}

/**
 * 同じ向きに展開しそうな装置の先頭を揺らして描くときの、見た目だけのずれ (blocks)。
 * 飛ぶ向き direction に垂直な面の中で、tick とともにゆらゆら回る（大きさは amplitude 以下）。
 */
export function getDeviceWobbleOffset(
  direction: Vector3,
  tick: number,
  amplitude: number,
  periodTicks: number,
): Vector3 {
  const [u, v] = getPerpendicularBasis(direction);
  const phase = (2 * Math.PI * tick) / Math.max(1, periodTicks);
  return Vector3Utils.add(
    Vector3Utils.scale(u, amplitude * Math.sin(phase)),
    Vector3Utils.scale(v, amplitude * 0.6 * Math.sin(phase * 1.7)),
  );
}
