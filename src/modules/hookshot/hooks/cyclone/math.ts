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
  | "initialMomentum"
  | "angularMomentum"
  | "targetRadius"
  | "lastIntendedSwirl"
  | "cannonRadius"
  | "cannonMomentum"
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

/** 予測される結末（漏斗パーティクルの色分け用） */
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
 * 突入時の接線速度から初期角速度を求めます（ベースは下限・上限付き、小数乗で伸びを抑える）。
 */
export function calculateInitialOmega(
  entryTangentSpeed: number,
  physics: CyclonePhysicsConfig,
): number {
  const base = Math.max(
    physics.baseMin,
    Math.min(physics.baseMax, Math.max(0, entryTangentSpeed)),
  );
  return (
    physics.omegaScale *
    Math.pow(base / physics.baseMin, physics.omegaExponent)
  );
}

/**
 * 接続時の初期状態を作ります。角運動量 L0 = r0² × ω0。
 * 動径方向の突入速度は打ち消す（初期実装）。
 */
export function createCycloneDynamics(
  perpDist: number,
  entryTangentSpeed: number,
  physics: CyclonePhysicsConfig,
): CycloneDynamics {
  const initialRadius = Math.max(physics.minRadius, perpDist);
  const omega = calculateInitialOmega(entryTangentSpeed, physics);
  const momentum = initialRadius * initialRadius * omega;
  return {
    phase: "swirl",
    initialRadius,
    initialMomentum: momentum,
    angularMomentum: momentum,
    targetRadius: initialRadius,
    lastIntendedSwirl: 0,
    cannonRadius: 0,
    cannonMomentum: 0,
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

/** 内部の接線速度 v = L / r（上限なし。判定・威力に使う）。 */
export function calculateInternalSpeed(
  angularMomentum: number,
  radius: number,
  physics: CyclonePhysicsConfig,
): number {
  return angularMomentum / calcRadius(radius, physics);
}

/** 実際にプレイヤーを動かす接線速度 = min(内部速度, 角速度上限 × 半径)。 */
export function calculateAppliedSwirl(
  angularMomentum: number,
  radius: number,
  physics: CyclonePhysicsConfig,
): number {
  const r = calcRadius(radius, physics);
  return Math.min(angularMomentum / r, physics.maxOmega * r);
}

/** 目の範囲 = max(下限, 初期半径 × 比率)。初期半径だけで決まる。 */
export function calculateEyeRadius(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  return Math.max(
    physics.eyeMinRadius,
    state.initialRadius * physics.eyeRatio,
  );
}

/** 閾値速度に達する回転半径 = L / 閾値速度（このまま絞った時に結末が決まる半径）。 */
export function calculateHitRadius(
  angularMomentum: number,
  physics: CyclonePhysicsConfig,
): number {
  return angularMomentum / physics.critSpeed;
}

/** 現在の角運動量のまま絞った場合に予測される結末。 */
export function predictCycloneOutlook(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): CycloneOutlook {
  const hit = calculateHitRadius(state.angularMomentum, physics);
  if (hit > calculateEyeRadius(state, physics)) return "fling";
  if (hit < physics.minRadius) return "weak";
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

/** エネルギー割合 = (L / 初期半径) / 閾値速度（初期半径で回った時の内部速度の、閾値に対する割合）。 */
export function calculateCycloneEnergyRatio(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  return Math.max(
    0,
    Math.min(
      1,
      state.angularMomentum / state.initialRadius / physics.critSpeed,
    ),
  );
}

/** 旋回中の釣り合い高度。風柱の高さの 40%〜90% をエネルギー割合で補間します。 */
export function calculateCycloneBalanceHeight(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  const ratio =
    physics.balanceMinRatio +
    (physics.balanceMaxRatio - physics.balanceMinRatio) *
      calculateCycloneEnergyRatio(state, physics);
  return calculateColumnHeight(state, physics) * ratio;
}

/** 閾値までの近さ（内部速度 / 閾値速度）。 */
export function calculateCycloneLimitRatio(
  state: CycloneDynamics,
  perpDist: number,
  physics: CyclonePhysicsConfig,
): number {
  return (
    calculateInternalSpeed(state.angularMomentum, perpDist, physics) /
    physics.critSpeed
  );
}

/** 大砲の発射速度 = min(上限, 係数 × 確定時の角運動量)。 */
export function calculateLaunchSpeed(
  momentum: number,
  physics: CyclonePhysicsConfig,
): number {
  return Math.min(
    physics.launchSpeedCap,
    physics.launchPerMomentum * momentum,
  );
}

// ---------------------------------------------------------------------------
// 1tick 分の状態更新（イベント判定）
// ---------------------------------------------------------------------------

/** 接続直後、壁接触を判定しない猶予tick */
const WALL_ARM_TICKS = 2;
/** 大砲発射直後、失速判定を行わない猶予tick */
const CANNON_STALL_ARM_TICKS = 3;
/** 壁との接触判定を行う最低の意図速度 */
const WALL_MIN_INTENDED_SWIRL = 0.05;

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

  // 壁がエネルギーを奪う: 実際の接線速度が意図より大きく遅ければ、内部の速度を実速度の側へ引き下げる
  const actualSwirl = Vector3Utils.dot(velocity, frame.tangentDir);
  if (
    state.ticksActive > WALL_ARM_TICKS &&
    state.lastIntendedSwirl > WALL_MIN_INTENDED_SWIRL &&
    actualSwirl < state.lastIntendedSwirl * physics.wallContactRatio
  ) {
    let v = state.angularMomentum / r;
    v += (Math.max(0, actualSwirl) - v) * physics.wallDrainRate;
    state.angularMomentum = v * r;
    if (v <= physics.wallDetachSpeed) return "wallDrain";
    // 壁に押し付けられている間は入力・結末の判定を受け付けない
    state.lastIntendedSwirl = calculateAppliedSwirl(
      state.angularMomentum,
      r,
      physics,
    );
    return "none";
  }

  // Jump: 半径だけを絞る（角運動量は変えない）。離すと初期半径へ戻る
  if (input.jump) {
    state.targetRadius = Math.max(
      physics.minRadius,
      state.targetRadius * (1 - physics.shrinkRatio),
    );
  } else if (state.targetRadius < state.initialRadius) {
    state.targetRadius = Math.min(
      state.initialRadius,
      state.targetRadius +
        Math.max(
          0.02,
          (state.initialRadius - state.targetRadius) * physics.relaxRatio,
        ),
    );
  }

  // Shift: 角運動量だけを足す（半径は変えない）。離すと初期の角運動量へ戻る（超過分のみ）
  if (input.sneak) {
    state.angularMomentum += physics.shiftSpeedRate * r;
  } else if (state.angularMomentum > state.initialMomentum) {
    state.angularMomentum =
      state.initialMomentum +
      (state.angularMomentum - state.initialMomentum) *
        (1 - physics.shiftRelaxRatio);
  }

  // 閾値: 内部速度が閾値に達した半径で結末を分ける
  if (calculateInternalSpeed(state.angularMomentum, r, physics) >= physics.critSpeed) {
    if (frame.perpDist > calculateEyeRadius(state, physics)) {
      return "fling";
    }
    state.phase = "cannon";
    state.cannonRadius = r;
    state.cannonMomentum = state.angularMomentum;
    state.targetRadius = r;
    state.cannonTicks = 0;
    return "cannonFire";
  }

  state.lastIntendedSwirl = calculateAppliedSwirl(
    state.angularMomentum,
    r,
    physics,
  );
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
        ? Math.max(vAxial, calculateLaunchSpeed(state.cannonMomentum, physics))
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
    const launch = calculateLaunchSpeed(state.cannonMomentum, physics);
    const speedBrake =
      state.cannonTicks === 0
        ? 1
        : Math.max(
            0,
            Math.min(
              1,
              vAxial /
                Math.max(EPSILON, launch * physics.cannonSpinHoldRatio),
            ),
          );
    const brake = Math.min(heightBrake, speedBrake);
    const swirl =
      calculateAppliedSwirl(state.cannonMomentum, state.cannonRadius, physics) *
      brake;
    const radial =
      brake > 0
        ? calculateRadialVelocity(
            frame.perpDist,
            state.cannonRadius,
            swirl,
            physics,
          )
        : 0;

    const gUp = g * UP.y;
    const gAxial = gUp * axisNormal.y;
    const gravityComp: Vector3 = {
      x: -gAxial * axisNormal.x,
      y: gUp - gAxial * axisNormal.y,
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

  // 旋回: 接線は角運動量（上限付き）、半径はバネ、軸方向は釣り合い高度へ
  const swirl = calculateAppliedSwirl(
    state.angularMomentum,
    frame.perpDist,
    physics,
  );
  const radial = calculateRadialVelocity(
    frame.perpDist,
    state.targetRadius,
    swirl,
    physics,
  );

  const energy = calculateCycloneEnergyRatio(state, physics);
  const balanceHeight = calculateCycloneBalanceHeight(state, physics);
  const maxRise = physics.riseBaseSpeed + physics.riseEnergySpeed * energy;
  const goalAxial = Math.max(
    -physics.maxSinkSpeed,
    Math.min(
      maxRise,
      (balanceHeight - frame.axialDist) * physics.balanceSpring,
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
