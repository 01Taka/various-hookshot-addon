import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import {
  CHAT_BODY,
  CHAT_HEAD,
  DetailSample,
  fmt,
  fmtParam,
  sendVyDyDetail,
} from "./chat-format";
import { FallFit, fitFall } from "./gravity-stats";

/**
 * 重力加速度と抗力の計測コマンド。結果はすべてチャットに出します。
 *
 *   /various_hookshot_addon:gravity [ticks] [launch] [detail]
 *
 * - ticks: 計測 tick 数（省略時 40、最大 400）
 * - launch: 開始時に与える上向きの速度 (blocks/tick)。省略時 0（何もしない）
 * - detail: true で tick ごとの vy と実際の y 移動量もチャットに出す
 *
 * 計測中はインパルスを一切加えず、自由落下の速度を記録します（launch の 1 回だけ例外）。
 * 連続する 2 tick の速度から v' = a·v + b を当てはめ、抗力 a と重力加速度を求めます。
 * 空中・水中・低速落下などの環境ごとに分けて当てはめるので、途中で水に入っても混ざりません。
 * 計測中にもう一度実行すると、その時点で打ち切って結果を表示します。
 */

const COMMAND_NAME = "various_hookshot_addon:gravity";
const TAG = "Gravity";
const DEFAULT_TICKS = 40;
const MAX_TICKS = 400;

interface GravitySample extends DetailSample {
  isInWater: boolean;
  isFlying: boolean;
  isGliding: boolean;
  /** 重力に効く効果（低速落下・浮遊）。なければ空文字 */
  effects: string;
}

interface Session {
  totalTicks: number;
  launch: number;
  detail: boolean;
  elapsed: number;
  startedOnGround: boolean;
  samples: GravitySample[];
}

const sessions = new Map<string, Session>();
let initialized = false;

/** 重力に効く効果を「slow_falling1」のような短い文字列にする（amplifier は 0 始まりなので +1） */
function describeGravityEffects(player: Player): string {
  const parts: string[] = [];
  for (const id of ["slow_falling", "levitation"]) {
    try {
      const effect = player.getEffect(id);
      if (effect) parts.push(`${id}${effect.amplifier + 1}`);
    } catch {
      // 効果を取得できない場合は無いものとして扱う
    }
  }
  return parts.join("+");
}

/** 当てはめを分ける環境のキー */
function envKey(s: GravitySample): string {
  const base = s.isInWater ? "water" : "air";
  return s.effects ? `${base}+${s.effects}` : base;
}

/** そのサンプルが自由運動として使えるか（接地・飛行・滑空中は使わない） */
function isFree(s: GravitySample): boolean {
  return !s.isOnGround && !s.isFlying && !s.isGliding;
}

interface EnvPairs {
  velocity: Array<[number, number]>;
  displacement: Array<[number, number]>;
}

/**
 * 環境ごとに、速度の読み取り値と実際の移動量 dy それぞれのペアを集めます。
 * - launch したときは、速度の tick 0 → 1 にインパルスが入るので使わない
 *   （tick 0 の速度はインパルスを加える前に読んでいる）
 * - dy は前 tick との差なので、3 サンプル連続で自由運動・同じ環境のときだけ使う。
 *   dy_1 = 位置_1 − 位置_0 はインパルスを加えた後の移動なので、launch しても使える
 * - dy が 0 ちょうどの tick は、位置の更新が届かなかったものとして使わない
 */
function collectPairs(
  samples: GravitySample[],
  launched: boolean,
): Map<string, EnvPairs> {
  const groups = new Map<string, EnvPairs>();
  const group = (key: string): EnvPairs => {
    let g = groups.get(key);
    if (!g) {
      g = { velocity: [], displacement: [] };
      groups.set(key, g);
    }
    return g;
  };

  for (let k = 0; k + 1 < samples.length; k++) {
    const cur = samples[k];
    const next = samples[k + 1];
    if (!isFree(cur) || !isFree(next) || envKey(cur) !== envKey(next)) continue;
    if (k > 0 || !launched) {
      group(envKey(cur)).velocity.push([cur.velocity.y, next.velocity.y]);
    }

    if (k === 0) continue;
    const prev = samples[k - 1];
    if (!isFree(prev) || envKey(prev) !== envKey(cur)) continue;
    const dyCur = cur.location.y - prev.location.y;
    const dyNext = next.location.y - cur.location.y;
    if (dyCur === 0 || dyNext === 0) continue;
    group(envKey(cur)).displacement.push([dyCur, dyNext]);
  }
  return groups;
}

