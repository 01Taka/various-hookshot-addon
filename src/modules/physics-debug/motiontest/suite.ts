import { Player, system } from "@minecraft/server";
import { CHAT_BODY, CHAT_HEAD } from "../chat-format";
import { MotionTest, ReportLine, startTest, stopTest, isRunning } from "./harness";

/**
 * 入力の要らないテストを、順に全部走らせる（motiontest の all）。
 *
 * チャットは遡れる行数に限りがあるので、テストごとの本文はチャットに出さず、コンテンツログ（[MT …] の行）にだけ出す。
 * チャットには、テストごとの進み具合を 1 行と、全部終わったら（または止めたら）判定の部分だけのまとめを出す。
 * まとめは、テストの番号を行の頭に付け、「予想どおり」のケースは 1 行にまとめる（数値はコンテンツログにある）。
 * 実行中にもう一度実行すると、今のテストを止めて、そこまでのまとめを出す。
 * 確かめ終わったテスト（settled）も走らせない（単独では走らせられる）。
 */

/** テストの間にあける tick 数 */
const GAP_TICKS = 20;

interface Suite {
  tests: MotionTest[];
  index: number;
  detail: boolean;
  startTick: number;
  results: { test: MotionTest; lines: ReportLine[]; stopped: boolean }[];
  cancelled: boolean;
}

const suites = new Map<string, Suite>();

export function isSuiteRunning(player: Player): boolean {
  return suites.has(player.id);
}

/** 判定の部分（見出しが「判定」で始まるところから、次の見出しまで）を取り出す */
export function judgementLines(lines: ReportLine[]): string[] {
  const out: string[] = [];
  let on = false;
  for (const line of lines) {
    if (line.head) {
      on = line.text.startsWith("判定");
      const inline = line.text.match(/^判定[：:](.+)$/);
      if (inline) out.push(inline[1].trim());
      continue;
    }
    // 「参考」で始まる行は本文（コンテンツログ）だけに残し、まとめには出さない
    if (on && !line.text.startsWith("参考")) out.push(line.text);
    else if (line.text.startsWith("判定")) out.push(line.text.replace(/^判定[：:]\s*/, ""));
  }
  return out;
}

/** 「ラベル: 予想どおり（…）」の行を 1 行にまとめる。ほかの行はそのまま */
export function compactJudgements(lines: string[]): string[] {
  const ok: string[] = [];
  const rest: string[] = [];
  for (const l of lines) {
    const m = l.match(/^(.+?)[：:]\s*予想どおり/);
    if (m && m[1].length <= 20) ok.push(m[1]);
    else rest.push(l);
  }
  if (ok.length >= 2) return [`予想どおり：${ok.join("、")}`, ...rest];
  return lines;
}

function summarize(player: Player, suite: Suite, message: string): void {
  suites.delete(player.id);
  if (!player.isValid) return;
  const seconds = Math.round((system.currentTick - suite.startTick) / 20);
  const send = (text: string) => {
    player.sendMessage(text);
    console.log(`[MT 全部] ${text.replace(/§./g, "")}`);
  };
  send(`${CHAT_HEAD}[MT 全部] まとめ${CHAT_BODY} ${message}、${suite.results.length}/${suite.tests.length} テスト、${seconds} 秒（本文はコンテンツログの [MT …]）`);
  for (const r of suite.results) {
    const lines = compactJudgements(judgementLines(r.lines));
    const tag = `${CHAT_HEAD}${r.test.tag}${CHAT_BODY} ${r.stopped ? "（途中で停止）" : ""}`;
    if (lines.length === 0) send(`${tag}（判定なし）`);
    for (const l of lines) send(`${tag}${l}`);
  }
}

function runNext(player: Player, suite: Suite): void {
  if (suite.cancelled) return;
  if (!player.isValid) {
    suites.delete(player.id);
    return;
  }
  if (suite.index >= suite.tests.length) {
    summarize(player, suite, "完了");
    return;
  }
  const test = suite.tests[suite.index];
  player.sendMessage(`${CHAT_HEAD}[MT 全部]${CHAT_BODY} ${suite.index + 1}/${suite.tests.length}：${test.tag} ${test.title}`);
  startTest(
    player,
    test,
    suite.detail,
    (lines, stopped) => {
    suite.results.push({ test, lines, stopped });
    suite.index++;
    if (stopped) {
      summarize(player, suite, "停止");
      return;
    }
    system.runTimeout(() => runNext(player, suite), GAP_TICKS);
    },
    true,
  );
}

export function startSuite(player: Player, tests: MotionTest[], detail: boolean): void {
  const auto = tests.filter((t) => !t.input && !t.settled);
  const skipped = tests.filter((t) => !t.input && t.settled);
  if (auto.length === 0) {
    // v1.0.485 で全部確かめ終わった。単独（motiontest t2_4 など）では今も走らせられる
    player.sendMessage(`${CHAT_HEAD}[MT 全部]${CHAT_BODY} 走らせるテストはありません（全部確かめ終わった：${skipped.map((t) => t.tag).join("・")}）。単独では motiontest t2_4 などで走らせられます`);
    return;
  }
  const suite: Suite = {
    tests: auto,
    index: 0,
    detail,
    startTick: system.currentTick,
    results: [],
    cancelled: false,
  };
  suites.set(player.id, suite);
  const ticks = auto.reduce((n, t) => n + t.cases().reduce((m, c) => m + c.ticks + (c.settleTicks ?? 3) + 1, 0), 0);
  player.sendMessage(
    `${CHAT_HEAD}[MT 全部]${CHAT_BODY} 入力の要らない ${auto.length} テストを順に走らせます。約 ${Math.ceil(ticks / 20 / 60)} 分（もう一度実行で停止）`,
  );
  if (skipped.length > 0) {
    // 理由はコンテンツログにだけ出す
    player.sendMessage(`${CHAT_BODY}確かめ終わったので走らせない：${skipped.map((t) => t.tag).join("・")}`);
    for (const t of skipped) console.log(`[MT 全部] 走らせない ${t.tag}：${t.settled}`);
  }
  runNext(player, suite);
}

/** 今のテストを止めて、そこまでのまとめを出す */
export function stopSuite(player: Player): void {
  const suite = suites.get(player.id);
  if (!suite) return;
  if (isRunning(player)) {
    // 止めたテストの onDone がまとめを出す
    stopTest(player);
    return;
  }
  suite.cancelled = true;
  summarize(player, suite, "停止");
}
