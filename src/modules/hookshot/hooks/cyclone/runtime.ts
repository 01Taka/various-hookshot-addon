import { Vector3Utils } from "@minecraft/math";
import {
  MolangVariableMap,
  Player,
  system,
  Vector3,
} from "@minecraft/server";
import {
  isBlockGone,
} from "../../../../lib/addon-utils";
import {
  motionSystem,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import {
  BlockOutlineRenderer,
  CYCLONE_BLOCK_OUTLINE_STYLE,
} from "../../../../core/render";
import { HookshotSystem } from "../../hookshot-system";
import { readHookInput } from "../../system/hook-input";
import { HookshotContext } from "../../types";
import { cycloneHookshotConfig } from "./config";
import {
  calculateCycloneLimitRatio,
  calculateCycloneTargetVelocity,
  calculateCurrentSpeed,
  calculateEyeRadius,
  computeCycloneAxis,
  createCycloneDynamics,
  createCycloneLaunch,
  CycloneFrame,
  CycloneTickEvent,
  evaluateCycloneFrame,
  getFallbackPerpDir,
  isCycloneStartingUp,
  predictCycloneOutlook,
  resolveCycloneSpinSign,
  stepCycloneState,
} from "./math";
import { consumePendingCycloneTarget, startCycloneLaunch } from "./post-release";
import {
  consumePendingCycloneFallBrake,
  isFallingTooFastToCatch,
  startCycloneFallBrake,
} from "./fall-brake";
import {
  CYCLONE_HOOKSHOT_ID,
  CycloneColorStop,
  CycloneHookshotState,
} from "./type";

function evaluateStateFrame(
  player: Player,
  state: CycloneHookshotState,
): CycloneFrame {
  return evaluateCycloneFrame(
    player.location,
    state.anchor,
    state.axisNormal,
    state.spinSign,
    state.lastPerpDir,
  );
}

/**
 * 横方向（A/D）の入力を、ワールド座標の向きで返します（入力がなければ undefined）。
 * getMovementVector の x は左が正のため、右を正に反転してプレイヤーの右方向へ掛ける。
 */
function readStrafeDirection(
  player: Player,
  deadzone: number,
): Vector3 | undefined {
  try {
    const raw = player.inputInfo.getMovementVector();
    const strafe = -raw.x;
    if (Math.abs(strafe) <= deadzone) return undefined;
    const yawRad = (player.getRotation().y * Math.PI) / 180;
    // 向いている水平方向 (−sin, 0, cos) に対する右方向
    const right: Vector3 = { x: -Math.cos(yawRad), y: 0, z: -Math.sin(yawRad) };
    return Vector3Utils.scale(right, Math.sign(strafe));
  } catch {
    return undefined;
  }
}

/**
 * 狙い先が渦の底面半径（captureMaxRadius）の内側かどうか（cyclone の validateTarget）。
 */
export function isWithinCycloneCaptureRadius(
  player: Player,
  anchor: Vector3,
): boolean {
  const rel = Vector3Utils.subtract(player.location, anchor);
  return (
    Vector3Utils.magnitude(rel) <=
    cycloneHookshotConfig.physics.captureMaxRadius
  );
}

export function customCycloneShot(
  player: Player,
  ctx: HookshotContext,
): boolean {
  const { physics, sounds, shotSoundId, fallBrake } = cycloneHookshotConfig;

  // 強制解除のクールタイム中かどうかはコアが撃つ前に確認する（cooldownCategory）

  // 狙い先の判定（anchorMode・validateTarget）は登録済みの定義を使う（HUD と同じ判定）
  const def = HookshotSystem.getDefinitionById(CYCLONE_HOOKSHOT_ID);
  const target = def ? HookshotSystem.findShotTarget(player, def) : null;
  if (!target) {
    return false;
  }
  // ルール1: 底面半径の外なら接続しない（validateTarget: isWithinCycloneCaptureRadius）
  if (!target.valid) {
    ctx.playSound(player, sounds.missSoundId, 0.85);
    return false;
  }
  const { hit, anchor, blockPos } = target;
  const rel = Vector3Utils.subtract(player.location, anchor);

  // ルール2: 仰角 θ で傾ける（どの面に刺しても軸は常に上向き）
  const viewDir = player.getViewDirection();
  const axisNormal = computeCycloneAxis(rel, viewDir);

  const velocity = player.getVelocity();
  const probe = evaluateCycloneFrame(
    player.location,
    anchor,
    axisNormal,
    1,
    getFallbackPerpDir(axisNormal),
  );
  const spinSign = resolveCycloneSpinSign(
    axisNormal,
    probe.radialDir,
    velocity,
    viewDir,
    physics.tangentSpinDeadzone,
    readStrafeDirection(player, physics.strafeSpinDeadzone),
  );
  const frame = evaluateCycloneFrame(
    player.location,
    anchor,
    axisNormal,
    spinSign,
    probe.radialDir,
  );

  // 刺した瞬間の速度を接線・半径・軸に分けて記録する。接線方向はそのまま回り続け（初期速度の上乗せにも使う）、
  // 半径方向・軸方向は立ち上げの減速で少しずつ打ち消す
  const dynamics = createCycloneDynamics(
    frame.perpDist,
    frame.axialDist,
    {
      tangent: Vector3Utils.dot(velocity, frame.tangentDir),
      radial: Vector3Utils.dot(velocity, frame.radialDir),
      axial: Vector3Utils.dot(velocity, axisNormal),
    },
    physics,
  );

  const state: CycloneHookshotState = {
    hookshotId: CYCLONE_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor,
    blockPos,
    normal: axisNormal,
    axisNormal,
    spinSign,
    lastPerpDir: frame.radialDir,
    currentLength: Vector3Utils.distance(player.location, anchor),
    ...dynamics,
  };

  ctx.setActiveState(player, state);
  ctx.playSound(player, shotSoundId, 1.05);

  // 下向きに速く落ちながら刺した場合は立ち上げずに強制解除し、受け止めサイクロンを出す
  // （どこに刺しても起動し、底の高さは着弾面に関わらずアンカーの y）
  if (isFallingTooFastToCatch(velocity)) {
    const bottomRadius = Math.min(
      state.targetRadius,
      calculateEyeRadius(state, physics),
    );
    ctx.unhook(player, { overrideSoundId: fallBrake.catchFailSoundId });
    startCycloneFallBrake(player, { x: anchor.x, y: anchor.y, z: anchor.z }, ctx, {
      axisNormal,
      radialDir: frame.radialDir,
      tangentDir: frame.tangentDir,
      topRadius: state.targetRadius,
      bottomRadius,
      axialDist: Math.max(2, frame.axialDist),
      ringHeight: state.targetHeight,
    });
    return true;
  }

  ctx.playSound(player, sounds.hitSoundId, 1.1);
  return true;
}

/**
 * 1tick分の状態更新で発生したイベントを処理し、解除した場合は true を返します。
 */
function handleCycloneEvent(
  player: Player,
  state: CycloneHookshotState,
  event: CycloneTickEvent,
  ctx: HookshotContext,
): boolean {
  const { sounds, physics } = cycloneHookshotConfig;
  switch (event) {
    case "fling":
      ctx.unhook(player, { overrideSoundId: sounds.flingSoundId });
      return true;
    case "wallDrain":
      ctx.unhook(player, { overrideSoundId: sounds.wallDrainSoundId });
      return true;
    case "bottomBreach":
      ctx.unhook(player, { overrideSoundId: sounds.bottomBreachSoundId });
      return true;
    case "startupFail":
      ctx.unhook(player, { overrideSoundId: sounds.startupFailSoundId });
      return true;
    case "cannonFire":
      // 発射した時点でフックショットとしては解除し、以降は発射後の効果（フェーズ1・2）で飛ばす
      startCycloneLaunch(
        player,
        createCycloneLaunch(
          state,
          state.anchor.dimensionId,
          state.anchor,
          state.axisNormal,
          state.spinSign,
          state.lastPerpDir,
          physics,
        ),
      );
      ctx.unhook(player, { overrideSoundId: sounds.cannonFireSoundId });
      return true;
    default:
      return false;
  }
}

export function onCycloneTick(
  player: Player,
  state: CycloneHookshotState,
  _info: unknown,
  ctx: HookshotContext,
): boolean | void {
  const { physics, sounds } = cycloneHookshotConfig;

  if (isBlockGone(player.dimension, state.blockPos)) {
    ctx.unhook(player, { overrideSoundId: sounds.blockBrokenSoundId });
    return false;
  }

  const frame = evaluateStateFrame(player, state);
  state.lastPerpDir = frame.radialDir;
  // 立ち上げ中は Jump／Shift を受け付けない
  const input =
    state.phase === "swirl"
      ? readHookInput(
          player,
          cycloneHookshotConfig,
          state.slotIndex,
        )
      : { jump: false, sneak: false };

  const event = stepCycloneState(
    state,
    frame,
    player.getVelocity(),
    state.axisNormal,
    input,
    physics,
  );
  if (handleCycloneEvent(player, state, event, ctx)) return false;

  // 風切り音: 閾値（内部速度 / 閾値速度）に近いほど高く・速く・大きく
  if (state.phase === "swirl") {
    const limitRatio = Math.min(
      1,
      calculateCycloneLimitRatio(state, frame.perpDist, physics),
    );
    const interval = Math.round(
      sounds.whirlSlowIntervalTicks +
        (sounds.whirlFastIntervalTicks - sounds.whirlSlowIntervalTicks) *
          limitRatio,
    );
    if (
      state.lastWhirlSoundTick === undefined ||
      system.currentTick - state.lastWhirlSoundTick >= interval
    ) {
      state.lastWhirlSoundTick = system.currentTick;
      const pitch =
        sounds.whirlMinPitch +
        (sounds.whirlMaxPitch - sounds.whirlMinPitch) * limitRatio;
      const volume =
        sounds.whirlMinVolume +
        (sounds.whirlMaxVolume - sounds.whirlMinVolume) * limitRatio;
      try {
        player.playSound(sounds.whirlSoundId, { pitch, volume });
      } catch {}
    }
  }

  ctx.setActiveState(player, state);
}

let motionRegistered = false;

export function registerCycloneMotion(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  motionSystem.register(MOTION_OWNERS.cyclone, {
    order: 0,
    contribute: (player, snapshot, out) => {
      const pending = consumePendingCycloneTarget(player.id);
      if (pending) {
        out.target({
          axes: pending.axes,
          approach: () => pending.target,
        });
        return;
      }

      const fallBrakeY = consumePendingCycloneFallBrake(player.id);
      if (fallBrakeY !== null) {
        out.addVelocity({ x: 0, y: fallBrakeY, z: 0 });
        return;
      }

      const raw = getActiveState(player);
      if (!raw || raw.hookshotId !== CYCLONE_HOOKSHOT_ID || !isStateAnchored(raw)) {
        return;
      }
      if (player.dimension.id !== raw.anchor.dimensionId) return;
      const state = raw as CycloneHookshotState;
      const target = calculateCycloneTargetVelocity(
        state,
        evaluateStateFrame(player, state),
        snapshot.velocity,
        state.axisNormal,
        cycloneHookshotConfig.physics,
      );
      out.target({
        axes: "xyz",
        approach: () => target,
      });
    },
  });
}

function axisPoint(
  origin: Vector3,
  axisNormal: Vector3,
  u: Vector3,
  v: Vector3,
  h: number,
  r: number,
  phi: number,
): Vector3 {
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  return {
    x: origin.x + axisNormal.x * h + (u.x * cosP + v.x * sinP) * r,
    y: origin.y + axisNormal.y * h + (u.y * cosP + v.y * sinP) * r,
    z: origin.z + axisNormal.z * h + (u.z * cosP + v.z * sinP) * r,
  };
}

export interface TiltedCycloneVortexParams {
  origin: Vector3;
  axisNormal: Vector3;
  radialDir: Vector3;
  tangentDir: Vector3;
  topRadius: number;
  bottomRadius: number;
  funnelTop: number;
  ringHeight: number;
  limitRatio: number;
}

/**
 * プレイヤーに向けて傾けた軸に沿って、サイクロンの螺旋とリングを描画します。
 */
export function renderTiltedCycloneVortex(
  dim: Player["dimension"],
  params: TiltedCycloneVortexParams,
): void {
  const { cycloneRender } = cycloneHookshotConfig;
  const {
    origin,
    axisNormal,
    radialDir: u,
    tangentDir: v,
    topRadius,
    bottomRadius,
    funnelTop,
    ringHeight,
    limitRatio,
  } = params;
  const phaseShift = (system.currentTick * 0.35) % (2 * Math.PI);

  const spawn = (
    particleId: string,
    pos: Vector3,
    vars?: MolangVariableMap,
  ) => {
    try {
      if (vars) {
        dim.spawnParticle(particleId, pos, vars);
      } else {
        dim.spawnParticle(particleId, pos);
      }
    } catch {}
  };

  const vortexVars = buildVortexColorVars(
    cycloneRender.vortexColorStops,
    limitRatio,
  );

  const pointsPerTurn = Math.round(
    Math.max(
      cycloneRender.minPointsPerTurn,
      Math.min(
        cycloneRender.maxPointsPerTurn,
        2 * Math.PI * topRadius * cycloneRender.pointsPerBlock,
      ),
    ),
  );

  const totalPoints = Math.round(cycloneRender.spiralTurns * pointsPerTurn);
  const flow = (system.currentTick * cycloneRender.funnelFlowSpeed) % 1;
  for (let i = 0; i < totalPoints; i++) {
    const s = (i / totalPoints + flow) % 1;
    spawn(
      cycloneRender.vortexParticleId,
      axisPoint(
        origin,
        axisNormal,
        u,
        v,
        funnelTop * (1 - s),
        topRadius + (bottomRadius - topRadius) * s,
        s * cycloneRender.spiralTurns * 2 * Math.PI,
      ),
      vortexVars,
    );
  }

  const flare = cycloneRender.vortexTopFlare;
  for (let i = 0; i < pointsPerTurn; i++) {
    const phi = (i / pointsPerTurn) * 2 * Math.PI + phaseShift * 0.5;
    spawn(
      cycloneRender.columnTopParticleId,
      axisPoint(origin, axisNormal, u, v, ringHeight, topRadius * flare, phi),
    );
  }
}

export function renderCycloneVortex(
  player: Player,
  state: CycloneHookshotState,
): void {
  const { physics } = cycloneHookshotConfig;
  const dim = player.dimension;

  BlockOutlineRenderer.drawBlockOutline(
    dim,
    state.blockPos,
    CYCLONE_BLOCK_OUTLINE_STYLE,
  );

  const frame = evaluateStateFrame(player, state);
  const topRadius = state.targetRadius;
  const bottomRadius = Math.min(topRadius, calculateEyeRadius(state, physics));
  const limitRatio = calculateCycloneLimitRatio(
    state,
    frame.perpDist,
    physics,
  );

  renderTiltedCycloneVortex(dim, {
    origin: state.anchor,
    axisNormal: state.axisNormal,
    radialDir: frame.radialDir,
    tangentDir: frame.tangentDir,
    topRadius,
    bottomRadius,
    funnelTop: Math.max(2, frame.axialDist),
    ringHeight: state.targetHeight,
    limitRatio,
  });
}

/**
 * 閾値までの近さ（0〜1 に丸める）に対応する漏斗の色を、グラデーションの隣り合う点の線形補間で求め、
 * パーティクルへ渡す Molang 変数にします。
 */
function buildVortexColorVars(
  stops: CycloneColorStop[],
  limitRatio: number,
): MolangVariableMap {
  const t = Math.max(0, Math.min(1, limitRatio));
  let lo = stops[0];
  let hi = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i++) {
    if (t <= stops[i + 1].ratio) {
      lo = stops[i];
      hi = stops[i + 1];
      break;
    }
  }
  const span = hi.ratio - lo.ratio;
  const k = span > 0 ? Math.max(0, Math.min(1, (t - lo.ratio) / span)) : 0;
  const lerp = (a: number, b: number) => a + (b - a) * k;

  const vars = new MolangVariableMap();
  vars.setFloat("variable.color_r", lerp(lo.r, hi.r));
  vars.setFloat("variable.color_g", lerp(lo.g, hi.g));
  vars.setFloat("variable.color_b", lerp(lo.b, hi.b));
  vars.setFloat("variable.color_a", lerp(lo.a, hi.a));
  return vars;
}

