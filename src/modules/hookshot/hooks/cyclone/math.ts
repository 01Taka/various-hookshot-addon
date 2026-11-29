import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { calculateVelocityImpulse } from "../../../../lib/addon-utils/physics";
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
  | "targetRadius"
  | "targetHeight"
  | "lastIntendedSwirl"
  | "cannonRadius"
  | "cannonSwirlSpeed"
  | "cannonLaunchSpeed"
  | "cannonTicks"
  | "ticksActive"
  | "startupSwirl"
  | "startupCounterSwirl"
  | "startupRadialVel"
  | "startupAxialVel"
  | "startupTicks"
  | "spinStartSwirl"
  | "bottomAxial"
  | "lastAppliedVel"
  | "radialErrorIntegral"
>;

export type CycloneTickEvent =
  | "none"
  | "fling"
  | "wallDrain"
  | "bottomBreach"
  | "startupFail"
  | "cannonFire";

export interface CycloneTickInput {
  jump: boolean;
  sneak: boolean;
}

/** 今のまま目まで絞った場合に予測される結末（HUD 表示用） */
export type CycloneOutlook = "cannon" | "fling" | "weak";

// ---------------------------------------------------------------------------
// 接続: 柱の向き
// ---------------------------------------------------------------------------

/**
 * 柱の向き（中心軸）を2ルールで決めます。
 * 1. 底面半径の外なら接続しない（呼び出し側で判定）
 * 2. 仰角 θ をそのまま使い、底面がアンカーとプレイヤーを含むように傾ける
 *    N = cosθ・上 − sinθ・（プレイヤー側の水平方向）
 * 着弾面（天井・壁・床）に関わらず、軸は常に上向き成分を持ちます。
 * 水平距離がほぼ 0 の場合は、視線の水平方向へ倒れるように補完します。
 */
