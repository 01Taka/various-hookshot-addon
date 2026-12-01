import {
  Dimension,
  MolangVariableMap,
  Player,
  system,
  Vector3,
} from "@minecraft/server";
import { PlayerStateManager } from "../../../../lib/addon-utils";
import { cycloneHookshotConfig } from "./config";
import { CycloneFallBrakeState } from "./type";
import {
  debugFallBrakeEnter,
  debugFallBrakeExit,
  debugFallBrakeExpired,
  debugFallBrakeGrounded,
  debugFallBrakeStart,
  debugFallBrakeSuccess,
} from "./fall-brake-debug";

const CYCLONE_FALL_BRAKE_KEY = "cycloneHookshotFallBrake";

function getFallBrake(player: Player): CycloneFallBrakeState | null {
  return PlayerStateManager.get<CycloneFallBrakeState | null>(
    player.id,
    CYCLONE_FALL_BRAKE_KEY,
    null,
  );
}

/** 受け止めサイクロンを破棄します（死亡時の後片付け用） */
export function clearCycloneFallBrake(player: Player): void {
  PlayerStateManager.delete(player.id, CYCLONE_FALL_BRAKE_KEY);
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
  PlayerStateManager.set(player.id, CYCLONE_FALL_BRAKE_KEY, {
    dimensionId: player.dimension.id,
    origin: { x: origin.x, y: origin.y, z: origin.z },
    ticks: 0,
    inside: false,
    insideTicks: 0,
  } satisfies CycloneFallBrakeState);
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

/** 低速落下を1tick与え、落下ダメージの蓄積を 0 にする */
function addSlowFalling(player: Player): void {
  try {
    player.addEffect("slow_falling", 1, {
      amplifier: 0,
      showParticles: false,
    });
  } catch {}
}

/**
 * 受け止めサイクロンを1tick進めます。
 * 中にいる間は毎tick下向きの速度を decelPerTick ずつ差し引く。下向きの速さが successSpeed を
 * 下回ったら成功し、低速落下を1tick与えて（落下ダメージの蓄積を 0 にして）サイクロンを解除する。
 * 減速しきる前に着地したら失敗。lifetimeTicks を過ぎたら消える。
 */
export function processCycloneFallBrake(player: Player): void {
  const st = getFallBrake(player);
  if (!st) return;
  const { fallBrake } = cycloneHookshotConfig;

  if (player.dimension.id !== st.dimensionId) {
    PlayerStateManager.delete(player.id, CYCLONE_FALL_BRAKE_KEY);
    return;
  }
  st.ticks += 1;

  if (st.ticks > fallBrake.lifetimeTicks) {
    PlayerStateManager.delete(player.id, CYCLONE_FALL_BRAKE_KEY);
    debugFallBrakeExpired(player, st.origin.y);
    return;
  }

  const vel = player.getVelocity();
  const loc = player.location;
  const h = loc.y - st.origin.y;
  const r = Math.hypot(loc.x - st.origin.x, loc.z - st.origin.z);
  const coneR = coneRadiusAt(h);
  const inside = h >= 0 && h <= fallBrake.height && r <= coneR;

  if (player.isOnGround || player.isInWater) {
    PlayerStateManager.delete(player.id, CYCLONE_FALL_BRAKE_KEY);
    debugFallBrakeGrounded(player, st.origin.y, st.insideTicks);
    return;
  }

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
      PlayerStateManager.delete(player.id, CYCLONE_FALL_BRAKE_KEY);
      addSlowFalling(player);
      try {
        player.playSound(fallBrake.successSoundId);
      } catch {}
      debugFallBrakeSuccess(player, { h, vy: vel.y, insideTicks: st.insideTicks });
      return;
    }
    const decel = decelAt(h);
    if (decel > 0) {
      try {
        player.applyImpulse({ x: 0, y: Math.min(decel, -vel.y), z: 0 });
      } catch {}
    }
  }

  renderFallBrake(player.dimension, st.origin);
  PlayerStateManager.set(player.id, CYCLONE_FALL_BRAKE_KEY, st);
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
