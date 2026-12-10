const intervals = new Map();
const pending = [];
let nextId = 1;
const deep = () =>
  new Proxy(function () {}, {
    get: (t, p) => (p === Symbol.toPrimitive ? () => 0 : p === "then" ? undefined : deep()),
    apply: () => deep(),
    construct: () => deep(),
  });
const system = {
  runInterval(fn) { const id = nextId++; intervals.set(id, fn); return id; },
  clearRun(id) { intervals.delete(id); },
  run(fn) { pending.push({ at: system.currentTick, fn }); return 0; },
  runTimeout(fn, delay = 1) { pending.push({ at: system.currentTick + delay, fn }); return 0; },
  currentTick: 0,
  beforeEvents: deep(),
  afterEvents: deep(),
};
class Player {}
/** 1 tick 進める：時間の来た run・runTimeout を呼び、runInterval を呼ぶ */
function advance() {
  system.currentTick++;
  for (const p of pending.splice(0).filter((p) => { if (p.at <= system.currentTick) return true; pending.push(p); return false; })) p.fn();
  for (const fn of [...intervals.values()]) fn();
}
// 名前付きの import は、モジュールを読み込んだ時点の自身のキーしか見えないので、モジュールの最上位で使う列挙型などはここに並べる
const namedStubs = Object.fromEntries(["InputPermissionCategory"].map((name) => [name, deep()]));
const base = { system, world: deep(), Player, ...namedStubs, __intervals: intervals, __pending: pending, __advance: advance };
module.exports = new Proxy(base, {
  get(t, p) { if (p in t) return t[p]; if (p === "__esModule") return false; return deep(); },
});
