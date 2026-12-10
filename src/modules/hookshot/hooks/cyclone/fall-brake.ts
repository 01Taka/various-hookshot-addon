import { Vector3Utils } from "@minecraft/math";
import {
  Dimension,
  MolangVariableMap,
  Player,
  system,
  Vector3,
} from "@minecraft/server";
import { resetFallDistance } from "../../../../core";

import { HookshotSystem } from "../../hookshot-system";
import { AfterEffectEndReason, HookshotContext } from "../../types";
import { cycloneHookshotConfig } from "./config";
import {
  CYCLONE_HOOKSHOT_ID,
  CycloneFallBrakeFizzleState,
  CycloneFallBrakeState,
  CycloneUpdraftState,
} from "./type";
import {
  debugFallBrakeEnter,
  debugFallBrakeExit,
  debugFallBrakeExpired,
  debugFallBrakeGrounded,
  debugFallBrakeStart,
  debugFallBrakeSuccess,
} from "./fall-brake-debug";

/** 受け止めサイクロンの余韻エフェクトID */
const pendingFallBrakeDeltaY = new Map<string, number>();

export function consumePendingCycloneFallBrake(playerId: string): number | null {
  const deltaY = pendingFallBrakeDeltaY.get(playerId) ?? null;
  if (deltaY !== null) pendingFallBrakeDeltaY.delete(playerId);
  return deltaY;
}

export const CYCLONE_FALL_BRAKE_EFFECT_ID = "cyclone.fallBrake";
/** 上昇気流の余韻エフェクトID */
export const CYCLONE_UPDRAFT_EFFECT_ID = "cyclone.updraft";

/** 上昇気流で、この tick に与える上下方向の速度（モーションの登録側で使う） */
const pendingUpdraftVelY = new Map<string, number>();

export function consumePendingCycloneUpdraft(playerId: string): number | null {
  const vy = pendingUpdraftVelY.get(playerId) ?? null;
  if (vy !== null) pendingUpdraftVelY.delete(playerId);
  return vy;
}
/** アンカーが高い場合に一瞬出す漏斗の余韻エフェクトID */
export const CYCLONE_FALL_BRAKE_FIZZLE_EFFECT_ID = "cyclone.fallBrakeFizzle";

/**
 * 受け止めサイクロンと、アンカーが高い場合に一瞬出す漏斗を余韻エフェクトとして登録します。
 * どちらか1人1つで、新しく出すと前のものは置き換わる。
 * 受け止めサイクロンは着地・水中・ディメンション移動・時間切れで消える。
 * 一瞬出す漏斗は、着地しても fizzleTicks まで出しておく（ディメンション移動では消える）。
 */
export function registerCycloneFallBrakeEffect(): void {
  const { fallBrake } = cycloneHookshotConfig;
  HookshotSystem.registerAfterEffect<CycloneFallBrakeState>({
    id: CYCLONE_FALL_BRAKE_EFFECT_ID,
    hookshotId: CYCLONE_HOOKSHOT_ID,
    onTick: (player, st) => processCycloneFallBrake(player, st),
    render: (player, st) => renderCycloneFallBrake(player, st),
    onEnd: (player, st, reason) => onCycloneFallBrakeEnd(player, st, reason),
    endOn: {
      ground: true,
      water: true,
      dimension: true,
      timeoutTicks: fallBrake.lifetimeTicks,
    },
    onDuplicate: "replace",
  });
  // 上昇気流は地面から始まるので、着地では終わらない（水中・ディメンション移動・時間切れで終わる）
  HookshotSystem.registerAfterEffect<CycloneUpdraftState>({
    id: CYCLONE_UPDRAFT_EFFECT_ID,
    hookshotId: CYCLONE_HOOKSHOT_ID,
    onTick: (player, st) => processCycloneUpdraft(player, st),
    render: (player, st) => renderCycloneUpdraft(player, st),
    endOn: {
      water: true,
      dimension: true,
      timeoutTicks: fallBrake.updraftMaxTicks,
    },
    onDuplicate: "replace",
  });
  HookshotSystem.registerAfterEffect<CycloneFallBrakeFizzleState>({
    id: CYCLONE_FALL_BRAKE_FIZZLE_EFFECT_ID,
    hookshotId: CYCLONE_HOOKSHOT_ID,
    render: (player, st) => renderCycloneFallBrakeFizzle(player, st),
    endOn: {
      dimension: true,
      timeoutTicks: fallBrake.fizzleTicks,
    },
    onDuplicate: "replace",
  });
}

