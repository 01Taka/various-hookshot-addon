// motiontest をゲームの外で走らせる（集計・表示のコードが最後まで動くかの確認。値はミニエンジンのもの）。
//   npx esbuild src/dev/motiontest-sim/runner.ts --bundle --platform=node --format=cjs \
//     --outfile=<出力>.cjs --alias:@minecraft/server=./src/dev/motiontest-sim/mock-server.cjs && node <出力>.cjs [テストの id]
// ミニエンジン：player-physics.ts の物理、ブロックとの当たり（箱）、続けて加えたときの縦の損失 0.0032（弱める向き、全媒質）、
// 10% の tick は古い読み取り。入力はなし（ダッシュジャンプは待ち時間切れになる）。引数 all で motiontest all と同じ流れ。
import * as mc from "@minecraft/server";
import { HORIZONTAL_CONSECUTIVE_LOSS, VERTICAL_CONSECUTIVE_LOSS, WATER_CONSECUTIVE_GAIN } from "../../core/physics/correction.constants";
import { predictElytraStepWithImpulse } from "../../core/physics/glide-physics";
import { getPlayerStep } from "../../core/physics/player-physics";
import { startTest } from "../../modules/physics-debug/motiontest/harness";
import { startSuite } from "../../modules/physics-debug/motiontest/suite";
import { MODEL_TESTS } from "../../modules/physics-debug/motiontest/tests-model";
import { CONSTRAINT_TESTS } from "../../modules/physics-debug/motiontest/tests-constraint";

type V = { x: number; y: number; z: number };
const intervals: Map<number, () => void> = (mc as any).__intervals;
const pendingRuns: unknown[] = (mc as any).__pending;
const advance: () => void = (mc as any).__advance;

const blocks = new Map<string, string>();
const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
const typeAt = (x: number, y: number, z: number) => blocks.get(key(Math.floor(x), Math.floor(y), Math.floor(z))) ?? "minecraft:air";
const solid = (t: string) => t !== "minecraft:air" && t !== "minecraft:water";

const dimension = {
  heightRange: { min: -64, max: 320 },
  getBlock(loc: V) {
    const k = key(Math.floor(loc.x), Math.floor(loc.y), Math.floor(loc.z));
    return {
      get typeId() { return blocks.get(k) ?? "minecraft:air"; },
      get permutation() { return { typeId: blocks.get(k) ?? "minecraft:air" }; },
      setType(t: string) { blocks.set(k, t); },
      setPermutation(p: { typeId: string }) { if (p.typeId === "minecraft:air") blocks.delete(k); else blocks.set(k, p.typeId); },
    };
  },
};

let tickNo = 0;
let rng = 7;
const rand = () => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

const STALE_MODE: string = (globalThis as any).process?.env?.MT_STALE ?? "skip";

