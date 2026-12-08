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
import { renderTiltedCycloneVortex } from "./runtime";
import {
  CYCLONE_HOOKSHOT_ID,
  CycloneFallBrakeFizzleState,
  CycloneFallBrakeState,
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
  HookshotSystem.registerAfterEffect<CycloneFallBrakeFizzleState>({
    id: CYCLONE_FALL_BRAKE_FIZZLE_EFFECT_ID,
    hookshotId: CYCLONE_HOOKSHOT_ID,
    onTick: (player, st) => processCycloneFallBrakeFizzle(player, st),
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

/** 刺した瞬間の下向き速度が、立ち上げずに強制解除する速さを超えているか */
export function isFallingTooFastToCatch(velocity: Vector3): boolean {
  return velocity.y < -cycloneHookshotConfig.fallBrake.fallCatchSpeed;
}

/**
 * 落下速度超過で強制解除した時に呼び、受け止めサイクロンを発生させてアイテムにクールタイムを課します。
 * どこに刺しても起動し、底の高さは一律でアンカーの y とする。アンカーがプレイヤーと同じか高い場合は
 * 減速できる高さがないので、エフェクトだけ一瞬出して消す（クールタイムはどちらでも付く）。
 * サイクロンはプレイヤーごとに1つで、新しく出すと前のものは消えます。
 */
export interface CycloneFizzleVortexInit {
  axisNormal: Vector3;
  radialDir: Vector3;
  tangentDir: Vector3;
  topRadius: number;
  bottomRadius: number;
  axialDist: number;
  ringHeight: number;
}

export function startCycloneFallBrake(
  player: Player,
  anchor: Vector3,
  ctx: HookshotContext,
  fizzleVortex: CycloneFizzleVortexInit,
): void {
  const { fallBrake } = cycloneHookshotConfig;
  const origin = { x: anchor.x, y: anchor.y, z: anchor.z };
  const fizzle = player.location.y <= anchor.y;

  // 受け止めと一瞬の漏斗は合わせて1人1つ
  HookshotSystem.endAfterEffect(
    player,
    fizzle ? CYCLONE_FALL_BRAKE_EFFECT_ID : CYCLONE_FALL_BRAKE_FIZZLE_EFFECT_ID,
    "replaced",
  );
  if (fizzle) {
    HookshotSystem.startAfterEffect<CycloneFallBrakeFizzleState>(
      player,
      CYCLONE_FALL_BRAKE_FIZZLE_EFFECT_ID,
      {
        origin,
        ...fizzleVortex,
        decelTicksElapsed: 0,
      },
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
 * 上方向に刺して強制解除されたときの演出用減速：
 * fizzleDecelTicks かけて下向き速度 vel.y を fizzleDecelRatio (90%) 減速させ、
 * その後は自然落下に戻す（落下ダメージはリセットしない）。
 */
function processCycloneFallBrakeFizzle(
  player: Player,
  st: CycloneFallBrakeFizzleState,
): boolean {
  const { fallBrake } = cycloneHookshotConfig;
  if (st.decelTicksElapsed >= fallBrake.fizzleDecelTicks) {
    return true;
  }
  st.decelTicksElapsed += 1;

  const vel = player.getVelocity();
  if (vel.y < 0 && fallBrake.fizzleDecelTicks > 0) {
    const keepRatio = Math.pow(
      Math.max(0, 1 - fallBrake.fizzleDecelRatio),
      1 / fallBrake.fizzleDecelTicks,
    );
    const decelY = -vel.y * (1 - keepRatio);
    if (decelY > 0) {
      pendingFallBrakeDeltaY.set(player.id, decelY);
    }
  }
  return true;
}

/**
 * アンカーがプレイヤーと同じか高い場合: 通常接続と同様にプレイヤーに向けて傾けた軸で渦を描画し、
 * 通常接続を試みたが速度超過で失敗したように見せる。
 */
function renderCycloneFallBrakeFizzle(
  player: Player,
  st: CycloneFallBrakeFizzleState,
): void {
  renderTiltedCycloneVortex(player.dimension, {
    origin: st.origin,
    axisNormal: st.axisNormal,
    radialDir: st.radialDir,
    tangentDir: st.tangentDir,
    topRadius: st.topRadius,
    bottomRadius: st.bottomRadius,
    funnelTop: st.axialDist,
    ringHeight: st.ringHeight,
    limitRatio: 0.4,
  });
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
