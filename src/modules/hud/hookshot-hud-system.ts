import { Vector3Utils } from "@minecraft/math";
import { Player, system, world } from "@minecraft/server";
import {
  getMainhandItem,
} from "../../lib/addon-utils";
import {
  PlayerStateManager,
} from "../../core";
import {
  getAntiGravityStrength,
  getAntiGravityWarpStatus,
  HookshotDefinition,
  HookshotState,
  HookshotSystem,
  PendingRaycastState,
  TICKS_PER_SECOND,
} from "../hookshot";
import { formatHookshotDistanceText } from "./formatters";
import { appendPoleStressHud, clearPoleStressHud } from "./pole-stress-hud";

const UI_ACTIVE_KEY = "hookshotUiActive";

/** 構え前プレビュー距離UIの最小レイキャスト距離 (blocks) */
const PREVIEW_MIN_RAYCAST_DISTANCE = 250;

/** 狙い先が validateTarget を満たさない（撃っても着弾しない）ときの表示の接頭辞 */
const PREVIEW_INVALID_PREFIX = "§c[着弾不可]§r ";

/**
 * フックショットのアクションバーHUD表示を独立して管理するシステム。
 * フックショット本体（HookshotSystem）の公開状態を読み取って表示のみを担当します。
 * 持ち物やフックの状態に関係なく続く効果（反重力の体の重力など）は、状態表示として末尾に付けます。
 */
export class HookshotHudSystem {
  private static isInitialized = false;
  private static statusProviders: Array<(player: Player) => string | null> = [];

  /**
   * アクションバー末尾に追加表示するステータスプロバイダを登録します。
   */
  public static registerStatusProvider(
    provider: (player: Player) => string | null,
  ): void {
    this.statusProviders.push(provider);
  }

  public static init(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    system.runInterval(() => {
      for (const player of world.getAllPlayers()) {
        this.updatePlayerHud(player);
      }
    });
  }

  private static updatePlayerHud(player: Player): void {
    const state = HookshotSystem.getActiveState(player);
    if (!state) {
      clearPoleStressHud(player);
      // 格納アニメーション中は距離を表示しない
      if (HookshotSystem.isRetracting(player)) {
        this.clearDistanceUiIfActive(player);
        return;
      }
      const pending = HookshotSystem.getPendingRaycast(player);
      if (pending) {
        this.updatePendingRaycastUi(player, pending);
        return;
      }
      this.updatePreviewDistanceUi(player);
      return;
    }

    if (player.dimension.id !== state.anchor.dimensionId) {
      this.clearDistanceUiIfActive(player);
      return;
    }

    const def = HookshotSystem.getDefinitionById(state.hookshotId);
    if (!def) {
      this.clearDistanceUiIfActive(player);
      return;
    }

    this.updateDistanceUi(player, state, def);
  }

  /** 持ち物やフックの状態に関係なく続く効果の表示（なければ null） */
  private static getStatusText(player: Player): string | null {
    const parts: string[] = [];

    const strength = getAntiGravityStrength(player);
    if (strength !== null) {
      const gravityText = `§d重力 ${Math.round(strength * 100)}%§r`;
      // ワープまでの速さ（しきい値に対する割合）。予告を超えたら赤で示す
      const warp = getAntiGravityWarpStatus(player);
      if (!warp) {
        parts.push(gravityText);
      } else {
        const color = warp.warning ? "§c" : "§7";
        parts.push(`${gravityText} / ${color}速度 ${Math.round(warp.ratio * 100)}%§r`);
      }
    }

    for (const provider of this.statusProviders) {
      const status = provider(player);
      if (status) {
        parts.push(status);
      }
    }

    return parts.length > 0 ? parts.join(" | ") : null;
  }

  /** アクションバーに表示します（状態表示があれば末尾に付ける） */
  private static showActionBar(player: Player, text: string): void {
    const status = this.getStatusText(player);
    try {
      player.onScreenDisplay.setActionBar(
        status ? `${text} | ${status}` : text,
      );
      PlayerStateManager.set(player.id, UI_ACTIVE_KEY, true);
    } catch {
      // プレイヤー切断時などのエラー抑止
    }
  }

  private static updatePendingRaycastUi(
    player: Player,
    pending: PendingRaycastState,
  ): void {
    const def = HookshotSystem.getDefinitionById(pending.hookshotId);
    if (!def) {
      this.clearDistanceUiIfActive(player);
      return;
    }

    this.showActionBar(
      player,
      `[探索中] ${def.maxDistance.toFixed(1)}m (${pending.remainingTicks}t)`,
    );
  }

  private static updatePreviewDistanceUi(player: Player): void {
    const mainhandItem = getMainhandItem(player);
    if (!mainhandItem) {
      this.clearDistanceUiIfActive(player);
      return;
    }

    const def = HookshotSystem.getDefinitionByItem(mainhandItem.typeId);
    if (!def) {
      this.clearDistanceUiIfActive(player);
      return;
    }

    const maxDistance = def.maxDistance;
    const raycastDistance = Math.max(maxDistance, PREVIEW_MIN_RAYCAST_DISTANCE);

    // 発射と同じ判定（anchorMode・validateTarget・previewAnchor）で狙い先を求める
    const preview = HookshotSystem.findPreviewAnchor(
      player,
      def,
      raycastDistance,
    );

    if (!preview) {
      this.clearDistanceUiIfActive(player);
      return;
    }

    const distance = Vector3Utils.distance(
      player.getHeadLocation(),
      preview.anchor,
    );
    const prefix = preview.valid ? "" : PREVIEW_INVALID_PREFIX;
    this.showActionBar(
      player,
      `${prefix}${distance.toFixed(1)}m / ${maxDistance.toFixed(1)}m`,
    );
  }

  private static updateDistanceUi(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
  ): void {
    if (!HookshotSystem.isStateAnchored(state)) {
      const baseText = `[構え] ${state.currentLength.toFixed(1)}m / ${def.maxDistance.toFixed(1)}m`;
      this.showActionBar(player, appendPoleStressHud(player, def, state, baseText));
      return;
    }
    const distance = Vector3Utils.distance(player.location, state.anchor);
    const speed = Vector3Utils.magnitude(player.getVelocity());
    const baseText = appendPoleStressHud(
      player,
      def,
      state,
      formatHookshotDistanceText(player, def, state, distance),
    );
    this.showActionBar(
      player,
      `${baseText} | ${speed.toFixed(2)} b/t (${(speed * TICKS_PER_SECOND).toFixed(1)} m/s)`,
    );
  }

  /**
   * 距離の表示を消します。状態表示があれば、それだけを表示します。
   */
  private static clearDistanceUiIfActive(player: Player): void {
    const status = this.getStatusText(player);
    if (status) {
      try {
        player.onScreenDisplay.setActionBar(status);
        PlayerStateManager.set(player.id, UI_ACTIVE_KEY, true);
      } catch {}
      return;
    }

    const isActive = PlayerStateManager.get<boolean>(
      player.id,
      UI_ACTIVE_KEY,
      false,
    );
    if (!isActive) return;

    PlayerStateManager.delete(player.id, UI_ACTIVE_KEY);
    try {
      player.onScreenDisplay.setActionBar("");
    } catch {}
  }
}
