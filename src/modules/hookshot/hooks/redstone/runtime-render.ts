import { Vector3Utils } from "@minecraft/math";
import { Dimension, Player, Vector3 } from "@minecraft/server";
import { LineRenderer } from "../../../render";
import { EPSILON } from "../../constants";
import { slicePolylineByDistance } from "./math";
import { RedstoneHookshotDefinition, RedstoneHookshotState } from "./type";

/**
 * 折れ線に沿って等間隔にパーティクルを描画します。
 */
function renderPolylineParticles(
  dimension: Dimension,
  points: Vector3[],
  particleId: string,
  stepDistance: number,
): void {
  if (points.length < 2) return;

  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    const diff = Vector3Utils.subtract(end, start);
    const len = Vector3Utils.magnitude(diff);
    if (len <= EPSILON) continue;

    const dir = Vector3Utils.scale(diff, 1 / len);
    const steps = Math.max(1, Math.ceil(len / stepDistance));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const pos = Vector3Utils.add(start, Vector3Utils.scale(dir, len * t));
      try {
        dimension.spawnParticle(particleId, pos);
      } catch {
        // チャンク未ロード時などのパーティクルエラー抑止
      }
    }
  }
}

/**
 * レッドストーン跳弾フックの折れ線導線・通電ハイライトを描画します。
 */
export function renderRedstoneHookshot(
  player: Player,
  state: RedstoneHookshotState,
  def: Omit<RedstoneHookshotDefinition, "calculateImpulse">,
): void {
  const baseStyle =
    state.phase === "flying" ? def.flyingWireStyle : def.wireStyle;

  const visualWaypoints =
    state.phase === "flying"
      ? slicePolylineByDistance(state.waypoints, 0, state.displayLength)
      : state.visualTip
        ? [...state.waypoints, state.visualTip]
        : state.waypoints;

  renderPolylineParticles(
    player.dimension,
    visualWaypoints,
    baseStyle.particleId,
    baseStyle.stepDistance,
  );

  if (state.phase === "confirmed") {
    const playerHand = LineRenderer.getHandPosition(player);
    const originHead = state.waypoints[0];
    renderPolylineParticles(
      player.dimension,
      [playerHand, originHead],
      baseStyle.particleId,
      baseStyle.stepDistance,
    );

    if (state.conductionMode === "forward") {
      if (!state.tetherCompleted) {
        const diff = Vector3Utils.subtract(originHead, playerHand);
        const visualTetherLen = Vector3Utils.magnitude(diff);
        const logicTetherLen = Vector3Utils.distance(
          player.getHeadLocation(),
          originHead,
        );
        if (visualTetherLen > EPSILON && logicTetherLen > EPSILON) {
          const ratio = Math.min(
            1,
            state.tetherConductionDistance / logicTetherLen,
          );
          const chargedEnd = Vector3Utils.add(
            playerHand,
            Vector3Utils.scale(diff, ratio),
          );
          renderPolylineParticles(
            player.dimension,
            [playerHand, chargedEnd],
            def.chargedWireStyle.particleId,
            def.chargedWireStyle.stepDistance,
          );
        }
      } else {
        renderPolylineParticles(
          player.dimension,
          [playerHand, originHead],
          def.chargedWireStyle.particleId,
          def.chargedWireStyle.stepDistance,
        );

        const chargedSegment = slicePolylineByDistance(
          state.waypoints,
          0,
          state.conductionDistance,
        );
        renderPolylineParticles(
          player.dimension,
          chargedSegment,
          def.chargedWireStyle.particleId,
          def.chargedWireStyle.stepDistance,
        );
      }
    }
  }
}