/** 終了理由ごとのデバッグ記録 */
function onCycloneFallBrakeEnd(
  player: Player,
  st: CycloneFallBrakeState,
  reason: AfterEffectEndReason,
): void {
  if (reason === "timeout") {
    debugFallBrakeExpired(player, st.origin.y);
  } else if (reason === "ground" || reason === "water") {
    debugFallBrakeGrounded(player, st.origin.y, st.insideTicks);
  }
}

/**
 * 起動した瞬間に、縦向きの台風（受け止めサイクロン）にするか。次のどちらかなら true。
 * - アンカーより上にいて、仰角が minElevationDeg 以上
 * - 足元に撃った：足の高さがアンカーの高さ − footMaxBelow より上で、アンカーまでの距離が footMaxDistance 以下
 *   （ブロックの端に立って足元を撃つと仰角が 60° を下回り、通常のサイクロンになってしまうため）
 */
export function shouldStartVerticalTyphoon(
  playerLocation: Vector3,
  anchor: Vector3,
): boolean {
  const { fallBrake } = cycloneHookshotConfig;
  const dy = playerLocation.y - anchor.y;
  if (
    dy > -fallBrake.footMaxBelow &&
    Vector3Utils.distance(playerLocation, anchor) <= fallBrake.footMaxDistance
  ) {
    return true;
  }
  if (dy <= 0) return false;
  const horiz = Math.hypot(playerLocation.x - anchor.x, playerLocation.z - anchor.z);
  const elevationDeg = (Math.atan2(dy, horiz) * 180) / Math.PI;
  return elevationDeg >= cycloneHookshotConfig.fallBrake.minElevationDeg;
}

/**
 * 落下速度超過で強制解除した時に呼び、受け止めサイクロンを発生させてアイテムにクールタイムを課します。
 * どこに刺しても起動し、底の高さは一律でアンカーの y とする。アンカーがプレイヤーと同じか高い場合は
 * 減速できる高さがないので、エフェクトだけ一瞬出して消す（クールタイムはどちらでも付く）。
 * サイクロンはプレイヤーごとに1つで、新しく出すと前のものは消えます。
 */
export function startCycloneFallBrake(
  player: Player,
  anchor: Vector3,
  ctx: HookshotContext,
): void {
  const { fallBrake } = cycloneHookshotConfig;
  const origin = { x: anchor.x, y: anchor.y, z: anchor.z };
  // 足元に撃った場合（足がアンカーより footMaxBelow 下まで）も、減速・上昇気流の側にする
  const fizzle = player.location.y <= anchor.y - fallBrake.footMaxBelow;

  // 止まっている・ゆっくり落ちているときは、減速の代わりに上昇気流で真上へ持ち上げる
  const updraft =
    !fizzle && -player.getVelocity().y <= fallBrake.updraftMaxFallSpeed;

  // 受け止め・上昇気流・一瞬の漏斗は合わせて1人1つ
  for (const id of [
    CYCLONE_FALL_BRAKE_EFFECT_ID,
    CYCLONE_UPDRAFT_EFFECT_ID,
    CYCLONE_FALL_BRAKE_FIZZLE_EFFECT_ID,
  ]) {
    HookshotSystem.endAfterEffect(player, id, "replaced");
  }
  if (updraft) {
    startCycloneUpdraft(player, origin, ctx);
    return;
  }
  if (fizzle) {
    HookshotSystem.startAfterEffect<CycloneFallBrakeFizzleState>(
      player,
      CYCLONE_FALL_BRAKE_FIZZLE_EFFECT_ID,
      { origin },
    );
  } else {
    HookshotSystem.startAfterEffect<CycloneFallBrakeState>(
      player,
      CYCLONE_FALL_BRAKE_EFFECT_ID,
      { origin, inside: false, insideTicks: 0 },
    );
  }
  ctx.startCooldown(player, CYCLONE_HOOKSHOT_ID, fallBrake.cooldownTicks);
  try {
    player.dimension.playSound(fallBrake.spawnSoundId, anchor);
  } catch {}
  debugFallBrakeStart(player, anchor.y, player.getVelocity().y, fizzle);
}

