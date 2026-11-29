import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { EPSILON } from "../../constants";
import { CycloneHookshotState, CyclonePhysicsConfig } from "./type";

const UP: Vector3 = { x: 0, y: 1, z: 0 };

export interface CycloneFrame {
  /** アンカーから見た軸方向距離 */
  axialDist: number;
  /** 中心軸からの垂直距離（実際の回転半径） */
  perpDist: number;
  radialDir: Vector3;
  tangentDir: Vector3;
}

/** 渦の動的な状態（実機・オフラインシミュレーション共通） */
export type CycloneDynamics = Pick<
  CycloneHookshotState,
  | "phase"
  | "initialRadius"
  | "homeRadius"
  | "baseMomentum"
  | "brakeFactor"
  | "targetRadius"
  | "targetHeight"
  | "lastIntendedSwirl"
  | "cannonRadius"
  | "cannonSwirlSpeed"
  | "cannonLaunchSpeed"
  | "cannonTicks"
  | "ticksActive"
>;

export type CycloneTickEvent =
  | "none"
  | "fling"
  | "wallDrain"
  | "cannonFire"
  | "cannonExit"
  | "cannonStall";

export interface CycloneTickInput {
  jump: boolean;
  sneak: boolean;
}

/** 今のまま目の範囲まで絞った場合に予測される結末（漏斗パーティクルの色分け用） */
export type CycloneOutlook = "cannon" | "fling" | "weak";

// ---------------------------------------------------------------------------
// 接続: 柱の向き
// ---------------------------------------------------------------------------

/**
 * 柱の向き（中心軸）を3ルールで決めます。
 * 1. 底面半径の外なら接続しない（呼び出し側で判定）
 * 2. 仰角 θ をそのまま使い、底面がアンカーとプレイヤーを含むように傾ける
 *    N = cosθ・上 − sinθ・（プレイヤー側の水平方向）
 * 3. ブロックの底面に刺した場合は上下逆転
 * 水平距離がほぼ 0 の場合は、視線の水平方向へ倒れるように補完します。
 */
export function computeCycloneAxis(
  rel: Vector3,
  viewDir: Vector3,
  isBottomFace: boolean,
): Vector3 {
  const horizDist = Math.hypot(rel.x, rel.z);
  let hHat: Vector3;
  if (horizDist > 0.05) {
    hHat = { x: rel.x / horizDist, y: 0, z: rel.z / horizDist };
  } else {
    const viewH = Math.hypot(viewDir.x, viewDir.z);
    hHat =
      viewH > EPSILON
        ? { x: -viewDir.x / viewH, y: 0, z: -viewDir.z / viewH }
        : { x: 1, y: 0, z: 0 };
  }
  const theta = Math.atan2(rel.y, horizDist);
  const axis = Vector3Utils.normalize({
    x: -Math.sin(theta) * hHat.x,
    y: Math.cos(theta),
    z: -Math.sin(theta) * hHat.z,
  });
  return isBottomFace ? Vector3Utils.scale(axis, -1) : axis;
}

/**
 * 中心軸 N に直交する任意の基準単位ベクトルを1つ生成します。
 */
export function getFallbackPerpDir(axisNormal: Vector3): Vector3 {
  const ref = Math.abs(axisNormal.y) < 0.9 ? UP : { x: 1, y: 0, z: 0 };
  return Vector3Utils.normalize(Vector3Utils.cross(axisNormal, ref));
}

/**
 * 突入時の速度（または視線方向）から中心軸 N まわりの回転方向符号 (+1 / -1) を決定します。
 */
export function resolveCycloneSpinSign(
  axisNormal: Vector3,
  radialDir: Vector3,
  velocity: Vector3,
  viewDir: Vector3,
  deadzone: number,
): number {
  const baseTangent = Vector3Utils.normalize(
    Vector3Utils.cross(axisNormal, radialDir),
  );
  const velSwirl = Vector3Utils.dot(velocity, baseTangent);
  if (Math.abs(velSwirl) > deadzone) {
    return velSwirl >= 0 ? 1 : -1;
  }
  const viewSwirl = Vector3Utils.dot(viewDir, baseTangent);
  if (Math.abs(viewSwirl) > EPSILON) {
    return viewSwirl >= 0 ? 1 : -1;
  }
  return 1;
}

