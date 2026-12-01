import {
  Dimension,
  MolangVariableMap,
  Player,
  system,
  Vector3,
} from "@minecraft/server";
import { resetFallDistance } from "../../../../lib/addon-utils";
import { HookshotSystem } from "../../hookshot-system";
import { AfterEffectEndReason } from "../../types";
import { cycloneHookshotConfig } from "./config";
import { CYCLONE_HOOKSHOT_ID, CycloneFallBrakeState } from "./type";
import {
  debugFallBrakeEnter,
  debugFallBrakeExit,
  debugFallBrakeExpired,
  debugFallBrakeGrounded,
  debugFallBrakeStart,
  debugFallBrakeSuccess,
} from "./fall-brake-debug";

/** 受け止めサイクロンの余韻エフェクトID */
export const CYCLONE_FALL_BRAKE_EFFECT_ID = "cyclone.fallBrake";

/**
 * 受け止めサイクロンを余韻エフェクトとして登録します。
 * 1人1つで、新しく出すと前のものは置き換わる。着地・水中・ディメンション移動・時間切れで消える。
 */
export function registerCycloneFallBrakeEffect(): void {
  HookshotSystem.registerAfterEffect<CycloneFallBrakeState>({
    id: CYCLONE_FALL_BRAKE_EFFECT_ID,
    hookshotId: CYCLONE_HOOKSHOT_ID,
    onTick: (player, st) => processCycloneFallBrake(player, st),
    render: (player, st) => renderFallBrake(player.dimension, st.origin),
    onEnd: (player, st, reason) => onCycloneFallBrakeEnd(player, st, reason),
    endOn: {
      ground: true,
      water: true,
      dimension: true,
      timeoutTicks: cycloneHookshotConfig.fallBrake.lifetimeTicks,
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

/** 強制解除のクールタイム中か */
export function isCycloneOnCooldown(player: Player): boolean {
  try {
    return (
      player.getItemCooldown(
        cycloneHookshotConfig.fallBrake.cooldownCategory,
      ) > 0
    );
  } catch {
    return false;
  }
}

/**
 * 落下速度超過で強制解除した時に呼び、着弾点に受け止めサイクロンを発生させてアイテムにクールタイムを課します。
 * サイクロンはプレイヤーごとに1つで、新しく出すと前のものは消えます。
 */
export function startCycloneFallBrake(player: Player, origin: Vector3): void {
  const { fallBrake } = cycloneHookshotConfig;
  HookshotSystem.startAfterEffect<CycloneFallBrakeState>(
    player,
    CYCLONE_FALL_BRAKE_EFFECT_ID,
    {
      origin: { x: origin.x, y: origin.y, z: origin.z },
      inside: false,
      insideTicks: 0,
    },
  );
  try {
    player.startItemCooldown(
      fallBrake.cooldownCategory,
      fallBrake.cooldownTicks,
    );
  } catch {}
  try {
    player.dimension.playSound(fallBrake.spawnSoundId, origin);
  } catch {}
  debugFallBrakeStart(player, origin.y, player.getVelocity().y);
}

/** 高さ h（底からの高さ）での逆円錐の半径 */
function coneRadiusAt(h: number): number {
  const { fallBrake } = cycloneHookshotConfig;
  const k = Math.max(0, Math.min(1, h / fallBrake.height));
  return (
    fallBrake.bottomRadius + (fallBrake.topRadius - fallBrake.bottomRadius) * k
  );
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
 * 中にいる間は毎tick下向きの速度を decelPerTick ずつ差し引く。下向きの速さが successSpeed を
 * 下回ったら成功し、低速落下を1tick与えて（落下ダメージの蓄積を 0 にして）サイクロンを解除する。
 * 減速しきる前に着地したら失敗（endOn.ground / water）。lifetimeTicks を過ぎたら消える（endOn.timeoutTicks）。
 */
function processCycloneFallBrake(
  player: Player,
  st: CycloneFallBrakeState,
): boolean {
  const { fallBrake } = cycloneHookshotConfig;

  const vel = player.getVelocity();
  const loc = player.location;
  const h = loc.y - st.origin.y;
  const r = Math.hypot(loc.x - st.origin.x, loc.z - st.origin.z);
  const coneR = coneRadiusAt(h);
  const inside = h >= 0 && h <= fallBrake.height && r <= coneR;

  if (inside && !st.inside) {
    try {
      player.playSound(fallBrake.enterSoundId);
    } catch {}
    debugFallBrakeEnter(player, { h, r, coneR, vy: vel.y });
  } else if (!inside && st.inside) {
    debugFallBrakeExit(player, { h, r, coneR, vy: vel.y });
  }
  st.inside = inside;

  if (inside) {
    st.insideTicks += 1;
    if (-vel.y <= fallBrake.successSpeed) {
      // 減速しきった: 低速落下で落下ダメージの蓄積を 0 にしてサイクロンを解除する。
      // 着地までの保証はないので、高い所で止まるとそこから落ち直す分のダメージを受ける
      resetFallDistance(player);
      try {
        player.playSound(fallBrake.successSoundId);
      } catch {}
      debugFallBrakeSuccess(player, { h, vy: vel.y, insideTicks: st.insideTicks });
      return false;
    }
    const decel = decelAt(h);
    if (decel > 0) {
      try {
        player.applyImpulse({ x: 0, y: Math.min(decel, -vel.y), z: 0 });
      } catch {}
    }
  }

  return true;
}

/** 逆円錐を、高さ方向に等間隔の回転する輪で描きます（点数は半径に比例） */
function renderFallBrake(dim: Dimension, origin: Vector3): void {
  const { fallBrake } = cycloneHookshotConfig;
  const vars = new MolangVariableMap();
  vars.setFloat("variable.color_r", fallBrake.color.r);
  vars.setFloat("variable.color_g", fallBrake.color.g);
  vars.setFloat("variable.color_b", fallBrake.color.b);
  vars.setFloat("variable.color_a", fallBrake.color.a);

  const spin = system.currentTick * fallBrake.renderSpinSpeed;
  for (let k = 0; k <= fallBrake.renderLevels; k++) {
    const h = (fallBrake.height * k) / fallBrake.renderLevels;
    const radius = coneRadiusAt(h);
    const points = Math.max(
      3,
      Math.round(fallBrake.renderTopPoints * (radius / fallBrake.topRadius)),
    );
    // 段ごとに位相をずらして、螺旋状に見せる
    const offset = spin + k * 0.6;
    for (let i = 0; i < points; i++) {
      const phi = (i / points) * 2 * Math.PI + offset;
      try {
        dim.spawnParticle(
          fallBrake.particleId,
          {
            x: origin.x + Math.cos(phi) * radius,
            y: origin.y + h,
            z: origin.z + Math.sin(phi) * radius,
          },
          vars,
        );
      } catch {}
    }
  }
}