export function computeCycloneAxis(
  rel: Vector3,
  viewDir: Vector3,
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
  return Vector3Utils.normalize({
    x: -Math.sin(theta) * hHat.x,
    y: Math.cos(theta),
    z: -Math.sin(theta) * hHat.z,
  });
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
  strafeDir?: Vector3,
): number {
  const baseTangent = Vector3Utils.normalize(
    Vector3Utils.cross(axisNormal, radialDir),
  );
  // 横方向（A/D）の入力があれば、その向きを最優先する
  if (strafeDir) {
    const strafeSwirl = Vector3Utils.dot(strafeDir, baseTangent);
    if (Math.abs(strafeSwirl) > EPSILON) {
      return strafeSwirl >= 0 ? 1 : -1;
    }
  }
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

/** 刺した瞬間の速度を、接線・半径（外向きが正）・軸の3方向に分けたもの */
export interface CycloneEntryVelocity {
  tangent: number;
  radial: number;
  axial: number;
}

/**
 * 接続時の初期状態を作ります（立ち上げの減速から始める）。
 * 半径・角運動量・目標高度などの軌道は、回転を起動する時（beginCycloneSpin）に実際の位置から決め直す。
 * ここでの値は起動までの仮の値（HUD・描画用）。
 */
export function createCycloneDynamics(
  perpDist: number,
  axialDist: number,
  entry: CycloneEntryVelocity,
  physics: CyclonePhysicsConfig,
): CycloneDynamics {
  const initialRadius = Math.max(physics.minRadius * 2, perpDist);
  // 回転方向の成分はそのまま回り続け、逆向きの成分は立ち上げの減速で打ち消す
  const entryTangentSpeed = Math.max(0, entry.tangent);
  const entryCounterSpeed = Math.max(0, -entry.tangent);
  return {
    phase: "brake",
    initialRadius,
    homeRadius: initialRadius * physics.autoShrinkRatio,
    angularMomentum:
      calculateInitialSpeed(entryTangentSpeed, physics) * initialRadius,
    holdSpeed: 0,
    targetRadius: initialRadius,
    // 地面に衝突しないよう、接続した瞬間から自動上昇分を目標高度に含める
    targetHeight: Math.max(0, axialDist) + physics.autoLiftHeight,
    lastIntendedSwirl: 0,
    cannonRadius: 0,
    cannonSwirlSpeed: 0,
    cannonLaunchSpeed: 0,
    cannonTicks: 0,
    ticksActive: 0,
    startupSwirl: entryTangentSpeed,
    startupCounterSwirl: entryCounterSpeed,
    startupRadialVel: entry.radial,
    startupAxialVel: entry.axial,
    startupTicks: 0,
    spinStartSwirl: 0,
    bottomAxial: Math.min(0, axialDist),
  };
}

/** 立ち上げ中（減速・待ち・加速）かどうか */
export function isCycloneStartingUp(phase: CycloneDynamics["phase"]): boolean {
  return phase === "brake" || phase === "settle" || phase === "spinup";
}

/**
 * 回転を起動します。この時点の実際の位置から軌道（初期半径・帰着半径・角運動量・目標高度・底面）を決める。
 * 減速の間に位置がずれていても、ずれた位置から始まるので軌道とのずれは生まれない。
 */
export function beginCycloneSpin(
  state: CycloneDynamics,
  frame: CycloneFrame,
  physics: CyclonePhysicsConfig,
): void {
  const initialRadius = Math.max(physics.minRadius * 2, frame.perpDist);
  state.initialRadius = initialRadius;
  state.homeRadius = initialRadius * physics.autoShrinkRatio;
  state.angularMomentum =
    calculateInitialSpeed(state.startupSwirl, physics) * initialRadius;
  state.holdSpeed = 0;
  state.targetRadius = initialRadius;
  state.bottomAxial = Math.min(0, frame.axialDist);
  state.targetHeight = frame.axialDist + physics.autoLiftHeight;
  state.spinStartSwirl = Math.min(
    state.startupSwirl,
    physics.maxOmega * calcRadius(frame.perpDist, physics),
  );
  state.startupRadialVel = 0;
  state.startupAxialVel = 0;
  state.radialErrorIntegral = 0;
  state.phase = "spinup";
  state.startupTicks = 0;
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
 * 今のまま Jump で目まで絞った場合に予測される結末。
 * 保持中（Shift）なら保持速度、それ以外は目での回転速度（L / 目）で判定する。
 */
export function predictCycloneOutlook(
  state: CycloneDynamics,
  perpDist: number,
  physics: CyclonePhysicsConfig,
  weakSpeedRatio: number,
): CycloneOutlook {
  const eyeRadius = calculateEyeRadius(state, physics);
  const speedAtEye =
    state.holdSpeed > 0
      ? state.holdSpeed
      : calculateInternalSpeed(
          state.angularMomentum,
          Math.min(perpDist, eyeRadius),
          physics,
        );
  if (speedAtEye >= physics.critSpeed) return "fling";
  if (speedAtEye < physics.critSpeed * weakSpeedRatio) return "weak";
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

/**
 * 発射速度 = min(上限, 閾値速度 × (確定時の回転速度 / 閾値速度)^指数 × 倍率 × 大きさの係数)。
 * 閾値に対する比で n 乗するので、閾値ぎりぎりでの最大値は変わらず、低い速度ほど弱くなる
 * （閾値ぎりぎりまで攻めるほど急激に強くなる）。
 */
export function calculateLaunchSpeed(
  lockSpeed: number,
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  const ratio = Math.max(0, Math.min(1, lockSpeed / physics.critSpeed));
  const curvedSpeed =
    physics.critSpeed * Math.pow(ratio, physics.launchExponent);
  return Math.min(
    physics.launchSpeedCap,
    curvedSpeed * physics.launchMultiplier * calculateSizeFactor(state, physics),
  );
}

// ---------------------------------------------------------------------------
// 1tick 分の状態更新（イベント判定）
// ---------------------------------------------------------------------------

/** 壁との接触判定を行う最低の意図速度 */
const WALL_MIN_INTENDED_SWIRL = 0.1;

/**
 * 目に入っていれば大砲化を確定し、true を返します（state を直接更新します）。
 * 威力はその時の回転速度（Shift で保持していればその速度）で決まる。
 */
function enterCycloneCannonIfInEye(
  state: CycloneDynamics,
  frame: CycloneFrame,
  r: number,
  physics: CyclonePhysicsConfig,
): boolean {
  const eyeRadius = calculateEyeRadius(state, physics);
  if (
    state.targetRadius > eyeRadius ||
    frame.perpDist > eyeRadius * physics.eyeEntryTolerance
  ) {
    return false;
  }
  const speed = calculateCurrentSpeed(state, frame.perpDist, physics);
  state.phase = "cannon";
  state.cannonRadius = r;
  state.cannonSwirlSpeed = speed;
  state.cannonLaunchSpeed = calculateLaunchSpeed(speed, state, physics);
  state.targetRadius = r;
  state.cannonTicks = 0;
  return true;
}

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

  // ---- 立ち上げ（減速 → 待ち → 加速）。入力と各種判定は受け付けない ----
  if (isCycloneStartingUp(state.phase)) {
    return stepCycloneStartup(state, frame, physics);
  }

  // ---- 段階A: 旋回 ----
  // 台風の底より後ろへ抜けたら強制解除
  if (frame.axialDist < state.bottomAxial - physics.bottomBreachDepth) {
    return "bottomBreach";
  }

  const r = calcRadius(frame.perpDist, physics);
  const columnHeight = calculateColumnHeight(state, physics);

  // 壁がエネルギーを奪う: 実際の回転速度が意図より大きく遅ければ、回転速度を実速度の側へ引き下げる。
  // 実際の速さは中心軸に垂直な平面内での速さの大きさで測る。接線方向の成分で測ると、
  // 中心付近の速い回転（1tick に最大 maxOmega rad）で読み取った速度の向きが1tick遅れただけで
  // 成分が cos(回転角) 倍に小さく見え、壁がないのに減速してしまう
  const axialVel = Vector3Utils.dot(velocity, axisNormal);
  const actualSwirl = Vector3Utils.magnitude(
    Vector3Utils.subtract(velocity, Vector3Utils.scale(axisNormal, axialVel)),
  );
  if (
    state.lastIntendedSwirl > WALL_MIN_INTENDED_SWIRL &&
    actualSwirl < state.lastIntendedSwirl * physics.wallContactRatio
  ) {
    let v = calculateCurrentSpeed(state, frame.perpDist, physics);
    v += (Math.max(0, actualSwirl) - v) * physics.wallDrainRate;
    state.angularMomentum = v * r;
    if (state.holdSpeed > 0) state.holdSpeed = v;
    if (v <= physics.wallDetachSpeed) return "wallDrain";
    // 壁との接触中でも、目に入ったかの判定は止めない
    // （一瞬のラグで速度が落ちたように見えて接触と誤判定されても、大砲化が遅れないように）
    if (enterCycloneCannonIfInEye(state, frame, r, physics)) {
      return "cannonFire";
    }
    state.lastIntendedSwirl = calculateAppliedSwirl(
      state.angularMomentum,
      r,
      physics,
    );
    return "none";
  }

  // 保持: Shift 押下中は回転速度を変えない
  const holding = input.sneak;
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
  } else if (!input.sneak && state.targetRadius > state.homeRadius) {
    // 立ち上げの間に縮め切れなかった分（大きい台風）は、上限の速さで帰着半径まで縮める
    state.targetRadius = Math.max(
      state.homeRadius,
      state.targetRadius - physics.autoShrinkMaxPerTick,
    );
  }

  // 保持中は回転速度が一定になるよう角運動量を合わせる
  if (state.holdSpeed > 0) {
    state.angularMomentum = state.holdSpeed * r;
  }
  const speed = calculateCurrentSpeed(state, frame.perpDist, physics);

  // 目に入った瞬間に大砲化
  if (enterCycloneCannonIfInEye(state, frame, r, physics)) {
    return "cannonFire";
  }

  // 閾値を超えたら、接線方向へ吹き飛ぶ
  if (speed >= physics.critSpeed) {
    return "fling";
  }

  state.lastIntendedSwirl = calculateAppliedSwirl(
    state.angularMomentum,
    r,
    physics,
  );
  return "none";
}

/**
 * 立ち上げ中の半径方向・軸方向の速度と、回転方向と逆向きの接線方向の速度を、
 * まとめて1tick分「速さ × (1 − 割合) − 固定値」まで下げます。
 */
function brakeStartupVelocity(
  state: CycloneDynamics,
  physics: CyclonePhysicsConfig,
): number {
  const speed = Math.hypot(
    state.startupRadialVel,
    state.startupAxialVel,
    state.startupCounterSwirl,
  );
  if (speed <= 0) return 0;
  const next = Math.max(
    0,
    speed * (1 - physics.startupBrakeRatio) - physics.startupBrakeFixed,
  );
  const k = next / speed;
  state.startupRadialVel *= k;
  state.startupAxialVel *= k;
  state.startupCounterSwirl *= k;
  return next;
}

/**
 * 立ち上げを1tick進めます。
 * - brake: 半径方向・軸方向の速度を減速する。最初に startupStopSpeed 未満になったら settle へ。
 *   startupBrakeMaxTicks 以内に一度も届かなければ強制解除。
 * - settle: 減速を続けながら startupSettleTicks 待つ（速度が戻っても数え直さない）。終わったら回転を起動する。
 * - spinup: startupSpinUpTicks かけて目標の回転速度へ近づけ、半径の縮小と上昇を行う。終わったら旋回へ。
 * 減速と待ちの間は、刺した瞬間の接線方向の速さで「今の位置を通る円」の上を回り続ける（軌道は固定しない）。
 * 減速する速度はラグの影響を受けないよう、読み取った速度ではなく刺した瞬間の値から計画どおりに下げる。
 */
function stepCycloneStartup(
  state: CycloneDynamics,
  frame: CycloneFrame,
  physics: CyclonePhysicsConfig,
): CycloneTickEvent {
  state.startupTicks += 1;

  if (state.phase === "brake") {
    const speed = brakeStartupVelocity(state, physics);
    if (speed < physics.startupStopSpeed) {
      state.phase = "settle";
      state.startupTicks = 0;
    } else if (state.startupTicks >= physics.startupBrakeMaxTicks) {
      return "startupFail";
    }
    return "none";
  }

  if (state.phase === "settle") {
    brakeStartupVelocity(state, physics);
    if (state.startupTicks >= physics.startupSettleTicks) {
      beginCycloneSpin(state, frame, physics);
    }
    return "none";
  }

  // spinup: 半径は帰着半径へ（縮める速さに上限あり）。上昇は目標高度に含め済み
  const k = Math.min(1, state.startupTicks / physics.startupSpinUpTicks);
  const lerpRadius =
    state.initialRadius + (state.homeRadius - state.initialRadius) * k;
  state.targetRadius = Math.max(
    lerpRadius,
    state.targetRadius - physics.autoShrinkMaxPerTick,
  );
  if (state.startupTicks >= physics.startupSpinUpTicks) {
    state.phase = "swirl";
    state.lastIntendedSwirl = calculateAppliedSwirl(
      state.angularMomentum,
      calcRadius(frame.perpDist, physics),
      physics,
    );
  }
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
  bias = 0,
): number {
  const spring = Math.max(
    -physics.maxRadialSpeed,
    Math.min(
      physics.maxRadialSpeed,
      (targetRadius - perpDist) * physics.radiusSpring + bias,
    ),
  );
  const goal = Math.max(0, perpDist + spring);
  return Math.sqrt(Math.max(0, goal * goal - swirl * swirl)) - perpDist;
}

/**
 * 接線・半径・軸方向の成分から、物理エンジンが重力・空気抵抗をかけた後に「こう動いてほしい」速度を組み立てます。
 * （重力・空気抵抗の逆算は inverseVanillaPhysics で行う）
 */
function composeVelocity(
  frame: CycloneFrame,
  axisNormal: Vector3,
  swirl: number,
  radial: number,
  axial: number,
): Vector3 {
  return {
    x:
      frame.tangentDir.x * swirl +
      frame.radialDir.x * radial +
      axisNormal.x * axial,
    y:
      frame.tangentDir.y * swirl +
      frame.radialDir.y * radial +
      axisNormal.y * axial,
    z:
      frame.tangentDir.z * swirl +
      frame.radialDir.z * radial +
      axisNormal.z * axial,
  };
}

/**
 * 今の速度の推定値を求めます。
 * 直前の tick に与えた速度へバニラの重力・空気抵抗をかけた予測を基準にし、読み取った速度との差を
 * swirlImpulseGain の割合だけ取り込む。
 * - 読み取った速度がラグで遅れて届いても、自分で与えた速度を基準にしているので同じ補正を重ねて与えず、発振しない
 *   （剛体ワイヤーの radialCorrectionGain と同じく、観測の取り込みを一部に抑える）。
 * - 壁への衝突などで実際の速度が変わった分は、割合ぶんずつ取り込まれて反映される。
 * 割合 1 なら読み取った速度そのもの。
 */
function estimateCycloneVelocity(
  state: CycloneDynamics,
  velocity: Vector3,
  physics: CyclonePhysicsConfig,
): Vector3 {
  const prev = state.lastAppliedVel;
  if (!prev) return velocity;
  const k = Math.max(0, Math.min(1, physics.swirlImpulseGain));
  const predicted: Vector3 = {
    x: prev.x * physics.vanillaDragXZ,
    y: (prev.y - physics.gravityPerTick) * physics.vanillaDragY,
    z: prev.z * physics.vanillaDragXZ,
  };
  return {
    x: predicted.x + (velocity.x - predicted.x) * k,
    y: predicted.y + (velocity.y - predicted.y) * k,
    z: predicted.z + (velocity.z - predicted.z) * k,
  };
}

/**
 * 物理エンジンが重力・空気抵抗をかけた後に desired で動くよう、推定した今の速度 est に加えるインパルスを求めます。
 * Bedrock は「重力・空気抵抗をかけてから移動する」順であることを実機で確認済み
 * （位置の変化 ≒ 次の tick に読み取った速度、与えた速度の約 0.91 倍）。
 * 次の tick の推定用に、実際に与えた速度（est ＋ インパルス）を state.lastAppliedVel へ記録します。
 */
function calculateTrackedImpulse(
  state: CycloneDynamics,
  desired: Vector3,
  est: Vector3,
  physics: CyclonePhysicsConfig,
): Vector3 {
  const impulse = inverseVanillaPhysics(desired, est, physics);
  state.lastAppliedVel = Vector3Utils.add(est, impulse);
  return impulse;
}

/**
 * 旋回中の1tick分のインパルスを計算します。重力・空気抵抗は逆算して打ち消します。
 * 次の tick の推定用に、この tick に与えた速度を state.lastAppliedVel へ記録します。
 */
export function calculateCycloneStateImpulse(
  state: CycloneDynamics,
  frame: CycloneFrame,
  velocity: Vector3,
  axisNormal: Vector3,
  physics: CyclonePhysicsConfig,
): Vector3 {
  // 軸方向の制御も、ラグに強い推定値を使う
  const est = estimateCycloneVelocity(state, velocity, physics);
  const vAxial = Vector3Utils.dot(est, axisNormal);
  const r = calcRadius(frame.perpDist, physics);

  // 立ち上げの減速・待ち: 刺した瞬間の接線方向の速さで、今の位置を通る円の上を回る
  // （半径を保つ補正だけを加え、目標半径へは引き寄せない）。半径方向・軸方向は減速中の速度
  if (state.phase === "brake" || state.phase === "settle") {
    // 回転方向と逆向きに突入した場合は、逆向きの速さ（減速中）で回り、止まってから回転を起動する
    const keepSwirl =
      Math.min(state.startupSwirl, physics.maxOmega * r) -
      Math.min(state.startupCounterSwirl, physics.maxOmega * r);
    const keepRadius = calculateRadialVelocity(
      frame.perpDist,
      frame.perpDist,
      Math.abs(keepSwirl),
      physics,
    );
    const target = composeVelocity(
      frame,
      axisNormal,
      keepSwirl,
      keepRadius + state.startupRadialVel,
      state.startupAxialVel,
    );
    return calculateTrackedImpulse(state, target, est, physics);
  }

  // 旋回: 接線は回転速度（上限付き）、半径はバネ、軸方向は目標高度へ
  let swirl = Math.min(
    calculateCurrentSpeed(state, frame.perpDist, physics),
    physics.maxOmega * r,
  );
  // 加速中は、加速を始めた時の速さから目標の回転速度へ少しずつ近づける
  if (state.phase === "spinup") {
    const k = Math.min(1, state.startupTicks / physics.startupSpinUpTicks);
    swirl = state.spinStartSwirl + (swirl - state.spinStartSwirl) * k;
  }
  // 半径のずれを蓄積し、バネでは打ち消し切れない一定の押し出しを補正する（積分）
  const radiusIntegralLimit =
    physics.radiusIntegralMaxSpeed /
    Math.max(EPSILON, physics.radiusIntegralGain);
  state.radialErrorIntegral = Math.max(
    -radiusIntegralLimit,
    Math.min(
      radiusIntegralLimit,
      (state.radialErrorIntegral ?? 0) * physics.radiusIntegralLeak +
        (state.targetRadius - frame.perpDist),
    ),
  );
  const radial = calculateRadialVelocity(
    frame.perpDist,
    state.targetRadius,
    swirl,
    physics,
    state.radialErrorIntegral * physics.radiusIntegralGain,
  );
  const goalAxial = Math.max(
    -physics.maxSinkSpeed,
    Math.min(
      physics.maxRiseSpeed,
      (state.targetHeight - frame.axialDist) * physics.heightSpring,
    ),
  );
  const delta = goalAxial - vAxial;
  const axial =
    vAxial +
    (delta > 0
      ? Math.min(physics.axialAccel, delta)
      : Math.max(-physics.axialAccel, delta));

  const target = composeVelocity(
    frame,
    axisNormal,
    swirl,
    radial,
    axial,
  );
  return calculateTrackedImpulse(state, target, est, physics);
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
 * 物理エンジンが重力と空気抵抗を適用した後に目標速度になるよう、加えるべきインパルスを逆算します
 * （src/lib/addon-utils の calculateVelocityImpulse を使う）。
 */
function inverseVanillaPhysics(
  target: Vector3,
  current: Vector3,
  physics: CyclonePhysicsConfig,
): Vector3 {
  return calculateVelocityImpulse({
    targetVelocity: target,
    currentVelocity: current,
    dragXZ: physics.vanillaDragXZ,
    dragY: physics.vanillaDragY,
    gravity: physics.gravityPerTick,
  });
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