/**
 * 現在のプレイヤー位置と中心軸 N から、軸方向距離・回転半径・動径/接線方向を評価します。
 */
export function evaluateCycloneFrame(
  playerPos: Vector3,
  anchor: Vector3,
  axisNormal: Vector3,
  spinSign: number,
  lastPerpDir: Vector3,
): CycloneFrame {
  const rel = Vector3Utils.subtract(playerPos, anchor);
  const axialDist = Vector3Utils.dot(rel, axisNormal);
  const perpVec = Vector3Utils.subtract(
    rel,
    Vector3Utils.scale(axisNormal, axialDist),
  );
  const perpDist = Vector3Utils.magnitude(perpVec);

  const radialDir =
    perpDist > EPSILON
      ? Vector3Utils.scale(perpVec, 1 / perpDist)
      : Vector3Utils.normalize(lastPerpDir);

  const rawTangent = Vector3Utils.cross(axisNormal, radialDir);
  const tangentMag = Vector3Utils.magnitude(rawTangent);
  const tangentDir =
    tangentMag > EPSILON
      ? Vector3Utils.scale(rawTangent, spinSign / tangentMag)
      : getFallbackPerpDir(axisNormal);

  return { axialDist, perpDist, radialDir, tangentDir };
}

// ---------------------------------------------------------------------------
// 接続時の初期状態
// ---------------------------------------------------------------------------

/**
 * 初期速度 = min(上限, 最小 + 係数 × √(突入時の接線速度))。止まって刺しても最小速度で回る。
 */
export function calculateInitialSpeed(
  entryTangentSpeed: number,
  physics: CyclonePhysicsConfig,
): number {
  return Math.min(
    physics.initialSpeedMax,
    physics.initialSpeedMin +
      physics.entrySpeedGain * Math.sqrt(Math.max(0, entryTangentSpeed)),
  );
}

/**
 * 接続時の初期状態を作ります。基準の角運動量 L0 = 初期速度 × 初期半径。
 * 動径方向の突入速度は打ち消す（初期実装）。
 */
export function createCycloneDynamics(
  perpDist: number,
  axialDist: number,
  entryTangentSpeed: number,
  physics: CyclonePhysicsConfig,
): CycloneDynamics {
  const initialRadius = Math.max(physics.minRadius * 2, perpDist);
  return {
    phase: "swirl",
    initialRadius,
    homeRadius: initialRadius * physics.autoShrinkRatio,
    baseMomentum:
      calculateInitialSpeed(entryTangentSpeed, physics) * initialRadius,
    brakeFactor: 1,
    targetRadius: initialRadius,
    // 地面に衝突しないよう、接続した瞬間から自動上昇分を目標高度に含める
    targetHeight: Math.max(0, axialDist) + physics.autoLiftHeight,
    lastIntendedSwirl: 0,
    cannonRadius: 0,
    cannonSwirlSpeed: 0,
    cannonLaunchSpeed: 0,
    cannonTicks: 0,
    ticksActive: 0,
  };
}

// ---------------------------------------------------------------------------
// 派生量
// ---------------------------------------------------------------------------

function calcRadius(perpDist: number, physics: CyclonePhysicsConfig): number {
  return Math.max(physics.minCalcRadius, perpDist);
}

/** 実効の角運動量 = 基準 × ブレーキ係数。 */
export function calculateEffectiveMomentum(state: CycloneDynamics): number {
  return state.baseMomentum * state.brakeFactor;
}

/** 内部の回転速度 v = L / r（上限なし。吹き飛びの判定に使う）。 */
export function calculateInternalSpeed(
  momentum: number,
  radius: number,
  physics: CyclonePhysicsConfig,
): number {
  return momentum / calcRadius(radius, physics);
}

