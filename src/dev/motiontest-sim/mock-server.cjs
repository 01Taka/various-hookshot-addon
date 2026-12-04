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
  run(fn) { pending.push(fn); return 0; },
  runTimeout(fn) { pending.push(fn); return 0; },
  currentTick: 0,
  beforeEvents: deep(),
  afterEvents: deep(),
};
class Player {}
const base = { system, world: deep(), Player, __intervals: intervals, __pending: pending };
module.exports = new Proxy(base, {
  get(t, p) { if (p in t) return t[p]; if (p === "__esModule") return false; return deep(); },
});
