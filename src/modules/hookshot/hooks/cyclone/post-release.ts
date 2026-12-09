import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import { AeroVestSystem } from "../../../sub-items/aero-vest";
import { EPSILON } from "../../constants";
import { HookshotSystem } from "../../hookshot-system";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import { registerVanillaElytraCheck } from "../../system/glide-boost";
import { HookshotContext, UnhookOptions, UnhookReason } from "../../types";
import { cycloneHookshotConfig } from "./config";
import { registerCycloneFallBrakeEffect } from "./fall-brake";
import { initFallBrakeDebug } from "./fall-brake-debug";
import { evaluateCycloneFrame, stepCycloneLaunch } from "./math";
import {
  CYCLONE_HOOKSHOT_ID,
  CycloneHookshotState,
  CycloneLaunchState,
  CyclonePostReleaseState,
} from "./type";

const VANILLA_AIR_DRAG_XZ = 0.91;

export interface PendingCycloneTarget {
  axes: "xyz" | "xz";
  target: Vector3;
}

const pendingCycloneTargets = new Map<string, PendingCycloneTarget>();

export function consumePendingCycloneTarget(playerId: string): PendingCycloneTarget | null {
  const entry = pendingCycloneTargets.get(playerId) ?? null;
  if (entry) pendingCycloneTargets.delete(playerId);
  return entry;
}

/** 大砲の発射後の効果の余韻エフェクトID */
export const CYCLONE_LAUNCH_EFFECT_ID = "cyclone.launch";
/** 手動解除後の「風の余韻」の余韻エフェクトID */
export const CYCLONE_SLING_EFFECT_ID = "cyclone.sling";

/** 発射直後、着地判定を行わない猶予（更新回数。地面近くで発射しても即終了しないように） */
const LAUNCH_GROUND_ARM_TICKS = 2;

/**
 * 大砲の発射後の効果を開始します（フックショットとしては解除済みとして扱う）。
 */
export function startCycloneLaunch(
  player: Player,
  launch: CycloneLaunchState,
): void {
  HookshotSystem.endAfterEffect(player, CYCLONE_SLING_EFFECT_ID);
  HookshotSystem.startAfterEffect(player, CYCLONE_LAUNCH_EFFECT_ID, launch);
}

/**
 * 発射後の効果を1tick進めます。false を返すと終了します。
 * - フェーズ1: 目による回転と法線方向の速度を維持。この間はフックショットを撃てない（blocksUse）。
 * - フェーズ2・3: 重力、続いて空気抵抗を元へ戻す。フックショットを撃てるが、撃ったら即終了する（endOn.newHook）。
 */
function processCycloneLaunch(
  player: Player,
  launch: CycloneLaunchState,
): boolean {
  const vestRetention =
    AeroVestSystem.getEquippedVestInfo(player)?.options.retentionXZ;
  const result = stepCycloneLaunch(
    launch,
    player.location,
    player.getVelocity(),
    vestRetention ?? VANILLA_AIR_DRAG_XZ,
    cycloneHookshotConfig.physics,
  );
  if (result.ended) return false;
  if (result.target) {
    pendingCycloneTargets.set(player.id, { axes: "xyz", target: result.target });
  }
  return true;
}

/**
 * 風の余韻を1tick進めます。残りtickが 0 なら false を返して終了します。
 * 余韻は線形に弱まり、最後はバニラ（またはエアロベスト）の空気抵抗へ戻る。
 */
function processCycloneSling(
  player: Player,
  post: CyclonePostReleaseState,
): boolean {
  if (post.remainingTicks <= 0) return false;

  const vestRetention =
    AeroVestSystem.getEquippedVestInfo(player)?.options.retentionXZ;
  const minRetention = Math.max(
    VANILLA_AIR_DRAG_XZ,
    vestRetention ?? VANILLA_AIR_DRAG_XZ,
  );
  const startRetention = Math.max(minRetention, post.initialRetentionXZ);
  const t = post.remainingTicks / Math.max(1, post.totalTicks);
  const targetRetention = minRetention + (startRetention - minRetention) * t;

  if (targetRetention > VANILLA_AIR_DRAG_XZ + EPSILON) {
    const vel = player.getVelocity();
    pendingCycloneTargets.set(player.id, {
      axes: "xz",
      target: {
        x: vel.x * targetRetention,
        y: vel.y,
        z: vel.z * targetRetention,
      },
    });
  }

  post.remainingTicks -= 1;
  return true;
}

