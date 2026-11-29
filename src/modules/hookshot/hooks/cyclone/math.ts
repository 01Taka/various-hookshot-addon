import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { EPSILON } from "../../constants";
import {
  CycloneHookshotState,
  CycloneLaunchState,
  CyclonePhysicsConfig,
} from "./type";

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
  | "angularMomentum"
  | "holdSpeed"
  | "zoneSpeedCap"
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
  | "bottomBreach"
  | "cannonFire";

export interface CycloneTickInput {
  jump: boolean;
  sneak: boolean;
}

/** 今のまま保持点まで絞った場合に予測される結末（漏斗パーティクルの色分け用） */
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
 * 接続時の初期状態を作ります。角運動量 L = 初期速度 × 初期半径。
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
    angularMomentum:
      calculateInitialSpeed(entryTangentSpeed, physics) * initialRadius,
    holdSpeed: 0,
    zoneSpeedCap: 0,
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

/** 目 = clamp(初期半径 × 比率, 下限, 上限)。ここに入った瞬間に大砲化。 */
export function calculateEyeRadius(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  return Math.max(
    physics.eyeMinRadius,
    Math.min(physics.eyeMaxRadius, state.initialRadius * physics.eyeRatio),
  );
}

/** 保持点 = max(目 + 余白, 初期半径 × 比率)。ここより内側では回転速度が上がらない。 */
export function calculateHoldRadius(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  return Math.max(
    calculateEyeRadius(state, physics) + physics.holdEyeMargin,
    state.initialRadius * physics.holdRatio,
  );
}

/** 現在の回転速度（保持中は保持速度、それ以外は L / r）。 */
export function calculateCurrentSpeed(
  state: CycloneDynamics,
  perpDist: number,
  physics: CyclonePhysicsConfig,
): number {
  return state.holdSpeed > 0
    ? state.holdSpeed
    : calculateInternalSpeed(state.angularMomentum, perpDist, physics);
}

/** 閾値までの近さ（現在の回転速度 / 閾値速度）。 */
export function calculateCycloneLimitRatio(
  state: CycloneDynamics,
  perpDist: number,
  physics: CyclonePhysicsConfig,
): number {
  return calculateCurrentSpeed(state, perpDist, physics) / physics.critSpeed;
}

/**
 * 今のまま Jump で保持点まで絞った場合に予測される結末。
 * 保持中なら保持速度、それ以外は保持点での回転速度（L / 保持点）で判定する。
 */
export function predictCycloneOutlook(
  state: CycloneDynamics,
  perpDist: number,
  physics: CyclonePhysicsConfig,
  weakSpeedRatio: number,
): CycloneOutlook {
  const holdRadius = calculateHoldRadius(state, physics);
  const speedAtHold =
    state.holdSpeed > 0
      ? state.holdSpeed
      : calculateInternalSpeed(
          state.angularMomentum,
          Math.min(perpDist, holdRadius),
          physics,
        );
  if (speedAtHold >= physics.critSpeed) return "fling";
  if (speedAtHold < physics.critSpeed * weakSpeedRatio) return "weak";
  return "cannon";
}

/** 台風の高さ（Jump で上昇できる上限）= max(下限, 初期半径 × 係数)。 */
export function calculateColumnHeight(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  return Math.max(
    physics.columnMinHeight,
    physics.columnRadiusRatio * state.initialRadius,
  );
}

/**
 * 大きさの係数 = max(最小, (min(初期半径, 上限半径) / 基準半径) ^ 指数)。
 * 半径 15m で 1 倍、30m で頭打ち（約 1.15 倍）。小さい台風でもある程度の威力が出る。
 */
export function calculateSizeFactor(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  const radius = Math.min(state.initialRadius, physics.sizeCapRadius);
  return Math.max(
    physics.sizeMinFactor,
    Math.pow(radius / physics.sizeRefRadius, physics.sizeExponent),
  );
}

/** 発射速度 = min(上限, 確定時の回転速度 × 倍率 × 大きさの係数)。 */
export function calculateLaunchSpeed(
  lockSpeed: number,
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  return Math.min(
    physics.launchSpeedCap,
    lockSpeed * physics.launchMultiplier * calculateSizeFactor(state, physics),
  );
}

