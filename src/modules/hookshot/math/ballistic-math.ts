import { Vector3 } from "@minecraft/server";

/**
 * 装置系フックの山なり発射（放物線）の計算。
 *
 * 軌道の形（曲がり具合）は、平らな地面で届く最大距離 R = v² / g だけで決まる。
 * 速さ v を上げても R を保てば同じ放物線を速くなぞるだけになる（g = v² / R）。
 */

/** 山なり発射の弾道の設定 */
export interface BallisticFlightConfig {
  /** 初速 (blocks/tick) */
  speed: number;
  /** 軌道の曲がり具合。平らな地面で45°に撃ったときに届く距離 R = v² / g (blocks) */
  curvatureRange: number;
  /** 飛んでいられる最大時間 (ticks)。射程はこれで決まる */
  maxFlightTicks: number;
  /** 発射してから重力を受けずにまっすぐ飛ぶ距離 (blocks)。その先から放物線になる */
  straightDistance: number;
  /**
   * 軌道は放物線そのものではなく、それに沿った折れ線（buildBallisticPolyline）。
   * 辺と本来の放物線とのずれの上限 (blocks)。大きいほど角ばり、当たり判定のレイキャストが減る
   */
  pathTolerance: number;
  /** 折れ線の辺の長さの上限 (blocks) */
  maxSegmentLength: number;
}

/** まっすぐ飛ぶ時間 (ticks) */
export function calculateBallisticStraightTicks(
  config: BallisticFlightConfig,
): number {
  return config.speed > 0 ? Math.max(0, config.straightDistance) / config.speed : 0;
}

/** 下向きの重力加速度 (blocks/tick²) */
export function calculateBallisticGravity(config: BallisticFlightConfig): number {
  return (config.speed * config.speed) / Math.max(config.curvatureRange, 1e-3);
}

/**
 * 発射から t tick 後の位置。straightTicks まではまっすぐ、その先は空気抵抗なしの放物線
 * （まっすぐ飛び終えた位置と速度から放物運動を始める）。
 */
export function ballisticPositionAt(
  origin: Vector3,
  velocity: Vector3,
  gravity: number,
  t: number,
  straightTicks: number = 0,
): Vector3 {
  const fallTicks = Math.max(0, t - straightTicks);
  return {
    x: origin.x + velocity.x * t,
    y: origin.y + velocity.y * t - 0.5 * gravity * fallTicks * fallTicks,
    z: origin.z + velocity.z * t,
  };
}

/** 折れ線の軌道の頂点（発射から t tick 後に pos を通る。頂点は本来の放物線の上にある） */
export interface BallisticVertex {
  t: number;
  pos: Vector3;
}

/** 折れ線の軌道の作り方 */
export interface BallisticPolylineOptions {
  /** 折れ線の辺と本来の放物線とのずれの上限 (blocks)。大きいほど角ばり、辺が長く（本数が少なく）なる */
  tolerance: number;
  /** 辺の長さの上限 (blocks) */
  maxSegmentLength: number;
  /** 辺の時間の下限 (ticks)。頂点が増えすぎないように */
  minSegmentTicks?: number;
}

/**
 * 放物線を、本来の放物線から tolerance より離れない範囲で、できるだけ長い辺の折れ線にします。
 *
 * 放物線の t0 → t0+Δ の弦と曲線の最大のずれは、真ん中で鉛直方向に gΔ²/8。
 * 弦に垂直な成分はその (水平の長さ / 弦の長さ) 倍なので、ずれ = gΔ² · vh / (8 · |v_mid|)
 * （vh: 水平の速さ、v_mid: 区間の真ん中の速度 = 弦の向き）。
 * 傾きが急なほど（真上・真下へ飛ぶほど）ずれが小さいので、辺を長くできる。直線の区間（重力なし）は1本でよい。
 * 式は辺が上りか下りの片方だけのときに成り立つので、最も高い点には必ず頂点を置く。
 */
