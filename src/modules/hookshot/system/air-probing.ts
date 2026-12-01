import { Vector3Utils } from "@minecraft/math";
import { BlockRaycastHit, Player, system, Vector3 } from "@minecraft/server";
import { getDirectionVector } from "../../../lib/addon-utils";
import {
  AirProbingConfig,
  AirProbingState,
  AnchorPosition,
  HookshotDefinition,
  HookshotState,
} from "../types";
import { saveActiveState } from "./active-state";
import { calculateAnchorPosition } from "./anchor";
import { advanceTimedLength } from "./retract";

/**
 * 構え（未着弾・平行移動）状態の初期値を設定します。
 * 呼び出し側で作った基本状態（初期長・先端のアンカー）を受け取り、構えの状態にして保存します。
 */
export function enterProbingState(
  player: Player,
  def: HookshotDefinition,
  createBaseState: (anchor: AnchorPosition, currentLength: number) => HookshotState,
): void {
  const probing = def.airProbing;
  if (!probing) return;

  const head = player.getHeadLocation();
  const dir = Vector3Utils.normalize(player.getViewDirection());
  const initialLength = Math.min(probing.initialLength, def.maxDistance);
  const tip = Vector3Utils.add(head, Vector3Utils.scale(dir, initialLength));
  const anchor: AnchorPosition = {
    dimensionId: player.dimension.id,
    x: tip.x,
    y: tip.y,
    z: tip.z,
  };

  const probingState = createBaseState(anchor, initialLength) as HookshotState &
    AirProbingState;

  probingState.isAnchored = false;
  probingState.probingDirection = dir;
  probingState.isAutoExtending = true;
  probingState.lastAutoExtendTick = system.currentTick;

  saveActiveState(player, probingState);
}

/**
 * 構え（未着弾）状態の平行移動・自動伸長とブロック接触判定を更新します。
 * ブロックに触れたら applyHitAnchor でアンカーを確定します。
 */
export function updateProbingState(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
  applyHitAnchor: (
    hit: BlockRaycastHit,
    origin: Vector3,
    direction: Vector3,
  ) => void,
): void {
  const probing = def.airProbing;
  if (!probing) return;

  const probingState = state as HookshotState & AirProbingState;
  const dir = probingState.probingDirection;
  if (!dir) return;

  if (probingState.isAutoExtending) {
    applyAutoExtend(player, probingState, def, probing.extend);
  }

  const head = player.getHeadLocation();

  const hit = player.dimension.getBlockFromRay(head, dir, {
    maxDistance: state.currentLength,
    includeLiquidBlocks: false,
    includePassableBlocks: false,
  });

  if (hit) {
    const normal = getDirectionVector(hit.face);
    const hitPos = calculateAnchorPosition(
      player.dimension.id,
      head,
      dir,
      hit,
      normal,
    );
    const hitDistance = Vector3Utils.distance(head, hitPos);

    if (hitDistance >= probing.minHitDistance) {
      applyHitAnchor(hit, head, dir);
      return;
    }
  }

  const tip = Vector3Utils.add(head, Vector3Utils.scale(dir, state.currentLength));
  state.anchor = {
    dimensionId: player.dimension.id,
    x: tip.x,
    y: tip.y,
    z: tip.z,
  };
  saveActiveState(player, state);
}

function applyAutoExtend(
  player: Player,
  state: HookshotState & AirProbingState,
  def: HookshotDefinition,
  extend: AirProbingConfig["extend"],
): void {
  const maxLength = def.maxDistance;

  const { nextLength, nextLastTick } = advanceTimedLength(
    player,
    state.currentLength,
    maxLength,
    1,
    state.lastAutoExtendTick,
    extend,
  );
  state.currentLength = nextLength;
  state.lastAutoExtendTick = nextLastTick;

  if (state.currentLength >= maxLength) {
    state.isAutoExtending = false;
  }
}