// ---------------------------------------------------------------------------
// 1tick 分の状態更新（イベント判定）
// ---------------------------------------------------------------------------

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

  // ---- 段階A: 旋回 ----
  // 台風の底より後ろへ抜けたら強制解除（底へ向かう勢いを打ち消し切れなかった）
  if (frame.axialDist < -physics.bottomBreachDepth) {
    return "bottomBreach";
  }

  const r = calcRadius(frame.perpDist, physics);
  const columnHeight = calculateColumnHeight(state, physics);
  const holdRadius = calculateHoldRadius(state, physics);
  const inHoldZone = frame.perpDist <= holdRadius;

  // 接続直後の自動動作: 半径を少し縮める（判定なし。上昇は目標高度に含め済み）
  if (state.ticksActive <= physics.autoTicks) {
    const t = state.ticksActive / physics.autoTicks;
    state.targetRadius =
      state.initialRadius + (state.homeRadius - state.initialRadius) * t;
    state.lastIntendedSwirl = calculateAppliedSwirl(
      state.angularMomentum,
      r,
      physics,
    );
    return "none";
  }

  // 壁がエネルギーを奪う: 実際の回転速度が意図より大きく遅ければ、回転速度を実速度の側へ引き下げる
  const actualSwirl = Vector3Utils.dot(velocity, frame.tangentDir);
  if (
    state.lastIntendedSwirl > WALL_MIN_INTENDED_SWIRL &&
    actualSwirl < state.lastIntendedSwirl * physics.wallContactRatio
  ) {
    let v = calculateCurrentSpeed(state, frame.perpDist, physics);
    v += (Math.max(0, actualSwirl) - v) * physics.wallDrainRate;
    state.angularMomentum = v * r;
    if (state.holdSpeed > 0) state.holdSpeed = v;
    if (v <= physics.wallDetachSpeed) return "wallDrain";
    state.lastIntendedSwirl = calculateAppliedSwirl(
      state.angularMomentum,
      r,
      physics,
    );
    return "none";
  }

  // 保持区間: 入った時の回転速度を上限にする（区間の中では回転速度が上がらない）。
  // Jump を離した直後の半径の遅れや、押す・離すの繰り返しで速度を稼げないようにする
  if (inHoldZone) {
    if (state.zoneSpeedCap <= 0) {
      state.zoneSpeedCap = calculateCurrentSpeed(
        state,
        frame.perpDist,
        physics,
      );
    }
    state.angularMomentum = Math.min(
      state.angularMomentum,
      state.zoneSpeedCap * r,
    );
  } else {
    state.zoneSpeedCap = 0;
  }

  // 保持: Shift 押下中、または保持区間の中で Jump 押下中は回転速度を変えない
  const holding = input.sneak || (inHoldZone && input.jump);
  if (holding) {
    if (state.holdSpeed <= 0) {
      state.holdSpeed = calculateInternalSpeed(
        state.angularMomentum,
        r,
        physics,
      );
    }
  } else if (state.holdSpeed > 0) {
    // 保持を抜けたら、その時の回転速度から角運動量の保存に戻る
    state.angularMomentum = state.holdSpeed * r;
    state.holdSpeed = 0;
  }

  // Jump: 絞って昇る。Shift を押している間は半径を戻さない（回転をそのまま固定）
  if (input.jump) {
    state.targetRadius = Math.max(
      physics.minRadius,
      state.targetRadius * (1 - physics.shrinkRatio),
    );
    state.targetHeight = Math.min(
      columnHeight,
      state.targetHeight + physics.jumpLiftRate,
    );
  } else if (!input.sneak && state.targetRadius < state.homeRadius) {
    state.targetRadius = Math.min(
      state.homeRadius,
      state.targetRadius +
        Math.max(
          0.02,
          (state.homeRadius - state.targetRadius) * physics.relaxRatio,
        ),
    );
  }

  // 保持中は回転速度が一定になるよう角運動量を合わせる
  if (state.holdSpeed > 0) {
    state.angularMomentum = state.holdSpeed * r;
  }
  const speed = calculateCurrentSpeed(state, frame.perpDist, physics);
  const eyeRadius = calculateEyeRadius(state, physics);

  // 目に入った瞬間に大砲化。威力は保持区間で回っていた速度（見ていた速さ）で決まる
  if (
    state.targetRadius <= eyeRadius &&
    frame.perpDist <= eyeRadius * physics.eyeEntryTolerance
  ) {
    state.phase = "cannon";
    state.cannonRadius = r;
    state.cannonSwirlSpeed = speed;
    state.cannonLaunchSpeed = calculateLaunchSpeed(speed, state, physics);
    state.targetRadius = r;
    state.cannonTicks = 0;
    return "cannonFire";
  }

  // 保持点より外で閾値を超えたら、接線方向へ吹き飛ぶ。
  // 保持区間の中では入った時の速度を超えないので、判定が効くのは入った tick だけになる。
  // 保持点をまたぐ tick にちょうど閾値へ達した場合は、従来どおり吹き飛ばさずに保持区間へ入れる
  if (!inHoldZone && speed >= physics.critSpeed) {
    return "fling";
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
 * 旋回中の1tick分のインパルスを計算します。重力の全成分を打ち消します。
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

  // 旋回: 接線は回転速度（上限付き）、半径はバネ、軸方向は目標高度へ
  const swirl = Math.min(
    calculateCurrentSpeed(state, frame.perpDist, physics),
    physics.maxOmega * calcRadius(frame.perpDist, physics),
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
  // 接続した最初の tick だけは、底へ向かう勢いを downCancelMax まで一度に打ち消す
  const riseAccel =
    state.ticksActive <= 1
      ? Math.max(physics.axialAccel, physics.downCancelMax)
      : physics.axialAccel;
  const delta = goalAxial - vAxial;
  const axial =
    vAxial +
    (delta > 0
      ? Math.min(riseAccel, delta)
      : Math.max(-physics.axialAccel, delta));

  const target = composeVelocity(frame, axisNormal, swirl, radial, axial, {
    x: 0,
    y: g,
    z: 0,
  });
  return Vector3Utils.subtract(target, velocity);
}

// ---------------------------------------------------------------------------
// 大砲の発射後（フックショットとしては解除済み）
// ---------------------------------------------------------------------------

/**
 * 大砲化した瞬間の状態から、発射後の状態を作ります。
 * 発射後に必要なのは発射時点の速度と目の半径だけで、台風自体のパラメータは使わない。
 */
export function createCycloneLaunch(
  state: CycloneDynamics,
  dimensionId: string,
  anchor: Vector3,
  axisNormal: Vector3,
  spinSign: number,
  lastPerpDir: Vector3,
  physics: CyclonePhysicsConfig,
): CycloneLaunchState {
  const radius = calcRadius(state.cannonRadius, physics);
  return {
    dimensionId,
    anchor: { x: anchor.x, y: anchor.y, z: anchor.z },
    axisNormal,
    spinSign,
    lastPerpDir,
    radius,
    swirlSpeed: Math.min(state.cannonSwirlSpeed, physics.maxOmega * radius),
    launchSpeed: state.cannonLaunchSpeed,
    phase: 1,
    ticks: 0,
    lastIntendedSpeed: 0,
  };
}

/**
 * 物理エンジンが重力と空気抵抗を適用した後に目標速度になるよう、加えるべきインパルスを逆算します。
 */
function inverseVanillaPhysics(
  target: Vector3,
  current: Vector3,
  physics: CyclonePhysicsConfig,
): Vector3 {
  return {
    x: target.x / physics.vanillaDragXZ - current.x,
    y: target.y / physics.vanillaDragY + physics.gravityPerTick - current.y,
    z: target.z / physics.vanillaDragXZ - current.z,
  };
}

/**
 * 回転の後の打ち消し率（0〜1）。直後は start、holdTicks の間保持し、decayTicks かけて 0 へ線形に減衰する。
 */
export function calculateReleaseCurve(
  ticks: number,
  start: number,
  holdTicks: number,
  decayTicks: number,
): number {
  if (ticks <= holdTicks) return start;
  if (decayTicks <= 0) return 0;
  return Math.max(0, start * (1 - (ticks - holdTicks) / decayTicks));
}

export interface CycloneLaunchStepResult {
  /** この tick に加えるインパルス（終了時は null） */
  impulse: Vector3 | null;
  /** 発射後の効果が終わった */
  ended: boolean;
  /** フェーズ1中に衝突して打ち切られた */
  collided: boolean;
}

/**
 * 発射後の状態を1tick進めます（launch を直接更新します）。
 * - フェーズ1（cannonHoldTicks）: 目の半径で回りながら法線方向の発射速度を維持（重力・空気抵抗を打ち消す）。
 *   最後の cannonSpinFadeTicks で回転を 0 まで弱め、軸と平行に飛び出す。
 *   実際の速さが意図より大きく落ちたら衝突とみなして終了し、フェーズ2にも移らない。
 * - 回転の後（フェーズ2）: 反重力・水平/上下の反空気抵抗を、それぞれ「直後の値 → 保持 → 線形に減衰」で元へ戻す。
 *   水平方向の速度維持率の下限は minRetentionXZ（エアロベスト装着時はその値）。
 */
export function stepCycloneLaunch(
  launch: CycloneLaunchState,
  playerPos: Vector3,
  velocity: Vector3,
  minRetentionXZ: number,
  physics: CyclonePhysicsConfig,
): CycloneLaunchStepResult {
  launch.ticks += 1;

  if (launch.phase === 1) {
    if (
      launch.ticks > 1 &&
      Vector3Utils.magnitude(velocity) <
        launch.lastIntendedSpeed * physics.cannonCollisionRatio
    ) {
      return { impulse: null, ended: true, collided: true };
    }

    const frame = evaluateCycloneFrame(
      playerPos,
      launch.anchor,
      launch.axisNormal,
      launch.spinSign,
      launch.lastPerpDir,
    );
    launch.lastPerpDir = frame.radialDir;

    const remaining = physics.cannonHoldTicks - launch.ticks;
    const spinFade = Math.max(
      0,
      Math.min(1, remaining / Math.max(1, physics.cannonSpinFadeTicks)),
    );
    const swirl = launch.swirlSpeed * spinFade;
    const radial =
      spinFade > 0
        ? calculateRadialVelocity(frame.perpDist, launch.radius, swirl, physics)
        : 0;
    const target: Vector3 = {
      x:
        launch.axisNormal.x * launch.launchSpeed +
        frame.tangentDir.x * swirl +
        frame.radialDir.x * radial,
      y:
        launch.axisNormal.y * launch.launchSpeed +
        frame.tangentDir.y * swirl +
        frame.radialDir.y * radial,
      z:
        launch.axisNormal.z * launch.launchSpeed +
        frame.tangentDir.z * swirl +
        frame.radialDir.z * radial,
    };
    launch.lastIntendedSpeed = Vector3Utils.magnitude(target);

    if (launch.ticks >= physics.cannonHoldTicks) {
      launch.phase = 2;
      launch.ticks = 0;
    }
    return {
      impulse: inverseVanillaPhysics(target, velocity, physics),
      ended: false,
      collided: false,
    };
  }

  // 回転の後: 反重力・水平/上下の反空気抵抗をそれぞれ「直後の値 → 保持 → 減衰」で元へ戻す
  const antiGravity = calculateReleaseCurve(
    launch.ticks,
    physics.antiGravityStart,
    physics.antiGravityHoldTicks,
    physics.antiGravityDecayTicks,
  );
  const antiDragXZ = calculateReleaseCurve(
    launch.ticks,
    physics.antiDragXZStart,
    physics.antiDragXZHoldTicks,
    physics.antiDragXZDecayTicks,
  );
  const antiDragY = calculateReleaseCurve(
    launch.ticks,
    physics.antiDragYStart,
    physics.antiDragYHoldTicks,
    physics.antiDragYDecayTicks,
  );
  if (antiGravity <= 0 && antiDragXZ <= 0 && antiDragY <= 0) {
    return { impulse: null, ended: true, collided: false };
  }
  const minXZ = Math.max(physics.vanillaDragXZ, minRetentionXZ);
  const retentionXZ = minXZ + (1 - minXZ) * antiDragXZ;
  const retentionY =
    physics.vanillaDragY + (1 - physics.vanillaDragY) * antiDragY;
  const target: Vector3 = {
    x: velocity.x * retentionXZ,
    y: velocity.y * retentionY - physics.gravityPerTick * (1 - antiGravity),
    z: velocity.z * retentionXZ,
  };
  return {
    impulse: inverseVanillaPhysics(target, velocity, physics),
    ended: false,
    collided: false,
  };
}