/**
 * 上昇気流で地面に着くまでの間、空中で続けて使ったかを見るための記録。
 * 上昇気流を使ったら記録し、一度地面を離れた後（armed）に地面に着いたら消す。
 * 記録が残ったまま空中で使ったら、続けて使ったとみなしてクールタイムを updraftChainCooldownTicks にする。
 */
const updraftAirChain = new Map<string, { player: Player; armed: boolean }>();
let updraftAirChainWatcher: number | undefined;

function watchUpdraftAirChain(): void {
  if (updraftAirChainWatcher !== undefined) return;
  updraftAirChainWatcher = system.runInterval(() => {
    for (const [id, entry] of updraftAirChain) {
      if (!entry.player.isValid) {
        updraftAirChain.delete(id);
      } else if (!entry.player.isOnGround) {
        entry.armed = true;
      } else if (entry.armed) {
        updraftAirChain.delete(id);
      }
    }
    if (updraftAirChain.size === 0 && updraftAirChainWatcher !== undefined) {
      system.clearRun(updraftAirChainWatcher);
      updraftAirChainWatcher = undefined;
    }
  }, 1);
}

/**
 * 真下の地面（足元から下へ maxDistance までのブロックの上面）の y。見つからなければ undefined。
 */
function findGroundYBelow(player: Player, maxDistance: number): number | undefined {
  const lift = 0.1;
  try {
    const hit = player.dimension.getBlockFromRay(
      {
        x: player.location.x,
        y: player.location.y + lift,
        z: player.location.z,
      },
      { x: 0, y: -1, z: 0 },
      {
        maxDistance: maxDistance + lift,
        includeLiquidBlocks: false,
        includePassableBlocks: false,
      },
    );
    if (!hit) return undefined;
    return hit.block.location.y + hit.faceLocation.y;
  } catch {
    return undefined;
  }
}

/**
 * 上昇気流を始めます（受け止めサイクロンを、止まっている・ゆっくり落ちているときに出した場合）。
 * - 上がる高さ: 今の高さ + updraftMinHeight と、真下の地面 + updraftGroundHeight の高い方。
 *   真下 updraftGroundHeight 以内に地面がなければ、今の高さ + updraftMinHeight。
 * - 発動した直後に落下距離をリセットする（上がりきれずに終わっても、それまでの落下は消える）。
 * - クールタイム: updraftCooldownTicks。地面に着かずに空中で続けて使ったときは updraftChainCooldownTicks。
 */
function startCycloneUpdraft(
  player: Player,
  origin: Vector3,
  ctx: HookshotContext,
): void {
  const { fallBrake } = cycloneHookshotConfig;
  const y = player.location.y;
  const groundY = findGroundYBelow(player, fallBrake.updraftGroundHeight);
  const targetY = Math.max(
    y + fallBrake.updraftMinHeight,
    groundY === undefined ? -Infinity : groundY + fallBrake.updraftGroundHeight,
  );
  HookshotSystem.startAfterEffect<CycloneUpdraftState>(
    player,
    CYCLONE_UPDRAFT_EFFECT_ID,
    { origin, targetY },
  );
  resetFallDistance(player);

  const chained = updraftAirChain.has(player.id) && !player.isOnGround;
  ctx.startCooldown(
    player,
    CYCLONE_HOOKSHOT_ID,
    chained ? fallBrake.updraftChainCooldownTicks : fallBrake.updraftCooldownTicks,
  );
  updraftAirChain.set(player.id, { player, armed: !player.isOnGround });
  watchUpdraftAirChain();

  try {
    player.dimension.playSound(fallBrake.updraftSoundId, player.location);
  } catch {}
}

