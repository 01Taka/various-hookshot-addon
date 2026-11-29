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
  | "angularMomentum"
  | "targetRadius"
  | "homeRadius"
  | "grip"
  | "lastIntendedSwirl"
  | "cannonRadius"
  | "cannonSwirlSpeed"
  | "cannonRadiusScale"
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
// 共通の派生量
// ---------------------------------------------------------------------------

function calcRadius(perpDist: number, physics: CyclonePhysicsConfig): number {
  return Math.max(physics.minCalcRadius, perpDist);
}

/** 角運動量と半径から接線速度（上限付き）を計算します。 */
export function calculateSwirlSpeed(
  angularMomentum: number,
  radius: number,
  physics: CyclonePhysicsConfig,
): number {
  return Math.min(
    physics.maxSwirlSpeed,
    angularMomentum / calcRadius(radius, physics),
  );
}

/** 角運動量と半径から遠心加速度を計算します。 */
export function calculateCycloneCentrifugalAccel(
  angularMomentum: number,
  radius: number,
  physics: CyclonePhysicsConfig,
): number {
  const v = calculateSwirlSpeed(angularMomentum, radius, physics);
  return (v * v) / calcRadius(radius, physics);
}

/**
 * 目の半径: max(最小値, 帰着半径 × 比率, 角運動量 / 最高速度)。
 * - 帰着半径 × 比率: 台風の大きさに応じた目の下限（中〜巨大台風でも目まで持たせられる）
 * - 角運動量 / 最高速度: 絞って接線速度が上限に達した半径（エネルギーが多いほど大きい）
 */
export function calculateEyeRadius(
  angularMomentum: number,
  homeRadius: number,
  physics: CyclonePhysicsConfig,
): number {
  return Math.max(
    physics.minEyeRadius,
    homeRadius * physics.eyeHomeRatio,
    angularMomentum / physics.maxSwirlSpeed,
  );
}

/** 半径スケール（帰着半径 / 目標半径 のべき、1〜上限）。 */
export function calculateRadiusScale(
  homeRadius: number,
  targetRadius: number,
  physics: CyclonePhysicsConfig,
): number {
  const raw = Math.pow(
    homeRadius / Math.max(EPSILON, targetRadius),
    physics.radiusScaleExponent,
  );
  return Math.max(1, Math.min(physics.maxRadiusScale, raw));
}

/** 風柱の高さ（巨大台風ほど高く、絞るほど伸びる）。 */
export function calculateColumnHeight(
  homeRadius: number,
  radiusScale: number,
  physics: CyclonePhysicsConfig,
): number {
  return (
    Math.max(physics.columnBaseHeight, physics.columnRadiusRatio * homeRadius) *
    radiusScale
  );
}

/**
 * エネルギー割合 (0.0 -> 1.0)。
 * 0 は風の供給速度のみ、1 は帰着半径でちょうど飛び出す限界（または最高速度）の接線速度です。
 */
export function calculateCycloneEnergyRatio(
  swirlSpeed: number,
  homeRadius: number,
  physics: CyclonePhysicsConfig,
): number {
  const limit = Math.min(
    physics.maxSwirlSpeed,
    Math.sqrt(physics.baseGrip * homeRadius),
  );
  const span = Math.max(EPSILON, limit - physics.windSpeed);
  return Math.max(0, Math.min(1, (swirlSpeed - physics.windSpeed) / span));
}

/**
 * 限界までの近さ（遠心加速度 / 保持力）。
 * 絞っている間は目の半径での値も先読みし、大きい方を返します。
 */
export function calculateCycloneLimitRatio(
  state: CycloneDynamics,
  perpDist: number,
  isNarrowing: boolean,
  physics: CyclonePhysicsConfig,
): number {
  const current = calculateCycloneCentrifugalAccel(
    state.angularMomentum,
    perpDist,
    physics,
  );
  const eyeRadius = calculateEyeRadius(state.angularMomentum, state.homeRadius, physics);
  const aheadRadius = isNarrowing
    ? eyeRadius
    : Math.max(state.targetRadius, eyeRadius);
  const ahead = calculateCycloneCentrifugalAccel(
    state.angularMomentum,
    aheadRadius,
    physics,
  );
  return Math.max(current, ahead) / Math.max(EPSILON, state.grip);
}

/**
 * 旋回中の釣り合い高度（軸方向距離）。風柱の高さの 40%〜90% をエネルギー割合で補間します。
 */
