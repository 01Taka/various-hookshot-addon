import { Player, Vector3 } from "@minecraft/server";
import {
  DEFAULT_TEMPORARY_LEVITATION_TICKS,
  readPlayerMedium,
  TemporaryLevitationManager,
} from "../../../../lib/addon-utils";
import { HoldController } from "../../../../lib/addon-utils/physics-legacy";
import { PLAYER_CHEST_HEIGHT_OFFSET } from "../../constants";
import { MAGNET_CENTER_CONTACT_ERROR } from "./config";
import { calculateMagnetFixedStickLocation } from "./math";
import { copyVector, magnetStickProbe } from "./stick-probe";

/**
 * マグネットの吸着を、点保持（HoldController）で行う処理。
 *
 * - center（既定）：胸の高さ（足元 + PLAYER_CHEST_HEIGHT_OFFSET）をブロックの中心に合わせる点を目標にして、
 *   HoldController で保持する（最初の tick に brake）。目標がブロックの中にあるので、面に垂直な軸は
 *   位置の誤差に比例した速さで面へ押し続け、どの面でも自然に押し付けになる（床も含む）。
 *   面に当たって届かない軸は contactError（MAGNET_CENTER_CONTACT_ERROR）で見つけ、古い読み取りの判定と
 *   予測から外す。くっついた面の向きには減速しない（keepToward。床も含む）ので、面にぶつかった後に
 *   弾き返されない。
 * 比べるための別の方式（今までの legacy）は physics-debug にあり、stick-strategy.ts から差し替える。
 *
 * 計測（magstick・magsettle・MagTrace）は physics-debug にあり、stick-probe.ts の magnetStickProbe で
 * 値を受け取る。ここは計測のことを知らない。
 *
 * 以前あった hold（目標を面の手前に置く点保持）と天井の押し付けは、center のほうが天井で揺れが小さく、
 * 横の壁では同じだったので削除した（note/docs/hold-control/log.md）。
 */

export interface MagnetStickOptions {
  /** 吸着中に浮遊 I（amplifier 0）を付与するか（既定 false。接地中は付与しない） */
  levitation?: boolean;
  /** 浮遊 I の持続時間（tick、既定 6） */
  levitationTicks?: number;
}

interface MagnetStickSession {
  /** HoldController に渡す目標（ブロックの中） */
  controlTarget: Vector3;
  controller: HoldController;
  /** 次の update で brake を使うか（くっついた最初の tick） */
  brakeNext: boolean;
  /** 減速しない向き（くっついた面の向き） */
  keepToward: Vector3;
  levitation: boolean;
  levitationTicks: number;
}

const sessions = new Map<string, MagnetStickSession>();
const stickLevitation = new TemporaryLevitationManager();

/**
 * center の目標：胸の高さをブロックの中心に合わせる点（ブロックの中にあり、届かない）。
 */
export function calculateMagnetCenterTarget(anchor: Vector3): Vector3 {
  return {
    x: anchor.x,
    y: anchor.y - PLAYER_CHEST_HEIGHT_OFFSET,
    z: anchor.z,
  };
}

/**
 * center の吸着を始めます（くっついた tick に呼ぶ）。今までの固定位置（面に触れる位置）を返します
 * （吸着をやめる判定に使う）。
 */
export function startMagnetStick(
  player: Player,
  anchor: Vector3,
  contactDir: Vector3,
  options: MagnetStickOptions = {},
): Vector3 {
  sessions.set(player.id, {
    controlTarget: calculateMagnetCenterTarget(anchor),
    controller: new HoldController(),
    brakeNext: true,
    // 床も含めて、面へ向かう速度は打ち消さない（地面が止める）。床で打ち消すと、着地の tick に読めた
    // 下向きの速度（−0.42 など）の分だけ浮き上がり、空中の摩擦になって横の速度も残った
    keepToward: { ...contactDir },
    levitation: options.levitation ?? false,
    levitationTicks: options.levitationTicks ?? DEFAULT_TEMPORARY_LEVITATION_TICKS,
  });
  return calculateMagnetFixedStickLocation(anchor, contactDir);
}

/**
 * center の吸着中に毎 tick 呼び、加えるインパルスを返します。
 */
export function updateMagnetHold(player: Player): Vector3 {
  const session = sessions.get(player.id);
  if (!session) return { x: 0, y: 0, z: 0 };
  const location = player.location;
  const velocity = player.getVelocity();
  const onGround = player.isOnGround;
  if (session.levitation && !onGround) {
    stickLevitation.apply(player, { durationTicks: session.levitationTicks });
  } else {
    stickLevitation.clear(player);
  }
  const result = session.controller.update({
    position: location,
    velocity,
    target: session.controlTarget,
    medium: readPlayerMedium(player),
    onGround,
    brake: session.brakeNext,
    keepToward: session.keepToward,
    contactError: MAGNET_CENTER_CONTACT_ERROR,
  });
  session.brakeNext = false;
  if (magnetStickProbe.active) {
    magnetStickProbe.emit({
      kind: "sample",
      player,
      location: copyVector(location),
      velocity: copyVector(velocity),
      onGround,
      hold: {
        impulse: copyVector(result.impulse),
        predicted: result.predicted,
        guarded: result.guarded,
        contact: result.contact,
      },
    });
  }
  return result.impulse;
}

/** 吸着を終えます（center の保持をやめる） */
export function endMagnetStick(player: Player): void {
  stickLevitation.clear(player);
  sessions.delete(player.id);
}