/**
 * 高さ h（底からの高さ）での1tickあたりの減速量。
 * decelFadeHeight より上は decelPerTick、それ以下は1ブロックごとに 0 まで線形に弱める
 * （地面近くで止まって無傷、という受け止め方をできないようにする）。
 */
function decelAt(h: number): number {
  const { fallBrake } = cycloneHookshotConfig;
  if (h > fallBrake.decelFadeHeight) return fallBrake.decelPerTick;
  return (
    (fallBrake.decelPerTick * Math.floor(Math.max(0, h))) /
    fallBrake.decelFadeHeight
  );
}

/**
 * 受け止めサイクロンを1tick進めます。false を返すと終了します。
 * 減速は「真上にいる」とみなし、水平方向の距離は見ずに、底（アンカーの y）より上にいる間は毎tick
 * 下向きの速度を decelPerTick ずつ差し引く。下向きの速さが successSpeed を下回ったら成功し、
 * 落下ダメージの蓄積を 0 にしてサイクロンを解除する。
 * 減速しきる前に着地したら失敗（endOn.ground / water）。lifetimeTicks を過ぎたら消える（endOn.timeoutTicks）。
 */
function processCycloneFallBrake(
  player: Player,
  st: CycloneFallBrakeState,
): boolean {
  const { fallBrake } = cycloneHookshotConfig;

  const vel = player.getVelocity();
  const h = player.location.y - st.origin.y;
  // 水平方向の距離は見ず、高さだけで判定する（以前の仕様で真下に刺した時と同じ）
  const inside = h >= 0 && h <= fallBrake.height;

  if (inside && !st.inside) {
    try {
      player.playSound(fallBrake.enterSoundId);
    } catch {}
    debugFallBrakeEnter(player, { h, vy: vel.y });
  } else if (!inside && st.inside) {
    debugFallBrakeExit(player, { h, vy: vel.y });
  }
  st.inside = inside;

  if (inside) {
    st.insideTicks += 1;
    if (-vel.y <= fallBrake.successSpeed) {
      // 減速しきった: 落下ダメージの蓄積を 0 にしてサイクロンを解除する。
      // 着地までの保証はないので、高い所で止まるとそこから落ち直す分のダメージを受ける
      resetFallDistance(player);
      try {
        player.playSound(fallBrake.successSoundId);
      } catch {}
      debugFallBrakeSuccess(player, {
        h,
        vy: vel.y,
        insideTicks: st.insideTicks,
      });
      return false;
    }
    const decel = decelAt(h);
    if (decel > 0) {
      pendingFallBrakeDeltaY.set(player.id, Math.min(decel, -vel.y));
    }
  }

  return true;
}

/**
 * 上昇気流を1tick進めます。false を返すと終了します。
 * 目標の高さまで、updraftSpeed（加速は updraftAccel まで）でまっすぐ上げる。水平方向は触らない。
 * 上がりきったら放す（落下距離は発動した直後にリセット済み。頂点から落ちる分のダメージは受ける）。
 */
function processCycloneUpdraft(
  player: Player,
  st: CycloneUpdraftState,
): boolean {
  const { fallBrake } = cycloneHookshotConfig;
  const remaining = st.targetY - player.location.y;
  if (remaining <= fallBrake.updraftTolerance) return false;
  const vy = player.getVelocity().y;
  const desired = Math.min(fallBrake.updraftSpeed, remaining);
  const next =
    vy +
    Math.max(-fallBrake.updraftAccel, Math.min(fallBrake.updraftAccel, desired - vy));
  pendingUpdraftVelY.set(player.id, next);
  return true;
}