/** 実際にプレイヤーを動かす回転速度 = min(内部速度, 角速度上限 × 半径)。 */
export function calculateAppliedSwirl(
  momentum: number,
  radius: number,
  physics: CyclonePhysicsConfig,
): number {
  const r = calcRadius(radius, physics);
  return Math.min(momentum / r, physics.maxOmega * r);
}

/** 目の範囲 = max(下限, 初期半径 × 比率)。初期半径だけで決まる。 */
export function calculateEyeRadius(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  return Math.max(physics.eyeMinRadius, state.initialRadius * physics.eyeRatio);
}

/** 閾値までの近さ（内部速度 / 閾値速度）。 */
export function calculateCycloneLimitRatio(
  state: CycloneDynamics,
  perpDist: number,
  physics: CyclonePhysicsConfig,
): number {
  return (
    calculateInternalSpeed(calculateEffectiveMomentum(state), perpDist, physics) /
    physics.critSpeed
  );
}

/** 今のまま目の範囲まで絞った場合に予測される結末。 */
export function predictCycloneOutlook(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
  weakSpeedRatio: number,
): CycloneOutlook {
  const momentum = calculateEffectiveMomentum(state);
  const eye = calculateEyeRadius(state, physics);
  if (calculateInternalSpeed(momentum, eye, physics) >= physics.critSpeed) {
    return "fling";
  }
  if (
    calculateAppliedSwirl(momentum, eye, physics) <
    physics.critSpeed * weakSpeedRatio
  ) {
    return "weak";
  }
  return "cannon";
}

/** 風柱の高さ（巨大台風ほど高い）。 */
export function calculateColumnHeight(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  return Math.max(
    physics.columnBaseHeight,
    physics.columnRadiusRatio * state.initialRadius,
  );
}

/** 大きさの係数 = clamp(√(初期半径 / 基準), 最小, 最大)。 */
export function calculateSizeFactor(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  return Math.max(
    physics.sizeMinFactor,
    Math.min(
      physics.sizeMaxFactor,
      Math.sqrt(state.initialRadius / physics.sizeRefRadius),
    ),
  );
}

/** 発射速度 = min(上限, 確定時の回転速度 × 倍率 × 大きさの係数)。 */
export function calculateLaunchSpeed(
  lockSwirlSpeed: number,
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  return Math.min(
    physics.launchSpeedCap,
    lockSwirlSpeed *
      physics.launchMultiplier *
      calculateSizeFactor(state, physics),
  );
}

// ---------------------------------------------------------------------------
// 1tick 分の状態更新（イベント判定）
// ---------------------------------------------------------------------------

/** 大砲発射直後、失速判定を行わない猶予tick */
const CANNON_STALL_ARM_TICKS = 3;
/** 壁との接触判定を行う最低の意図速度 */
const WALL_MIN_INTENDED_SWIRL = 0.1;

/**
 * 渦の状態を1tick進め、発生したイベントを返します（state を直接更新します）。
 */
