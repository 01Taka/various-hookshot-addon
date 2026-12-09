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
  resetFallDistance,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import {
  BlockOutlineRenderer,
  CYCLONE_BLOCK_OUTLINE_STYLE,
} from "../../../../core/render";
import { HookshotSystem } from "../../hookshot-system";
import { readHookInput } from "../../system/hook-input";
import {
  AnchorPosition,
  BallisticLandTarget,
  HookshotContext,
} from "../../types";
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
  rotateAxisToward,
  stepCycloneState,
} from "./math";
import { consumePendingCycloneTarget, startCycloneLaunch } from "./post-release";
import {
  consumePendingCycloneFallBrake,
  consumePendingCycloneUpdraft,
  shouldStartVerticalTyphoon,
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
 * プレイヤーが渦の底面半径（captureMaxRadius）の内側にいるかどうか。内側なら起動し、外側なら待機中のまま。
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

/** 発射。山なりに飛ばし、着弾したら onCycloneBallisticLand で置く */
export function customCycloneShot(
  player: Player,
  _ctx: HookshotContext,
): boolean {
  if (!player.isValid) return false;
  HookshotSystem.launchBallisticShot(player, cycloneHookshotConfig);
  return true;
}

/**
 * 今のプレイヤーの位置・速度・視線から、起動したときのサイクロンの状態を作ります（副作用なし）。
 * 渦の傾き・回転の向き・初期速度・底面半径は、すべてこの瞬間の値で決まる。
 */
function buildCycloneState(
  player: Player,
  anchor: AnchorPosition,
  blockPos: Vector3,
  slotIndex: number,
): CycloneHookshotState {
  const { physics } = cycloneHookshotConfig;
  const rel = Vector3Utils.subtract(player.location, anchor);

  // 仰角 θ で傾ける（どの面に刺しても軸は常に上向き）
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

  // 起動した瞬間の速度を記録する。接線方向はそのまま回り続け（初期速度の上乗せにも使う）、
  // 水平方向の速度の半径・軸方向の成分と、y 方向の速度は、立ち上げの減速で別々に打ち消す
  const horizontal = { x: velocity.x, y: 0, z: velocity.z };
  const dynamics = createCycloneDynamics(
    frame.perpDist,
    frame.axialDist,
    {
      tangent: Vector3Utils.dot(velocity, frame.tangentDir),
      radial: Vector3Utils.dot(horizontal, frame.radialDir),
      axial: Vector3Utils.dot(horizontal, axisNormal),
      fallY: velocity.y,
    },
    physics,
  );

  return {
    hookshotId: CYCLONE_HOOKSHOT_ID,
    slotIndex,
    anchor,
    blockPos,
    normal: axisNormal,
    axisNormal,
    spinSign,
    lastPerpDir: frame.radialDir,
    currentLength: Vector3Utils.distance(player.location, anchor),
    ...dynamics,
  };
}

/**
 * サイクロンを起動します（state はアクティブな状態として登録済み）。起動で解除したら false を返します。
 */
function activateCyclone(
  player: Player,
  state: CycloneHookshotState,
  ctx: HookshotContext,
): boolean {
  const { sounds, fallBrake } = cycloneHookshotConfig;
  // アンカーの真上寄りで起動した場合は立ち上げずに強制解除し、受け止めサイクロン（縦向きの台風）を出す
  // （落下の速さは見ない。底の高さは着弾面に関わらずアンカーの y）。
  // それ以外で落ちていたら、立ち上げの減速で y 方向の速さを止めてから回る（stepCycloneStartup）
  if (shouldStartVerticalTyphoon(player.location, state.anchor)) {
    ctx.unhook(player, { overrideSoundId: fallBrake.catchFailSoundId });
    startCycloneFallBrake(
      player,
      { x: state.anchor.x, y: state.anchor.y, z: state.anchor.z },
      ctx,
    );
    return false;
  }
  ctx.playSound(player, sounds.hitSoundId, 1.1);
  return true;
}

/**
 * 山なりに撃ったサイクロンの着弾。底面半径の内側にいれば、その瞬間に起動する（今までの「刺した瞬間」と同じ）。
 * 外側なら待機中として置く：渦は描くが効果はなく、範囲に入った瞬間に起動する（tickDormantCyclone）。
 */
export function onCycloneBallisticLand(
  player: Player,
  target: BallisticLandTarget,
  ctx: HookshotContext,
): boolean {
  const state = buildCycloneState(
    player,
    target.anchor,
    target.blockPos,
    target.slotIndex,
  );
  if (isWithinCycloneCaptureRadius(player, target.anchor)) {
    ctx.setActiveState(player, state);
    activateCyclone(player, state, ctx);
    return true;
  }
  state.dormant = true;
  ctx.setActiveState(player, state);
  ctx.playSound(player, cycloneHookshotConfig.sounds.hitSoundId, 0.7);
  return true;
}

/**
 * 待機中のサイクロンの1 tick。範囲に入ったら、その瞬間の値で起動する。
 * 範囲外の間は、起動したときと同じ計算で毎 tick 作り直し、渦をプレイヤーへ向ける
 * （起動の瞬間に傾きが飛ばないように。真上・真下を通ったときだけ、軸の回る速さに上限を付けて追いかける）。
 * 解除したら false を返す。
 */
function tickDormantCyclone(
  player: Player,
  state: CycloneHookshotState,
  ctx: HookshotContext,
): boolean {
  const fresh = buildCycloneState(
    player,
    state.anchor,
    state.blockPos,
    state.slotIndex ?? player.selectedSlotIndex,
  );
  // 状態のオブジェクトはそのまま使い続ける（コアが同じ tick の後の処理でも参照するため）
  if (isWithinCycloneCaptureRadius(player, state.anchor)) {
    Object.assign(state, fresh);
    state.dormant = false;
    ctx.setActiveState(player, state);
    return activateCyclone(player, state, ctx);
  }
  const axisNormal = rotateAxisToward(
    state.axisNormal,
    fresh.axisNormal,
    cycloneHookshotConfig.cycloneRender.dormantAxisMaxTurnPerTick,
  );
  Object.assign(state, fresh);
  state.axisNormal = axisNormal;
  state.normal = axisNormal;
  state.dormant = true;
  ctx.setActiveState(player, state);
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
      // 減速の段階で止めきれなかった（速度超過で受け止めきれなかった）ときは、受け止めサイクロンと同じクールタイムを付ける。
      // 上がりきれなかった（rise の制限時間切れ）ときは付けない
      if (state.phase === "brake") {
        ctx.startCooldown(
          player,
          CYCLONE_HOOKSHOT_ID,
          cycloneHookshotConfig.fallBrake.cooldownTicks,
        );
      }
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
  if (state.dormant) {
    return tickDormantCyclone(player, state, ctx) ? undefined : false;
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

  const phaseBefore = state.phase;
  const event = stepCycloneState(
    state,
    frame,
    player.getVelocity(),
    state.axisNormal,
    input,
    physics,
  );
  if (handleCycloneEvent(player, state, event, ctx)) return false;
  // 立ち上げの減速で止まった（y 方向の速さも落としきった）ら、落下距離をリセットする（落下ダメージ対策）
  if (phaseBefore === "brake" && state.phase === "settle") {
    resetFallDistance(player);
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

      // 上昇気流: 上下方向の速度だけを決める（水平方向は触らない）
      const updraftVy = consumePendingCycloneUpdraft(player.id);
      if (updraftVy !== null) {
        out.target({
          axes: "y",
          approach: () => ({ x: 0, y: updraftVy, z: 0 }),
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
      // 待機中（範囲外に置いた）は効果を与えない
      if (raw.dormant) return;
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
  const topRadius = state.targetRadius;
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
  // 色は閾値までの近さ（HUD の閾値%と同じ値）
  const bottomRadius = Math.min(topRadius, calculateEyeRadius(state, physics));
  const limitRatio = calculateCycloneLimitRatio(
    state,
    frame.perpDist,
    physics,
  );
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

  // リング: 目標高度（Jump で積み上がる）
  const ringHeight = state.targetHeight;
  const flare = cycloneRender.vortexTopFlare;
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

  if (state.dormant) {
    const dist = Vector3Utils.distance(player.location, state.anchor);
    return `§7待機中（範囲外） §f| 距離:${dist.toFixed(0)}m §7/ 起動:${physics.captureMaxRadius}m以内`;
  }
  const frame = evaluateStateFrame(player, state);
  if (isCycloneStartingUp(state.phase)) {
    const stage =
      state.phase === "brake"
        ? "減速"
        : state.phase === "settle"
          ? "待機"
          : state.phase === "spinup"
            ? "加速"
            : "上昇";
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
  // 高さのずれ（実際の高さ − 目標高度のリング、軸方向）。下にいれば負
  const heightOffset = frame.axialDist - state.targetHeight;
  const heightText = `${heightOffset >= 0 ? "+" : ""}${heightOffset.toFixed(1)}m`;
  return `§b回転:${(spin * 20).toFixed(1)}m/s §f| 閾値:${limitPct}% §f| ${outlookText} §f| ${zone} §f| 高さ:${heightText}`;
}