class FakePlayer {
  id = "p1";
  isValid = true;
  isJumping = false;
  isSneaking = false;
  isClimbing = false;
  isGliding = false;
  rotation = { x: 0, y: 0 };
  dimension = dimension;
  pos: V = { x: 0.5, y: 70, z: 0.5 };
  vel: V = { x: 0, y: 0, z: 0 };
  ground = false;
  pending: V = { x: 0, y: 0, z: 0 };
  lastImpulse: V = { x: 0, y: 0, z: 0 };
  shown: { p: V; v: V } | null = null;
  messages: string[] = [];
  inputInfo = { getMovementVector: () => ({ x: 0, y: 0 }) };
  get location() { return { ...(this.shown ? this.shown.p : this.pos) }; }
  getVelocity() { return { ...(this.shown ? this.shown.v : this.vel) }; }
  get isOnGround() { return this.ground; }
  get isInWater() { return typeAt(this.pos.x, this.pos.y + 0.1, this.pos.z) === "minecraft:water" || typeAt(this.pos.x, this.pos.y + 1.5, this.pos.z) === "minecraft:water"; }
  getEffect() { return undefined; }
  getViewDirection() { return { x: 0, y: 0, z: 1 }; }
  getRotation() { return { ...this.rotation }; }
  sendMessage(m: string) { this.messages.push(m.replace(/§./g, "")); }
  applyImpulse(i: V) { this.pending = { x: this.pending.x + i.x, y: this.pending.y + i.y, z: this.pending.z + i.z }; }
  clearVelocity() { this.vel = { x: 0, y: 0, z: 0 }; this.pending = { x: 0, y: 0, z: 0 }; }
  teleport(p: V) { this.pos = { ...p }; this.vel = { x: 0, y: 0, z: 0 }; this.shown = null; }
  overlaps(p: V) {
    for (let x = Math.floor(p.x - 0.3); x <= Math.floor(p.x + 0.299); x++)
      for (let y = Math.floor(p.y); y <= Math.floor(p.y + 1.799); y++)
        for (let z = Math.floor(p.z - 0.3); z <= Math.floor(p.z + 0.299); z++) if (solid(typeAt(x, y, z))) return true;
    return false;
  }
  step() {
    // 古い読み取りの tick はクライアントが物理を進めない（既定。インパルスは次の tick にまとめて効く。v1.0.478 の実機）。
    // MT_STALE=show なら表示だけ（物理は進み、サーバーに届かない）
    // MT_STALE=mix なら半分ずつ（古い読み取りの 5% は進めない、5% は表示だけ）
    if ((STALE_MODE === "skip" && this.shownPrev && rand() < 0.1) || (STALE_MODE === "mix" && this.shownPrev && rand() < 0.05)) {
      this.shown = this.shownPrev;
      return;
    }
    let next: V;
    if (this.isGliding && !this.isInWater) {
      next = predictElytraStepWithImpulse(this.vel, this.pending, this.rotation.x, this.rotation.y);
    } else {
      const medium = { inWater: this.isInWater, slowFalling: false };
      const { horizontal: h, vertical: v } = getPlayerStep(medium, this.vel.y, this.ground);
      // 続けて加えたときの損失：縦 0.0032、空中の水平 0.0023（実機の 1-1・2-1）
      const airH = !medium.inWater && !this.ground;
      const eff = (a: "x" | "y" | "z") => {
        const i = this.pending[a];
        if (i === 0 || this.lastImpulse[a] === 0) return i;
        const l = medium.inWater && !this.ground ? -WATER_CONSECUTIVE_GAIN : a === "y" ? VERTICAL_CONSECUTIVE_LOSS : airH ? HORIZONTAL_CONSECUTIVE_LOSS : 0;
        // 縦（水中以外）：前の tick に加えた向きに逆らう（実機の 1-1）
        if (a === "y" && !(medium.inWater && !this.ground)) return i - Math.sign(this.lastImpulse.y) * l;
        return i - Math.sign(i) * Math.min(Math.abs(i), l);
      };
      next = {
        x: h.drag * this.vel.x + h.offset + h.efficiency * eff("x"),
        y: v.drag * this.vel.y + v.offset + v.efficiency * eff("y"),
        z: h.drag * this.vel.z + h.offset + h.efficiency * eff("z"),
      };
      if (v.minVelocity !== undefined) next.y = Math.max(v.minVelocity, next.y);
    }
    this.lastImpulse = this.pending;
    this.pending = { x: 0, y: 0, z: 0 };
    this.ground = false;
    for (const a of ["y", "x", "z"] as const) {
      const p = { ...this.pos };
      p[a] += next[a];
      if (this.overlaps(p)) {
        if (a === "y" && next.y < 0) {
          this.ground = true;
          p.y = Math.floor(this.pos.y + next.y) + 1;
          if (this.overlaps(p)) p.y = this.pos.y;
        } else p[a] = this.pos[a];
        next[a] = 0;
      }
      this.pos = p;
    }
    if (!this.ground && next.y <= 0 && this.overlaps({ ...this.pos, y: this.pos.y - 0.001 })) this.ground = true;
    this.vel = next;
    // 10% の tick は古い読み取り
    if (STALE_MODE === "mix") {
      this.shown = rand() < 0.05 ? this.shownPrev ?? { p: { ...this.pos }, v: { ...this.vel } } : null;
      if (this.shown === null) this.shownPrev = { p: { ...this.pos }, v: { ...this.vel } };
      return;
    }
    if (STALE_MODE === "skip") {
      this.shown = null;
      this.shownPrev = { p: { ...this.pos }, v: { ...this.vel } };
      return;
    }
    this.shown = rand() < 0.1 ? this.shown ?? { p: { ...this.pos }, v: { ...this.vel } } : null;
    if (this.shown === null) this.shownPrev = { p: { ...this.pos }, v: { ...this.vel } };
    else this.shown = this.shownPrev ?? this.shown;
  }
  shownPrev: { p: V; v: V } | null = null;
}

/** テストか all を走らせて、チャットに出た行を出す */
function run(label: string, start: (player: FakePlayer) => void): void {
  blocks.clear();
  const player = new FakePlayer();
  start(player);
  let n = 0;
  while ((intervals.size > 0 || pendingRuns.length > 0) && n < 60000) {
    advance();
    player.step();
    tickNo++;
    n++;
  }
  console.log(`===== ${label} (${n} ticks, blocks left ${blocks.size})`);
  for (const m of player.messages) console.log(m);
}

const only = (globalThis as any).process?.argv?.[2];
const tests = [...MODEL_TESTS, ...CONSTRAINT_TESTS];
if (only === "all") {
  run("all", (player) => startSuite(player as any, tests, false));
} else {
  for (const test of tests) {
    if (only && test.id !== only) continue;
    run(test.id, (player) => startTest(player as any, test, false));
  }
}