export function stepCycloneState(
  state: CycloneDynamics,
  frame: CycloneFrame,
  velocity: Vector3,
  axisNormal: Vector3,
  input: CycloneTickInput,
  physics: CyclonePhysicsConfig,
): CycloneTickEvent {
  state.ticksActive += 1;

  // ---- 段階B: 大砲（発射 → 回転 → 安定） ----
  if (state.phase === "cannon") {
    state.cannonTicks += 1;
    const height = calculateColumnHeight(state, physics);
    if (frame.axialDist >= height + physics.spinBrakeDistance) {
      return "cannonExit";
    }
    const vAxial = Vector3Utils.dot(velocity, axisNormal);
    if (state.cannonTicks > CANNON_STALL_ARM_TICKS && vAxial <= 0) {
      return "cannonStall";
    }
    return "none";
  }

  // ---- 段階A: 旋回 ----
  const r = calcRadius(frame.perpDist, physics);
  const columnHeight = calculateColumnHeight(state, physics);

  // ブレーキ（Shift）は自動動作中も効く
  if (input.sneak) {
    state.brakeFactor = Math.max(
      physics.brakeMin,
      state.brakeFactor - physics.brakeRate,
    );
  } else {
    state.brakeFactor = Math.min(
      1,
      state.brakeFactor + physics.brakeRecoverRate,
    );
  }

  // 接続直後の自動動作: 数ブロック浮き上がり、半径を少し縮める（判定なし）
  if (state.ticksActive <= physics.autoTicks) {
    const t = state.ticksActive / physics.autoTicks;
    state.targetRadius =
      state.initialRadius + (state.homeRadius - state.initialRadius) * t;
    state.lastIntendedSwirl = calculateAppliedSwirl(
      calculateEffectiveMomentum(state),
      r,
      physics,
    );
    return "none";
  }

  // 壁がエネルギーを奪う: 実際の回転速度が意図より大きく遅ければ、内部速度を実速度の側へ引き下げる
  const actualSwirl = Vector3Utils.dot(velocity, frame.tangentDir);
  if (
    state.lastIntendedSwirl > WALL_MIN_INTENDED_SWIRL &&
    actualSwirl < state.lastIntendedSwirl * physics.wallContactRatio
  ) {
    let v = calculateEffectiveMomentum(state) / r;
    v += (Math.max(0, actualSwirl) - v) * physics.wallDrainRate;
    state.baseMomentum = (v * r) / Math.max(EPSILON, state.brakeFactor);
    if (v <= physics.wallDetachSpeed) return "wallDrain";
    // 壁に押し付けられている間は Jump と結末の判定を受け付けない
    state.lastIntendedSwirl = calculateAppliedSwirl(
      calculateEffectiveMomentum(state),
      r,
      physics,
    );
    return "none";
  }

  // Jump: 絞って昇る（角運動量は変えない）。離すと半径だけ帰着半径へ戻り、高さは保つ
  if (input.jump) {
    state.targetRadius = Math.max(
      physics.minRadius,
      state.targetRadius * (1 - physics.shrinkRatio),
    );
    state.targetHeight = Math.min(
      columnHeight,
      state.targetHeight + physics.jumpLiftRate,
    );
  } else if (state.targetRadius < state.homeRadius) {
    state.targetRadius = Math.min(
      state.homeRadius,
      state.targetRadius +
        Math.max(
          0.02,
          (state.homeRadius - state.targetRadius) * physics.relaxRatio,
        ),
    );
  }

  const momentum = calculateEffectiveMomentum(state);
  const eyeRadius = calculateEyeRadius(state, physics);

  // 目の範囲に入った瞬間に大砲化。威力は確定時の回転速度（見た目の速さ）で決まる
  if (
    state.targetRadius <= eyeRadius &&
    frame.perpDist <= eyeRadius * physics.eyeEntryTolerance
  ) {
    state.phase = "cannon";
    state.cannonRadius = r;
    state.cannonSwirlSpeed = calculateAppliedSwirl(momentum, r, physics);
    state.cannonLaunchSpeed = calculateLaunchSpeed(
      state.cannonSwirlSpeed,
      state,
      physics,
    );
    state.targetRadius = r;
    state.cannonTicks = 0;
    return "cannonFire";
  }

  // 目の範囲の外で閾値を超えたら、接線方向へ吹き飛ぶ
  if (calculateInternalSpeed(momentum, r, physics) >= physics.critSpeed) {
    return "fling";
  }

  state.lastIntendedSwirl = calculateAppliedSwirl(momentum, r, physics);
  return "none";
}

// ---------------------------------------------------------------------------
// 1tick 分のインパルス
// ---------------------------------------------------------------------------

/**
 * 目標半径へのバネ速度を、1tick分の接線移動による外向きドリフトを補正して求めます。
 */
function calculateRadialVelocity(
  perpDist: number,
  targetRadius: number,
  swirl: number,
  physics: CyclonePhysicsConfig,
): number {
  const spring = Math.max(
    -physics.maxRadialSpeed,
    Math.min(
      physics.maxRadialSpeed,
      (targetRadius - perpDist) * physics.radiusSpring,
    ),
  );
  const goal = Math.max(0, perpDist + spring);
  return Math.sqrt(Math.max(0, goal * goal - swirl * swirl)) - perpDist;
}