export function calculateCycloneBalanceHeight(
  state: CycloneDynamics,
  swirlSpeed: number,
  physics: CyclonePhysicsConfig,
): number {
  const radiusScale = calculateRadiusScale(
    state.homeRadius,
    state.targetRadius,
    physics,
  );
  const energy = calculateCycloneEnergyRatio(
    swirlSpeed,
    state.homeRadius,
    physics,
  );
  const ratio =
    physics.balanceMinRatio +
    (physics.balanceMaxRatio - physics.balanceMinRatio) * energy;
  return calculateColumnHeight(state.homeRadius, radiusScale, physics) * ratio;
}

/**
 * 風柱の上端の高さ（大砲中は確定時の半径スケールで固定）。
 */
export function calculateStateColumnHeight(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  const scale =
    state.phase === "cannon"
      ? state.cannonRadiusScale
      : calculateRadiusScale(state.homeRadius, state.targetRadius, physics);
  return calculateColumnHeight(state.homeRadius, scale, physics);
}

// ---------------------------------------------------------------------------
// 1tick 分の状態更新（イベント判定）
// ---------------------------------------------------------------------------

/** 接続直後、目への到達（大砲確定）を受け付けない猶予tick */
const CANNON_ARM_TICKS = 5;
/** 接続直後、遠心力による飛び出し・壁接触を判定しない猶予tick */
const CHECK_ARM_TICKS = 2;
/** 大砲確定直後、失速判定を行わない猶予tick */
const CANNON_STALL_ARM_TICKS = 3;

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

  // ---- 段階B: 大砲 ----
  if (state.phase === "cannon") {
    state.cannonTicks += 1;
    if (frame.axialDist >= calculateStateColumnHeight(state, physics)) {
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
  let v = state.angularMomentum / r;

  // 壁がエネルギーを奪う: 実際の接線速度が意図より大きく遅ければ、内部の速度を実速度の側へ引き下げる
  const actualSwirl = Vector3Utils.dot(velocity, frame.tangentDir);
  const inWallContact =
    state.ticksActive > CHECK_ARM_TICKS &&
    state.lastIntendedSwirl > physics.windSpeed &&
    actualSwirl < state.lastIntendedSwirl * physics.wallContactRatio;

  if (inWallContact) {
    v += (Math.max(0, actualSwirl) - v) * physics.wallDrainRate;
    state.angularMomentum = v * r;
    if (v <= physics.wallDetachSpeed) return "wallDrain";
    // 壁に押し付けられている間は入力・飛び出し・大砲確定を受け付けない
    state.lastIntendedSwirl = calculateSwirlSpeed(
      state.angularMomentum,
      r,
      physics,
    );
    return "none";
  }

  // エネルギー: 風の供給速度を超えた分は時間で減衰し、Jump で加算する
  // （Shift で絞っている間は渦が締まってエネルギーが保たれ、減衰しない）
  if (!input.sneak) {
    v =
      physics.windSpeed +
      Math.max(0, v - physics.windSpeed) * physics.speedDecay;
  }
  if (input.jump) v += physics.jumpSpeedRate;
  v = Math.min(physics.maxSwirlSpeed, Math.max(physics.windSpeed, v));
  state.angularMomentum = v * r;

  // 半径: Shift で半径に比例して絞り、離すと帰着半径へ戻る
  const minTarget = physics.minEyeRadius * 0.5;
  if (input.sneak) {
    state.targetRadius = Math.max(
      minTarget,
      state.targetRadius * (1 - physics.shrinkRatio),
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

  // 目: 保持力を超えずに目の半径まで絞り切ったら、大砲が確定する
  const eyeRadius = calculateEyeRadius(state.angularMomentum, state.homeRadius, physics);
  if (
    state.ticksActive >= CANNON_ARM_TICKS &&
    state.targetRadius <= eyeRadius &&
    frame.perpDist <= eyeRadius * physics.eyeEntryTolerance
  ) {
    state.phase = "cannon";
    state.cannonRadius = eyeRadius;
    state.cannonSwirlSpeed = calculateSwirlSpeed(
      state.angularMomentum,
      eyeRadius,
      physics,
    );
    state.cannonRadiusScale = calculateRadiusScale(
      state.homeRadius,
      eyeRadius,
      physics,
    );
    state.targetRadius = eyeRadius;
    state.cannonTicks = 0;
    return "cannonFire";
  }

  // 遠心力が保持力を超えたら、接線方向へ外に飛び出す（目の内側は安全地帯）
  if (
    state.ticksActive > CHECK_ARM_TICKS &&
    frame.perpDist > eyeRadius &&
    calculateCycloneCentrifugalAccel(state.angularMomentum, frame.perpDist, physics) >
      state.grip
  ) {
    return "fling";
  }

  state.lastIntendedSwirl = calculateSwirlSpeed(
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
  gravityComp: number,
): Vector3 {
  return {
    x:
      frame.tangentDir.x * swirl +
      frame.radialDir.x * radial +
      axisNormal.x * axial,
    y:
      frame.tangentDir.y * swirl +
      frame.radialDir.y * radial +
      axisNormal.y * axial +
      gravityComp,
    z:
      frame.tangentDir.z * swirl +
      frame.radialDir.z * radial +
      axisNormal.z * axial,
  };
}

/**
 * 現在の状態に応じた1tick分のインパルスを計算します。重力は全成分を打ち消します。
 */
export function calculateCycloneStateImpulse(
  state: CycloneDynamics,
  frame: CycloneFrame,
  velocity: Vector3,
  axisNormal: Vector3,
  physics: CyclonePhysicsConfig,
): Vector3 {
  const vAxial = Vector3Utils.dot(velocity, axisNormal);

  if (state.phase === "cannon") {
    // 大砲: 目の半径と接線速度を保ったまま軸方向へ加速し、上端の手前で回転を 0 へ減衰させる
    const height = calculateStateColumnHeight(state, physics);
    const fadeStart = height * physics.cannonSpinFadeRatio;
    const spinFade =
      frame.axialDist <= fadeStart
        ? 1
        : Math.max(
            0,
            1 -
              (frame.axialDist - fadeStart) /
                Math.max(EPSILON, height - fadeStart),
          );
    const swirl = state.cannonSwirlSpeed * spinFade;
    const radial = calculateRadialVelocity(
      frame.perpDist,
      state.cannonRadius,
      swirl,
      physics,
    );
    const maxAxial = Math.min(
      physics.cannonSpeedCap,
      state.cannonSwirlSpeed * physics.cannonSpeedMultiplier,
    );
    const axial = Math.min(
      Math.max(maxAxial, vAxial),
      vAxial + physics.cannonAccel * state.cannonRadiusScale,
    );
    const target = composeVelocity(
      frame,
      axisNormal,
      swirl,
      radial,
      axial,
      physics.gravityPerTick,
    );
    return Vector3Utils.subtract(target, velocity);
  }

  // 旋回: 接線は角運動量、半径はバネ、軸方向は釣り合い高度へ
  const swirl = calculateSwirlSpeed(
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

  const radiusScale = calculateRadiusScale(
    state.homeRadius,
    state.targetRadius,
    physics,
  );
  const energy = calculateCycloneEnergyRatio(swirl, state.homeRadius, physics);
  const balanceHeight = calculateCycloneBalanceHeight(state, swirl, physics);
  const maxRise =
    radiusScale * (physics.riseBaseSpeed + physics.riseEnergySpeed * energy);
  const goalAxial = Math.max(
    -physics.maxSinkSpeed,
    Math.min(
      maxRise,
      (balanceHeight - frame.axialDist) * physics.balanceSpring,
    ),
  );
  const accel = physics.axialAccel * radiusScale;
  const axial = vAxial + Math.max(-accel, Math.min(accel, goalAxial - vAxial));

  const target = composeVelocity(
    frame,
    axisNormal,
    swirl,
    radial,
    axial,
    physics.gravityPerTick,
  );
  return Vector3Utils.subtract(target, velocity);
}

// ---------------------------------------------------------------------------
// 接続時の初期状態
// ---------------------------------------------------------------------------

/**
 * 接続時の初期状態を作ります。
 * - 帰着半径 = max(基本半径, 刺した時の回転半径)
 * - 初期エネルギー = 突入時の接線速度（下限は風の供給速度）
 * - 保持力 = 基本値 + 突入時の接線速度 × 係数
 */
export function createCycloneDynamics(
  perpDist: number,
  entryTangentSpeed: number,
  physics: CyclonePhysicsConfig,
): CycloneDynamics {
  const homeRadius = Math.max(physics.baseRadius, perpDist);
  const tangent = Math.max(0, entryTangentSpeed);
  const v0 = Math.min(
    physics.maxSwirlSpeed,
    Math.max(physics.windSpeed, tangent),
  );
  return {
    phase: "swirl",
    angularMomentum: v0 * calcRadius(perpDist, physics),
    targetRadius: homeRadius,
    homeRadius,
    grip: Math.min(
      physics.maxGrip,
      physics.baseGrip + tangent * physics.entryGripGain,
    ),
    lastIntendedSwirl: 0,
    cannonRadius: 0,
    cannonSwirlSpeed: 0,
    cannonRadiusScale: 1,
    cannonTicks: 0,
    ticksActive: 0,
  };
}