/** 上昇気流の漏斗：アンカーからプレイヤーの足元まで（受け止めと同じ形。減速が弱まる色分けはしない） */
function renderCycloneUpdraft(player: Player, st: CycloneUpdraftState): void {
  const { fallBrake } = cycloneHookshotConfig;
  const loc = player.location;
  const horizontalDist = Math.hypot(loc.x - st.origin.x, loc.z - st.origin.z);
  renderFallBrakeFunnel(
    player.dimension,
    st.origin,
    Math.min(loc.y - st.origin.y, fallBrake.height),
    Math.max(fallBrake.funnelTopRadius, horizontalDist),
    fallBrake.funnelBottomRadius,
    false,
  );
}

/**
 * 漏斗: 中心軸はアンカーを通る垂直線。上端はプレイヤーの高さ（height より上にいる間は height で待つ）で、
 * 半径はアンカーからの水平距離（通常使用と同じくプレイヤーが縁に乗る。真下に撃った場合はすぼめた半径）。
 * 底より下にいる間は描かない。
 */
function renderCycloneFallBrake(
  player: Player,
  st: CycloneFallBrakeState,
): void {
  const { fallBrake } = cycloneHookshotConfig;
  const loc = player.location;
  const horizontalDist = Math.hypot(loc.x - st.origin.x, loc.z - st.origin.z);
  renderFallBrakeFunnel(
    player.dimension,
    st.origin,
    Math.min(loc.y - st.origin.y, fallBrake.height),
    Math.max(fallBrake.funnelTopRadius, horizontalDist),
    fallBrake.funnelBottomRadius,
    true,
  );
}

/**
 * アンカーがプレイヤーと同じか高い場合: 減速はせず、起動したことだけ伝えるために、すぼめずに展開しきった
 * 平たい台風（通常時にアンカーを水平に撃った直後と同じ形）を fizzleTicks だけ出す。大きさは保ったまま。
 * 軸はアンカーを通る垂直線で、上端の半径は fizzleRadius で固定、底の半径は通常時と同じ目の半径。
 */
function renderCycloneFallBrakeFizzle(
  player: Player,
  st: CycloneFallBrakeFizzleState,
): void {
  const { fallBrake, physics } = cycloneHookshotConfig;
  const radius = fallBrake.fizzleRadius;
  const eyeRadius = Math.min(
    physics.eyeMaxRadius,
    Math.max(physics.eyeMinRadius, physics.eyeRatio * radius),
  );
  renderFallBrakeFunnel(
    player.dimension,
    st.origin,
    fallBrake.fizzleFunnelHeight,
    radius,
    Math.min(radius, eyeRadius),
    false,
  );
}

/** 減速の強さ（decelPerTick に対する割合）ごとの漏斗の色。段階ごとに一度だけ作って使い回す */
const funnelColorVarsCache = new Map<number, MolangVariableMap>();

/**
 * 減速の強さ（decelPerTick に対する割合 0〜1）に対応する漏斗の色を返します。
 * 1 で color（水色）、0 で fadeColor（白っぽい水色）。間は線形補間。
 */
function getFunnelColorVars(strength: number): MolangVariableMap {
  const key = Math.round(Math.max(0, Math.min(1, strength)) * 1000);
  const cached = funnelColorVarsCache.get(key);
  if (cached) return cached;
  const { color, fadeColor } = cycloneHookshotConfig.fallBrake;
  const k = key / 1000;
  const lerp = (faded: number, full: number) => faded + (full - faded) * k;
  const vars = new MolangVariableMap();
  vars.setFloat("variable.color_r", lerp(fadeColor.r, color.r));
  vars.setFloat("variable.color_g", lerp(fadeColor.g, color.g));
  vars.setFloat("variable.color_b", lerp(fadeColor.b, color.b));
  vars.setFloat("variable.color_a", lerp(fadeColor.a, color.a));
  funnelColorVarsCache.set(key, vars);
  return vars;
}