function fitLine(label: string, fit: FallFit | null): string {
  if (!fit) return `${CHAT_BODY}  ${label}: no data`;
  if (fit.dragFixed) {
    return (
      `${CHAT_BODY}  ${label}: 速度の範囲が狭く求められません。launch を付けて再計測（range ${fmt(fit.velocityRange, 3)} n ${fit.pairs}）`
    );
  }
  const terminal =
    fit.terminalVelocity === null ? "-" : fmt(fit.terminalVelocity, 3);
  return (
    `${CHAT_BODY}  ${label}: drag ${fmt(fit.drag)} g(bedrock) ${fmt(fit.gravityBedrock)} ` +
    `g(java) ${fmt(fit.gravityJava)} term ${terminal} rms ${fmt(fit.residualRms)} ` +
    `n ${fit.pairs} out ${fit.outliers} range ${fmt(fit.velocityRange, 3)}`
  );
}

function sendReport(player: Player, session: Session): void {
  const { samples } = session;
  const groups = collectPairs(samples, session.launch !== 0);
  const count = (pred: (s: GravitySample) => boolean) =>
    samples.filter(pred).length;

  player.sendMessage(
    `${CHAT_HEAD}[${TAG}] ${samples.length}t launch ${fmtParam(session.launch)} ` +
      `start ${session.startedOnGround ? "ground" : "air"}`,
  );
  player.sendMessage(
    `${CHAT_BODY} ground ${count((s) => s.isOnGround)}t water ${count((s) => s.isInWater)}t ` +
      `fly ${count((s) => s.isFlying)}t glide ${count((s) => s.isGliding)}t`,
  );
  if (groups.size === 0) {
    player.sendMessage(
      `${CHAT_BODY} 自由落下のデータがありません（飛行・接地していないか確認してください）`,
    );
    return;
  }
  for (const [key, pairs] of groups) {
    player.sendMessage(`${CHAT_HEAD} env ${key}`);
    player.sendMessage(fitLine("v ", fitFall(pairs.velocity)));
    player.sendMessage(fitLine("dy", fitFall(pairs.displacement)));
  }
}

function finish(player: Player, session: Session): void {
  sessions.delete(player.id);
  sendReport(player, session);
  if (session.detail) sendVyDyDetail(player, TAG, session.samples);
}

function stepSession(player: Player, session: Session): void {
  const velocity: Vector3 = player.getVelocity();
  session.samples.push({
    tick: session.elapsed,
    location: { ...player.location },
    velocity,
    isOnGround: player.isOnGround,
    isInWater: player.isInWater,
    isFlying: player.isFlying,
    isGliding: player.isGliding,
    effects: describeGravityEffects(player),
  });

  // 開始 tick だけ、指定の上向き速度になるようにインパルスを加える
  if (session.elapsed === 0 && session.launch !== 0) {
    try {
      player.applyImpulse({ x: 0, y: session.launch - velocity.y, z: 0 });
    } catch {
      // 適用できなければ launch なしの計測になる
    }
  }

  session.elapsed++;
  if (session.elapsed >= session.totalTicks) finish(player, session);
}

/**
 * 重力加速度の計測コマンドを登録します。スクリプト読み込み時に呼んでください。
 */
export function initGravityCommand(): void {
  if (initialized) return;
  initialized = true;

  system.beforeEvents.startup.subscribe((event) => {
    event.customCommandRegistry.registerCommand(
      {
        name: COMMAND_NAME,
        description:
          "自由落下の速度を記録し、重力加速度と抗力を求めます（再実行で打ち切り）",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
        optionalParameters: [
          { name: "ticks", type: CustomCommandParamType.Integer },
          { name: "launch", type: CustomCommandParamType.Float },
          { name: "detail", type: CustomCommandParamType.Boolean },
        ],
      },
      (origin, ticks?: number, launch?: number, detail?: boolean) => {
        const player = origin.sourceEntity;
        if (!(player instanceof Player)) {
          return {
            status: CustomCommandStatus.Failure,
            message: "プレイヤーのみ実行できます。",
          };
        }

        system.run(() => {
          if (!player.isValid) return;

          const running = sessions.get(player.id);
          if (running) {
            player.sendMessage(`${CHAT_HEAD}[${TAG}] 計測を打ち切りました`);
            finish(player, running);
            return;
          }

          const session: Session = {
            totalTicks: Math.min(MAX_TICKS, Math.max(3, ticks ?? DEFAULT_TICKS)),
            launch: launch ?? 0,
            detail: detail ?? false,
            elapsed: 0,
            startedOnGround: player.isOnGround,
            samples: [],
          };
          sessions.set(player.id, session);
          player.sendMessage(
            `${CHAT_HEAD}[${TAG}] 計測開始: ${session.totalTicks}t launch ${fmtParam(session.launch)}` +
              `${session.detail ? " detail" : ""}（飛行は解除して）`,
          );
        });

        return { status: CustomCommandStatus.Success };
      },
    );
  });

  system.runInterval(() => {
    if (sessions.size === 0) return;
    for (const player of world.getAllPlayers()) {
      const session = sessions.get(player.id);
      if (session) stepSession(player, session);
    }
    // 退出したプレイヤーのセッションを破棄
    for (const id of sessions.keys()) {
      if (!world.getEntity(id)) sessions.delete(id);
    }
  }, 1);
}