export function buildBallisticPolyline(
  origin: Vector3,
  velocity: Vector3,
  gravity: number,
  straightTicks: number,
  maxTicks: number,
  options: BallisticPolylineOptions,
): BallisticVertex[] {
  const at = (t: number) =>
    ballisticPositionAt(origin, velocity, gravity, t, straightTicks);
  const vertices: BallisticVertex[] = [{ t: 0, pos: at(0) }];
  const minTicks = options.minSegmentTicks ?? 0.25;
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  const horizontalSpeed = Math.hypot(velocity.x, velocity.z);
  const speedAt = (t: number) => {
    const fall = Math.max(0, t - straightTicks);
    return Math.hypot(horizontalSpeed, velocity.y - gravity * fall);
  };

  let t = 0;
  // 直線の区間（ずれは出ないので、長さの上限だけで区切る）
  const straightEnd = Math.min(straightTicks, maxTicks);
  while (t < straightEnd - 1e-6) {
    const step =
      speed > 1e-6 ? options.maxSegmentLength / speed : straightEnd - t;
    t = Math.min(straightEnd, t + Math.max(minTicks, step));
    vertices.push({ t, pos: at(t) });
  }

  // 放物線の区間。頂点（最も高い点）には必ず頂点を置く（真上近くへ撃つと、頂点をまたぐ辺が
  // 行って戻る軌道を一直線に縮めてしまい、ずれの式では捉えられないほど離れるため）
  const apexT =
    velocity.y > 0 && gravity > 1e-9 ? straightTicks + velocity.y / gravity : -1;
  while (t < maxTicks - 1e-6) {
    const limitT = apexT > t + 1e-6 && apexT < maxTicks ? apexT : maxTicks;
    let step = limitT - t;
    // 区間の真ん中の速さを使うので、2回見直して収束させる
    for (let i = 0; i < 3; i++) {
      const midSpeed = Math.max(speedAt(t + step / 2), 1e-6);
      const bySag =
        gravity > 1e-9 && horizontalSpeed > 1e-6
          ? Math.sqrt((8 * options.tolerance * midSpeed) / (gravity * horizontalSpeed))
          : Infinity;
      const byLength = options.maxSegmentLength / midSpeed;
      step = Math.min(limitT - t, Math.max(minTicks, Math.min(bySag, byLength)));
    }
    t = Math.min(limitT, t + step);
    vertices.push({ t, pos: at(t) });
  }
  return vertices;
}

/** 折れ線の軌道で、発射から t tick 後の位置（辺の上は一定の速さで進む） */
export function polylinePositionAt(vertices: BallisticVertex[], t: number): Vector3 {
  const index = findPolylineSegment(vertices, t);
  const a = vertices[index];
  const b = vertices[Math.min(index + 1, vertices.length - 1)];
  const span = b.t - a.t;
  const r = span > 1e-9 ? Math.min(1, Math.max(0, (t - a.t) / span)) : 1;
  return {
    x: a.pos.x + (b.pos.x - a.pos.x) * r,
    y: a.pos.y + (b.pos.y - a.pos.y) * r,
    z: a.pos.z + (b.pos.z - a.pos.z) * r,
  };
}

/** t を含む辺の番号（辺 i は頂点 i → i+1）。範囲外は端の辺 */
export function findPolylineSegment(vertices: BallisticVertex[], t: number): number {
  const last = Math.max(0, vertices.length - 2);
  for (let i = 0; i <= last; i++) {
    if (t <= vertices[i + 1].t) return i;
  }
  return last;
}

/** 折れ線の軌道の、時刻 from → to の間の長さ */
export function polylineLengthBetween(
  vertices: BallisticVertex[],
  from: number,
  to: number,
): number {
  if (to <= from) return 0;
  let length = 0;
  let prev = polylinePositionAt(vertices, from);
  for (const v of vertices) {
    if (v.t <= from || v.t >= to) continue;
    length += distance(prev, v.pos);
    prev = v.pos;
  }
  return length + distance(prev, polylinePositionAt(vertices, to));
}

function distance(a: Vector3, b: Vector3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