/**
 * 受け止めサイクロンの漏斗を、通常時と同じ螺旋とリングで描きます。
 * 中心軸は base を通る垂直線。底（base）から高さ height の上端まで、半径を bottomRadius から topRadius へ広げる。
 * 1周で上がる高さは funnelBlocksPerTurn と上端の半径の大きい方（細い漏斗は高さに比例して多く巻き、
 * 広い漏斗は通常時と同じくらいの巻き数にする）。1tick に回る量は通常時の漏斗と同じにする。
 * fadeLowerPart が true なら、各点の色をその高さでの減速の強さに合わせて水色から白っぽい水色へ近づける
 * （底から decelFadeHeight 以下で減速が弱まることを示す）。
 */
function renderFallBrakeFunnel(
  dim: Dimension,
  base: Vector3,
  height: number,
  topRadius: number,
  bottomRadius: number,
  fadeLowerPart: boolean,
): void {
  const { fallBrake, cycloneRender } = cycloneHookshotConfig;
  if (height <= 0 || topRadius <= 0) return;

  const fullVars = getFunnelColorVars(1);

  const turns = Math.max(
    cycloneRender.spiralTurns,
    height / Math.max(fallBrake.funnelBlocksPerTurn, topRadius),
  );
  // 1周あたりの点数: 通常時と同じく円周に比例させる（下限 funnelPointsPerTurn、上限 maxPointsPerTurn）
  const pointsPerTurn = Math.round(
    Math.max(
      fallBrake.funnelPointsPerTurn,
      Math.min(
        cycloneRender.maxPointsPerTurn,
        2 * Math.PI * topRadius * cycloneRender.pointsPerBlock,
      ),
    ),
  );
  const totalPoints = Math.max(
    1,
    Math.min(fallBrake.funnelMaxPoints, Math.round(turns * pointsPerTurn)),
  );
  // 通常時の漏斗（全長を funnelFlowSpeed で流れ、spiralTurns 周巻く）と同じ角速度になるよう、巻き数で割る
  const flowTurnsPerTick =
    cycloneRender.funnelFlowSpeed * cycloneRender.spiralTurns;
  const flow = ((system.currentTick * flowTurnsPerTick) / turns) % 1;

  for (let i = 0; i < totalPoints; i++) {
    // s: 0 = 上端（プレイヤーの高さ）、1 = 底（アンカー）。時間とともに s が増え、アンカーへ流れていく
    const s = (i / totalPoints + flow) % 1;
    const radius = topRadius + (bottomRadius - topRadius) * s;
    const phi = s * turns * 2 * Math.PI;
    const h = height * (1 - s);
    const vars = fadeLowerPart
      ? getFunnelColorVars(decelAt(h) / fallBrake.decelPerTick)
      : fullVars;
    try {
      dim.spawnParticle(
        cycloneRender.vortexParticleId,
        {
          x: base.x + Math.cos(phi) * radius,
          y: base.y + h,
          z: base.z + Math.sin(phi) * radius,
        },
        vars,
      );
    } catch {}
  }

  // リング: 上端
  const ringRadius = topRadius * cycloneRender.vortexTopFlare;
  const ringPhase = (system.currentTick * 0.35 * 0.5) % (2 * Math.PI);
  for (let i = 0; i < pointsPerTurn; i++) {
    const phi = (i / pointsPerTurn) * 2 * Math.PI + ringPhase;
    try {
      dim.spawnParticle(cycloneRender.columnTopParticleId, {
        x: base.x + Math.cos(phi) * ringRadius,
        y: base.y + height,
        z: base.z + Math.sin(phi) * ringRadius,
      });
    } catch {}
  }
}
