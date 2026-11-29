import { Vector3Utils } from "@minecraft/math";
import {
  Dimension,
  Direction,
  MolangVariableMap,
  Player,
  system,
  Vector3,
} from "@minecraft/server";
import { isInputButtonPressed, isSneakButtonPressed } from "../../../../lib/addon-utils";
import {
  BlockOutlineRenderer,
  CYCLONE_BLOCK_OUTLINE_STYLE,
} from "../../../render";
import { AnchorPosition, HookshotContext } from "../../types";
import { cycloneHookshotConfig } from "./config";
import {
  calculateColumnHeight,
  calculateCycloneLimitRatio,
  calculateCycloneStateImpulse,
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
import {
  clearCannonTiming,
  recordCycloneApplied,
  reportCannonFire,
  sampleCyclonePhysics,
  trackCannonTiming,
  updateCannonTiming,
} from "./debug";
import { startCycloneLaunch } from "./post-release";
import {
  isCycloneOnCooldown,
  isFallingTooFastToCatch,
  startCycloneFallBrake,
} from "./fall-brake";
import {
  CYCLONE_HOOKSHOT_ID,
  CycloneColorStop,
  CycloneHookshotState,
} from "./type";

function isCycloneBlockBroken(
  dimension: Dimension,
  blockPos: Vector3,
): boolean {
  try {
    const block = dimension.getBlock(blockPos);
    if (!block) return false;
    return block.isAir || block.isLiquid;
  } catch {
    return false;
  }
}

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

function readInput(player: Player): { jump: boolean; sneak: boolean } {
  try {
    return {
      jump: isInputButtonPressed(player, "Jump") || player.isJumping,
      sneak: isSneakButtonPressed(player),
    };
  } catch {
    return { jump: false, sneak: false };
  }
}

export function customCycloneShot(
  player: Player,
  ctx: HookshotContext,
): boolean {
  const { maxDistance, physics, sounds, shotSoundId, fallBrake } =
    cycloneHookshotConfig;

  if (isCycloneOnCooldown(player)) {
    return false;
  }

  const hit = player.getBlockFromViewDirection({
    maxDistance,
    includeLiquidBlocks: false,
    includePassableBlocks: false,
  });
  if (!hit) {
    return false;
  }

  const bx = Math.floor(hit.block.x);
  const by = Math.floor(hit.block.y);
  const bz = Math.floor(hit.block.z);
  const blockPos: Vector3 = { x: bx, y: by, z: bz };
  const anchor: AnchorPosition = {
    dimensionId: player.dimension.id,
    x: bx + 0.5,
    y: by + 0.5,
    z: bz + 0.5,
  };

  // ルール1: 底面半径の外なら接続しない
  const rel = Vector3Utils.subtract(player.location, anchor);
  if (Vector3Utils.magnitude(rel) > physics.captureMaxRadius) {
    ctx.playSound(player, sounds.missSoundId, 0.85);
    return false;
  }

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

  // 下向きに速く落ちながら刺した場合は立ち上げずに強制解除し、着弾点に受け止めサイクロンを出す
  if (isFallingTooFastToCatch(velocity)) {
    ctx.unhook(player, { overrideSoundId: fallBrake.catchFailSoundId });
    startCycloneFallBrake(player, {
      x: anchor.x,
      y: hit.face === Direction.Up ? by + 1 : anchor.y,
      z: anchor.z,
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
  const { physics, sounds, debug } = cycloneHookshotConfig;

  // 一時的なデバッグ: 物理の順序（移動 → 抵抗 か、抵抗 → 移動 か）を確かめる
  if (debug.physicsReadout) {
    sampleCyclonePhysics(player, state.ticksActive, debug.readoutIntervalTicks);
  }

  if (isCycloneBlockBroken(player.dimension, state.blockPos)) {
    ctx.unhook(player, { overrideSoundId: sounds.blockBrokenSoundId });
    return false;
  }

  const frame = evaluateStateFrame(player, state);
  state.lastPerpDir = frame.radialDir;
  // 大砲確定後は Jump／Shift を受け付けない
  const input =
    state.phase === "swirl"
      ? readInput(player)
      : { jump: false, sneak: false };

  // 一時的なデバッグ: Shift+Jump を押し続けた場合の大砲化までの予測と実際のずれ
  const timingParams = {
    shrinkRatio: physics.shrinkRatio,
    minRadius: physics.minRadius,
    eyeEntryTolerance: physics.eyeEntryTolerance,
    radiusSpring: physics.radiusSpring,
    maxRadialSpeed: physics.maxRadialSpeed,
  };
  const targetBefore = state.targetRadius;
  if (debug.cannonTimingReadout) {
    updateCannonTiming(
      player,
      system.currentTick,
      state.phase === "swirl",
      input,
      state.targetRadius,
      frame.perpDist,
      calculateEyeRadius(state, physics),
      debug.cannonTimingTriggerRatio,
      timingParams,
    );
  }

  const event = stepCycloneState(
    state,
    frame,
    player.getVelocity(),
    state.axisNormal,
    input,
    physics,
  );
  if (debug.cannonTimingReadout) {
    // 大砲確定の tick は目標半径を実際の半径へ置き換えるため、「縮まなかった」とは数えない
    trackCannonTiming(
      player,
      system.currentTick,
      input.jump && event !== "cannonFire",
      targetBefore,
      state.targetRadius,
      frame.perpDist,
      physics.minRadius,
      physics.eyeEntryTolerance,
    );
    if (event === "cannonFire") reportCannonFire(player, system.currentTick);
  }
  if (handleCycloneEvent(player, state, event, ctx)) {
    if (debug.cannonTimingReadout) clearCannonTiming(player);
    return false;
  }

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

export function calculateCycloneImpulse(
  player: Player,
  state: CycloneHookshotState,
): Vector3 {
  const velocity = player.getVelocity();
  const impulse = calculateCycloneStateImpulse(
    state,
    evaluateStateFrame(player, state),
    velocity,
    state.axisNormal,
    cycloneHookshotConfig.physics,
  );
  if (cycloneHookshotConfig.debug.physicsReadout) {
    recordCycloneApplied(player, velocity, impulse);
  }
  return impulse;
}

function axisPoint(
  state: CycloneHookshotState,
  u: Vector3,
  v: Vector3,
  h: number,
  r: number,
  phi: number,
): Vector3 {
  const n = state.axisNormal;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  return {
    x: state.anchor.x + n.x * h + (u.x * cosP + v.x * sinP) * r,
    y: state.anchor.y + n.y * h + (u.y * cosP + v.y * sinP) * r,
    z: state.anchor.z + n.z * h + (u.z * cosP + v.z * sinP) * r,
  };
}

export function renderCycloneVortex(
  player: Player,
  state: CycloneHookshotState,
): void {
  const { cycloneRender, physics } = cycloneHookshotConfig;
  const dim = player.dimension;

  BlockOutlineRenderer.drawBlockOutline(
    dim,
    state.blockPos,
    CYCLONE_BLOCK_OUTLINE_STYLE,
  );

  const frame = evaluateStateFrame(player, state);
  const u = frame.radialDir;
  const v = frame.tangentDir;
  const isCannon = state.phase === "cannon";
  const topRadius = isCannon ? state.cannonRadius : state.targetRadius;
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

  // 漏斗の底（アンカー到達時）の半径 = 目（ここまで絞れば大砲になる）。
  // 色は閾値までの近さ（HUD の閾値%と同じ値）。大砲中は確定時の回転速度で決める
  const bottomRadius = isCannon
    ? state.cannonRadius
    : Math.min(topRadius, calculateEyeRadius(state, physics));
  const limitRatio = isCannon
    ? state.cannonSwirlSpeed / physics.critSpeed
    : calculateCycloneLimitRatio(state, frame.perpDist, physics);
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

  // 漏斗: プレイヤーの高さ・半径からアンカーへ流れ込む螺旋
  const funnelTop = Math.max(2, frame.axialDist);
  const totalPoints = Math.round(cycloneRender.spiralTurns * pointsPerTurn);
  const flow = (system.currentTick * cycloneRender.funnelFlowSpeed) % 1;
  for (let i = 0; i < totalPoints; i++) {
    // s: 0 = プレイヤーの高さ、1 = アンカー。時間とともに s が増え、アンカーへ流れていく
    const s = (i / totalPoints + flow) % 1;
    spawn(
      cycloneRender.vortexParticleId,
      axisPoint(
        state,
        u,
        v,
        funnelTop * (1 - s),
        topRadius + (bottomRadius - topRadius) * s,
        s * cycloneRender.spiralTurns * 2 * Math.PI,
      ),
      vortexVars,
    );
  }

  // リング: 旋回中は目標高度（Jump で積み上がる）、大砲中は回転のブレーキ開始高度
  const ringHeight = isCannon
    ? calculateColumnHeight(state, physics)
    : state.targetHeight;
  const flare = isCannon ? 1 : cycloneRender.vortexTopFlare;
  for (let i = 0; i < pointsPerTurn; i++) {
    const phi = (i / pointsPerTurn) * 2 * Math.PI + phaseShift * 0.5;
    spawn(
      cycloneRender.columnTopParticleId,
      axisPoint(state, u, v, ringHeight, topRadius * flare, phi),
    );
  }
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

  if (state.phase === "cannon") {
    const axialBps = (
      Vector3Utils.dot(velocity, state.axisNormal) * 20
    ).toFixed(1);
    return `§d大砲:${axialBps}m/s §f| 発射:${(state.cannonLaunchSpeed * 20).toFixed(0)}m/s §f| 回転:${(state.cannonSwirlSpeed * 20).toFixed(0)}m/s`;
  }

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