function composeVelocity(
  frame: CycloneFrame,
  axisNormal: Vector3,
  swirl: number,
  radial: number,
  axial: number,
  gravityComp: Vector3,
): Vector3 {
  return {
    x:
      frame.tangentDir.x * swirl +
      frame.radialDir.x * radial +
      axisNormal.x * axial +
      gravityComp.x,
    y:
      frame.tangentDir.y * swirl +
      frame.radialDir.y * radial +
      axisNormal.y * axial +
      gravityComp.y,
    z:
      frame.tangentDir.z * swirl +
      frame.radialDir.z * radial +
      axisNormal.z * axial +
      gravityComp.z,
  };
}

/**
 * 現在の状態に応じた1tick分のインパルスを計算します。
 * - 旋回中: 重力の全成分を打ち消す
 * - 大砲中: 軸に垂直な重力成分だけを打ち消す（軸方向は自然な放物運動）
 */
export function calculateCycloneStateImpulse(
  state: CycloneDynamics,
  frame: CycloneFrame,
  velocity: Vector3,
  axisNormal: Vector3,
  physics: CyclonePhysicsConfig,
): Vector3 {
  const vAxial = Vector3Utils.dot(velocity, axisNormal);
  const g = physics.gravityPerTick;

  if (state.phase === "cannon") {
    // 発射: 確定した最初の tick に法線方向へ一度だけ大きく撃ち出す
    const axial =
      state.cannonTicks === 0
        ? Math.max(vAxial, state.cannonLaunchSpeed)
        : vAxial;

    // 回転: 半径を保つ。次のどちらかでブレーキをかけ、回転を 0 にする（安定）
    //  - 風柱の高さを超えた（spinBrakeDistance かけて 0 へ）
    //  - 軸方向の勢いが発射速度の cannonSpinHoldRatio を下回った（頂点で 0 になる）
    const height = calculateColumnHeight(state, physics);
    const heightBrake =
      frame.axialDist <= height
        ? 1
        : Math.max(
            0,
            1 -
              (frame.axialDist - height) /
                Math.max(EPSILON, physics.spinBrakeDistance),
          );
    const speedBrake =
      state.cannonTicks === 0
        ? 1
        : Math.max(
            0,
            Math.min(
              1,
              vAxial /
                Math.max(
                  EPSILON,
                  state.cannonLaunchSpeed * physics.cannonSpinHoldRatio,
                ),
            ),
          );
    const brake = Math.min(heightBrake, speedBrake);
    const swirl = state.cannonSwirlSpeed * brake;
    const radial =
      brake > 0
        ? calculateRadialVelocity(
            frame.perpDist,
            state.cannonRadius,
            swirl,
            physics,
          )
        : 0;

    const gAxial = g * axisNormal.y;
    const gravityComp: Vector3 = {
      x: -gAxial * axisNormal.x,
      y: g - gAxial * axisNormal.y,
      z: -gAxial * axisNormal.z,
    };
    const target = composeVelocity(
      frame,
      axisNormal,
      swirl,
      radial,
      axial,
      gravityComp,
    );
    return Vector3Utils.subtract(target, velocity);
  }

  // 旋回: 接線は実効の角運動量（上限付き）、半径はバネ、軸方向は目標高度へ
  const swirl = calculateAppliedSwirl(
    calculateEffectiveMomentum(state),
    frame.perpDist,
    physics,
  );
  const radial = calculateRadialVelocity(
    frame.perpDist,
    state.targetRadius,
    swirl,
    physics,
  );
  const goalAxial = Math.max(
    -physics.maxSinkSpeed,
    Math.min(
      physics.maxRiseSpeed,
      (state.targetHeight - frame.axialDist) * physics.heightSpring,
    ),
  );
  const accel = physics.axialAccel;
  const axial = vAxial + Math.max(-accel, Math.min(accel, goalAxial - vAxial));

  const target = composeVelocity(frame, axisNormal, swirl, radial, axial, {
    x: 0,
    y: g,
    z: 0,
  });
  return Vector3Utils.subtract(target, velocity);
}