let isCycloneTrackingInitialized = false;

/**
 * cyclone の余韻エフェクト（大砲の発射後の効果・風の余韻・受け止めサイクロン）を登録します。
 */
export function initCycloneHookshotTracking(): void {
  if (isCycloneTrackingInitialized) return;
  isCycloneTrackingInitialized = true;
  registerVanillaElytraCheck(CYCLONE_HOOKSHOT_ID, (player) => {
    const raw = getActiveState(player);
    return !(
      raw &&
      raw.hookshotId === CYCLONE_HOOKSHOT_ID &&
      isStateAnchored(raw) &&
      player.dimension.id === raw.anchor.dimensionId
    );
  });

  initFallBrakeDebug();

  HookshotSystem.registerAfterEffect<CycloneLaunchState>({
    id: CYCLONE_LAUNCH_EFFECT_ID,
    hookshotId: CYCLONE_HOOKSHOT_ID,
    onTick: (player, launch) => processCycloneLaunch(player, launch),
    endOn: {
      ground: { armTicks: LAUNCH_GROUND_ARM_TICKS },
      water: true,
      climbing: true,
      gliding: true,
      flying: true,
      dimension: true,
      newHook: (launch) => launch.phase !== 1,
    },
    blocksUse: (_player, launch) => launch.phase === 1,
    suppressesInertia: true,
  });

  HookshotSystem.registerAfterEffect<CyclonePostReleaseState>({
    id: CYCLONE_SLING_EFFECT_ID,
    hookshotId: CYCLONE_HOOKSHOT_ID,
    onTick: (player, post) => processCycloneSling(player, post),
    endOn: {
      ground: true,
      water: true,
      climbing: true,
      gliding: true,
      flying: true,
      newHook: true,
    },
    suppressesInertia: (_player, post) => post.remainingTicks > 0,
  });

  registerCycloneFallBrakeEffect();
}

/**
 * 解除直前に呼ばれ、旋回フェーズ中の手動解除（アイテム再使用・バーストチャージ）かつ十分な旋回速度があれば
 * 旋回速度に比例した「風の余韻」を付与します（接線スリング）。
 * 手動解除（HookshotSystem.isManualRelease）以外（遠心力による飛び出し・風柱離脱・支点破壊・
 * 持ち替えなど）では付与しません。
 */
export function onCycloneBeforeDetach(
  player: Player,
  state: CycloneHookshotState,
  options: UnhookOptions & { reason: UnhookReason },
  ctx: HookshotContext,
): void {
  const { physics, sounds } = cycloneHookshotConfig;
  // 待機中（範囲外に置いた）の回収は、回っていないので余韻もない
  if (state.dormant) return;
  if (!HookshotSystem.isManualRelease(options.reason)) return;
  if (player.dimension.id !== state.anchor.dimensionId) return;
  // 大砲フェーズの手動解除は法線方向の勢いのまま飛ぶだけ（余韻なし）
  if (state.phase !== "swirl") return;

  const frame = evaluateCycloneFrame(
    player.location,
    state.anchor,
    state.axisNormal,
    state.spinSign,
    state.lastPerpDir,
  );
  const swirl = Math.abs(
    Vector3Utils.dot(player.getVelocity(), frame.tangentDir),
  );
  const ratio = Math.min(1, swirl / physics.slingRefSpeed);
  if (ratio < physics.slingMinSwirlRatio) return;

  const strength =
    (ratio - physics.slingMinSwirlRatio) /
    Math.max(EPSILON, 1 - physics.slingMinSwirlRatio);
  const totalTicks = Math.round(
    physics.slingMinTicks +
      (physics.slingMaxTicks - physics.slingMinTicks) * strength,
  );
  const initialRetentionXZ =
    VANILLA_AIR_DRAG_XZ +
    (physics.slingMaxRetentionXZ - VANILLA_AIR_DRAG_XZ) * strength;

  HookshotSystem.startAfterEffect<CyclonePostReleaseState>(
    player,
    CYCLONE_SLING_EFFECT_ID,
    {
      remainingTicks: totalTicks,
      totalTicks,
      initialRetentionXZ,
    },
  );

  // 5.1: 余韻の強さを音の高さで知らせる
  ctx.playSound(player, sounds.slingReleaseSoundId, 0.8 + strength * 0.6);
}
