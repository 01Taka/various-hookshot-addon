import { Vector3Utils } from "@minecraft/math";
import {
  CommandPermissionLevel,
  CustomCommandStatus,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import { REDSTONE_CHARGED_WIRE_STYLE, REDSTONE_CONFIRMED_WIRE_STYLE, REDSTONE_FLYING_WIRE_STYLE } from "../../../../core/render";
import { EPSILON } from "../../constants";

export interface RedstoneDebugSnapshot {
  dimensionId: string;
  waypoints: Vector3[];
  tetherSegment?: [Vector3, Vector3];
  tpHeadPoint?: Vector3;
  tpFootTarget?: Vector3;
  segmentLogs: string[];
}

const lastSnapshots = new Map<string, RedstoneDebugSnapshot>();
const activeReplayPlayers = new Set<string>();
let isDebugInitialized = false;

function formatVec(v: Vector3): string {
  return `(${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)})`;
}

function drawDebugPolyline(
  player: Player,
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
      const pos = Vector3Utils.add(
        start,
        Vector3Utils.scale(dir, len * (s / steps)),
      );
      try {
        player.dimension.spawnParticle(particleId, pos);
      } catch {
        // チャンク未ロード時はスキップ
      }
    }
  }
}

function drawDebugMarker(player: Player, center: Vector3): void {
  const offsets: Vector3[] = [
    { x: 0, y: 0, z: 0 },
    { x: 0.15, y: 0, z: 0 },
    { x: -0.15, y: 0, z: 0 },
    { x: 0, y: 0.15, z: 0 },
    { x: 0, y: -0.15, z: 0 },
    { x: 0, y: 0, z: 0.15 },
    { x: 0, y: 0, z: -0.15 },
  ];
  for (const offset of offsets) {
    try {
      player.dimension.spawnParticle(
        REDSTONE_CHARGED_WIRE_STYLE.particleId,
        Vector3Utils.add(center, offset),
      );
    } catch {
      // ignore
    }
  }
}

export function saveRedstoneDebugSnapshot(
  playerId: string,
  snapshot: RedstoneDebugSnapshot,
): void {
  lastSnapshots.set(playerId, {
    ...snapshot,
    waypoints: snapshot.waypoints.map((p) => ({ ...p })),
    tetherSegment: snapshot.tetherSegment
      ? [{ ...snapshot.tetherSegment[0] }, { ...snapshot.tetherSegment[1] }]
      : undefined,
    tpHeadPoint: snapshot.tpHeadPoint ? { ...snapshot.tpHeadPoint } : undefined,
    tpFootTarget: snapshot.tpFootTarget
      ? { ...snapshot.tpFootTarget }
      : undefined,
    segmentLogs: [...snapshot.segmentLogs],
  });
}

export function appendRedstoneDebugSegmentLog(
  playerId: string,
  logLine: string,
): void {
  const snap = lastSnapshots.get(playerId);
  if (snap) {
    snap.segmentLogs.push(logLine);
  }
}

export function updateRedstoneDebugWaypoints(
  playerId: string,
  waypoints: Vector3[],
): void {
  const snap = lastSnapshots.get(playerId);
  if (snap) {
    snap.waypoints = waypoints.map((p) => ({ ...p }));
  }
}

export function updateRedstoneDebugSnapshotOnTp(
  playerId: string,
  waypoints: Vector3[],
  tetherSegment: [Vector3, Vector3] | undefined,
  tpHeadPoint: Vector3,
  tpFootTarget: Vector3,
): void {
  const prev = lastSnapshots.get(playerId);
  lastSnapshots.set(playerId, {
    dimensionId: prev?.dimensionId ?? "minecraft:overworld",
    waypoints: waypoints.map((p) => ({ ...p })),
    tetherSegment: tetherSegment
      ? [{ ...tetherSegment[0] }, { ...tetherSegment[1] }]
      : undefined,
    tpHeadPoint: { ...tpHeadPoint },
    tpFootTarget: { ...tpFootTarget },
    segmentLogs: prev?.segmentLogs ? [...prev.segmentLogs] : [],
  });
}

/**
 * カスタムコマンド (/various_hookshot_addon:rsdebug) で直前の跳弾軌道線を復元表示するデバッグシステムを初期化します。
 */
export function initRedstoneHookshotDebug(): void {
  if (isDebugInitialized) return;
  isDebugInitialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: "various_hookshot_addon:rsdebug",
        description:
          "直前のレッドストーン跳弾フックの軌道線を復元・非表示にします",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
      },
      (origin) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }

        system.run(() => {
          if (!player.isValid) return;

          if (activeReplayPlayers.has(player.id)) {
            activeReplayPlayers.delete(player.id);
            player.sendMessage(
              "§e[RedstoneDebug] 軌道線の復元表示を停止しました。",
            );
            return;
          }

          const snap = lastSnapshots.get(player.id);
          if (!snap || snap.waypoints.length < 2) {
            player.sendMessage(
              "§c[RedstoneDebug] 復元できる直前の軌道データがありません。",
            );
            return;
          }

          activeReplayPlayers.add(player.id);
          player.sendMessage(
            "§a[RedstoneDebug] 直前の軌道線を復元表示中（再実行で停止）",
          );
          for (const line of snap.segmentLogs) {
            player.sendMessage(`§7  ${line}`);
          }
          if (snap.tpHeadPoint && snap.tpFootTarget) {
            let headBlockId = "unknown";
            try {
              headBlockId =
                player.dimension.getBlock({
                  x: Math.floor(snap.tpHeadPoint.x),
                  y: Math.floor(snap.tpHeadPoint.y),
                  z: Math.floor(snap.tpHeadPoint.z),
                })?.typeId ?? "unloaded";
            } catch {
              headBlockId = "unloaded/oob";
            }
            player.sendMessage(
              `§b  TP Head: ${formatVec(snap.tpHeadPoint)} [${headBlockId}] -> Foot: ${formatVec(snap.tpFootTarget)}`,
            );
          }
        });

        return { status: CustomCommandStatus.Success };
      },
    );
  });

  system.runInterval(() => {
    if (activeReplayPlayers.size === 0) return;

    for (const player of world.getAllPlayers()) {
      if (!activeReplayPlayers.has(player.id)) continue;
      const snap = lastSnapshots.get(player.id);
      if (!snap || player.dimension.id !== snap.dimensionId) continue;

      drawDebugPolyline(
        player,
        snap.waypoints,
        REDSTONE_CONFIRMED_WIRE_STYLE.particleId,
        REDSTONE_CONFIRMED_WIRE_STYLE.stepDistance,
      );

      if (snap.tetherSegment) {
        drawDebugPolyline(
          player,
          snap.tetherSegment,
          REDSTONE_FLYING_WIRE_STYLE.particleId,
          REDSTONE_FLYING_WIRE_STYLE.stepDistance,
        );
      }

      if (snap.tpHeadPoint) {
        drawDebugMarker(player, snap.tpHeadPoint);
      }
      if (snap.tpFootTarget) {
        drawDebugMarker(player, snap.tpFootTarget);
      }
    }
  }, 2);
}