export function formatCycloneHudText(
  player: Player,
  state: CycloneHookshotState,
  _distance: number,
): string {
  const { physics, cycloneRender } = cycloneHookshotConfig;
  const velocity = player.getVelocity();

  const frame = evaluateStateFrame(player, state);
  if (isCycloneStartingUp(state.phase)) {
    const stage =
      state.phase === "brake" ? "減速" : state.phase === "settle" ? "待機" : "加速";
    const swirlBps = (
      Vector3Utils.dot(velocity, frame.tangentDir) * 20
    ).toFixed(1);
    return `§7起動中:${stage} §f| 回転:${swirlBps}m/s`;
  }
  const spin = calculateCurrentSpeed(state, frame.perpDist, physics);
  const limitPct = Math.round(
    calculateCycloneLimitRatio(state, frame.perpDist, physics) * 100,
  );
  const outlook = predictCycloneOutlook(
    state,
    frame.perpDist,
    physics,
    cycloneRender.weakSpeedRatio,
  );
  const outlookText =
    outlook === "fling" ? "§c吹飛" : outlook === "weak" ? "§7弱" : "§a大砲";
  const zone = state.holdSpeed > 0 ? "§e保持中" : "§3通常";
  return `§b回転:${(spin * 20).toFixed(1)}m/s §f| 閾値:${limitPct}% §f| ${outlookText} §f| ${zone}`;
}
