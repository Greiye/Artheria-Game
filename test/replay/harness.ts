// Seeded deterministic replays (after Iron Sparrow's tests/replays): a dungeon layout, a goblin fight against a
// scripted player, or a Kavik bout, re-simulated headlessly on a fixed step from a seed, then boiled down to a
// summary (who won, damage, time to clear, final goblin states) that test/replay/replay.test.ts compares with the
// stored snapshot. A change means gameplay numbers moved; if that was intended, `npm run replay:update`.
// While a replay runs, Math.random is swapped for a seeded stream and the clocks throw, so nothing outside the
// seed can leak in.
import * as THREE from 'three';
import { installFakeDom } from './dom';
import { generate, mulberry32, isFloor, walkableAt, cellOf, cellCentre, N, type Layout, type Room } from '../../src/dungeon/gen';
import { Goblins, MAX_FOES, footsteps, type Foe, type FoeWorld } from '../../src/foes/goblins';
import { navFor } from '../../src/foes/nav';
import { rollGoblin } from '../../src/traits/goblin';
import { seedOf } from '../../src/traits/roll';
import { band, hpMul, dmgBonus, maxFoesFor, budgetFor, countFor, FLOORS } from '../../src/delve/descent';
import { Fight, IDLE_PAD, type Pad } from '../../src/fight/engine';
import { KavikAI } from '../../src/fight/ai';
import { MELEE } from '../../src/sword';
import type { DelveScript, FightScript, LayoutScript, Script } from './scripts';

installFakeDom();

const r2 = (n: number) => Math.round(n * 100) / 100;
const DT = 1 / 30;

/** Run `fn` with Math.random seeded and the clocks sealed. */
export function sealed<T>(seed: number, fn: () => T): T {
  const rnd = Math.random, now = Date.now, perf = performance.now;
  const seal = () => { throw new Error('replay is not deterministic: something read the clock'); };
  Math.random = mulberry32(seed ^ 0x5EED);
  Date.now = seal; performance.now = seal;
  try { return fn(); }
  finally { Math.random = rnd; Date.now = now; performance.now = perf; }
}

export function runReplay(s: Script): unknown {
  if (s.kind === 'layout') return runLayouts(s);
  if (s.kind === 'delve') return sealed(s.run, () => runDelve(s));
  return sealed(s.seed, () => runFight(s));
}

// ---- Dungeon layouts --------------------------------------------------------------------------------------------
function gridHash(g: Uint8Array) { let h = 2166136261; for (const v of g) h = Math.imul(h ^ v, 16777619); return (h >>> 0).toString(16); }
function runLayouts(s: LayoutScript) {
  return { name: s.name, layouts: s.seeds.map((seed) => {
    const L = generate(seed), floor = L.grid.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
    return { seed, theme: L.theme, rooms: L.rooms.map((r) => `${r.tag}@${r.x},${r.y} ${r.w}x${r.h} d${r.depth}`), floorCells: floor, torches: L.torches.length, grid: gridHash(L.grid) };
  }) };
}

// ---- A delve: the player against a room-by-room spawn of rolled goblins ----------------------------------------
/** Breadth-first path over floor cells (the scripted player's route; the goblins path for themselves). */
function bfs(L: Layout, from: [number, number], to: [number, number]): [number, number][] {
  const prev = new Int32Array(N * N).fill(-1), start = from[1] * N + from[0], goal = to[1] * N + to[0];
  const q = [start]; prev[start] = start;
  while (q.length) {
    const c = q.shift()!;
    if (c === goal) break;
    const x = c % N, y = (c / N) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, n = ny * N + nx;
      if (isFloor(L, nx, ny) && prev[n] < 0) { prev[n] = c; q.push(n); }
    }
  }
  if (prev[goal] < 0) return [];
  const out: [number, number][] = [];
  for (let c = goal; c !== start; c = prev[c]) out.push([c % N, (c / N) | 0]);
  return out.reverse();
}
const roomAt = (r: Room, dx = 0, dy = 0) => { const c = cellCentre(r.cx + dx, r.cy + dy); return new THREE.Vector3(c.x, 0, c.z); };

function runDelve(s: DelveScript) {
  const L = generate(s.seed), fl = s.floor;
  const P = new THREE.Vector3();
  const entry = L.rooms.find((r) => r.tag === 'entrance')!;
  P.copy(roomAt(entry)).add(new THREE.Vector3(0, 0, 0.6));
  const HP = 10;
  const tally = { hp: HP, damageTaken: 0, hitsTaken: 0, slowed: 0, swings: 0, cutsLanded: 0, boltsShot: 0, boltsLanded: 0, boltsTurned: 0, stolen: 0, heardYou: 0, kills: [] as string[], said: {} as Record<string, number> };
  let aiming = false, slowT = 0, t = 0, fell = false, pace = 0;
  const world: FoeWorld = {
    walkable: (x, z) => walkableAt(L, x, z),
    player: P,
    aiming: () => aiming,
    hurt: (dmg, _by, slow) => { if (fell) return; tally.hp -= dmg; tally.damageTaken += dmg; tally.hitsTaken++; if (slow) { slowT = Math.max(slowT, slow); tally.slowed++; } if (tally.hp <= 0) fell = true; },
    steal: () => { tally.stolen += 1; return 1; },
    loot: (f) => { tally.kills.push(`${r2(t)}s ${f.v.display}`); },
    nav: () => navFor(L, world.walkable),
    noise: () => footsteps(!!s.sneak, pace),
    sneaking: () => !!s.sneak,
    say: (text) => { const k = text.replace(/^.*?(turns|catches|drops|shrieks|squeals|snatches|pats|chants|hisses|points|falls|snare).*$/, '$1'); tally.said[k] = (tally.said[k] ?? 0) + 1; },
  };
  const goblins = new Goblins(new THREE.Scene(), world);
  goblins.rng = mulberry32(s.run ^ 0xD1CE);
  goblins.floor = fl; goblins.band = fl ? band(fl) : 0; goblins.hpMul = fl ? hpMul(fl) : 1; goblins.dmgBonus = fl ? dmgBonus(fl) : 0;
  goblins.maxFoes = fl ? maxFoesFor(fl) : MAX_FOES;
  // The same spawn as src/app/rolledGoblins.ts: one per room by depth, the nest first.
  const rooms = L.rooms.filter((r) => r.tag !== 'entrance').sort((a, b) => (a.tag === 'nest' ? -1 : b.tag === 'nest' ? 1 : a.depth - b.depth));
  let i = 0;
  for (const r of rooms) for (let k = 0, n = fl ? countFor(fl, r.tag) : r.tag === 'nest' ? 2 : 1; k < n && goblins.alive.length < goblins.maxFoes; k++, i++) {
    const budget = fl ? budgetFor(fl) + (r.tag === 'nest' && k === 0 ? 4 : 0) : r.tag === 'nest' && k === 0 ? 8 : undefined;
    goblins.spawn(rollGoblin(seedOf(s.run, i), budget), roomAt(r, k, 0), Math.PI, false, fl === FLOORS && r.tag === 'nest' ? 'keeper' : undefined);
  }
  const start = goblins.list.map((f) => ({ name: f.v.display, behaviour: f.st.behaviour, role: f.role, hp: f.st.hp }));

  const sword = MELEE.sword;
  const searching = new Set<Foe>(), tactics: Record<string, number> = {};
  let swingCd = 0, combo = 0, boltCd = 0, path: [number, number][] = [], pathFor = -1, pathT = 0;
  const fwd = new THREE.Vector3(), eye = new THREE.Vector3(), dir = new THREE.Vector3();
  const los = (a: THREE.Vector3, b: THREE.Vector3) => { const d = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(d / 0.4); for (let j = 1; j < n; j++) { const k = j / n; if (!walkableAt(L, a.x + (b.x - a.x) * k, a.z + (b.z - a.z) * k, 0)) return false; } return true; };
  const nearest = (): Foe | null => {
    let best: Foe | null = null, bd = Infinity;
    for (const f of goblins.alive) { const d = Math.hypot(f.root.position.x - P.x, f.root.position.z - P.z); if (d < bd) { bd = d; best = f; } }
    return best;
  };

  while (t < s.duration && !fell && goblins.alive.length) {
    pace = 0; t += DT; slowT = Math.max(0, slowT - DT); swingCd -= DT; boltCd -= DT; pathT -= DT;
    const f = nearest()!, G = f.root.position, d = Math.hypot(G.x - P.x, G.z - P.z), sees = los(P, G);
    aiming = s.style === 'shooter' && sees && d < 14 && d > 2.2;
    let speed = s.sneak ? 1.6 : aiming ? 2.5 : 5;
    if (slowT > 0) speed *= 0.5;
    if (aiming) {
      // Stand and shoot: the bolt flies at the goblin's chest; a reload takes 2 s.
      if (boltCd <= 0) {
        boltCd = 2; tally.boltsShot++;
        eye.set(P.x, 1.5, P.z); dir.set(G.x - P.x, f.st.height * 0.6 - 1.5, G.z - P.z).normalize();
        const h = goblins.hitTest(eye, dir, 30);
        if (h) { if (goblins.shoot(h.foe, 1, dir)) tally.boltsLanded++; else tally.boltsTurned++; }
        goblins.noise(P, 9);
      }
    } else if (d < sword.reach * 0.85) {
      if (swingCd <= 0) {
        swingCd = sword.swing; tally.swings++;
        fwd.set(G.x - P.x, 0, G.z - P.z).normalize();
        const n = goblins.slash(P.clone(), fwd, sword.reach, sword.arc, sword.damage[combo % 3], sword.heavy[combo % 3]).length;
        tally.cutsLanded += n; combo++;
        goblins.noise(P, n ? 6 : 3);
      }
    } else {
      // Walk the grid toward it (re-plan twice a second).
      if (pathT <= 0 || pathFor !== goblins.list.indexOf(f)) { path = bfs(L, cellOf(P.x, P.z), cellOf(G.x, G.z)); pathFor = goblins.list.indexOf(f); pathT = 0.5; }
      const [nx, ny] = path.length > 1 ? path[1] : path[0] ?? cellOf(G.x, G.z);
      const c = path.length > 1 ? cellCentre(nx, ny) : { x: G.x, z: G.z };
      const mx = c.x - P.x, mz = c.z - P.z, ml = Math.hypot(mx, mz), x0 = P.x, z0 = P.z;
      if (ml > 1e-3) {
        const step = Math.min(ml, speed * DT), px = P.x + (mx / ml) * step, pz = P.z + (mz / ml) * step;
        if (walkableAt(L, px, pz, 0.2)) P.set(px, 0, pz); else if (walkableAt(L, px, P.z, 0.2)) P.x = px; else if (walkableAt(L, P.x, pz, 0.2)) P.z = pz;
        if (path.length > 1 && ml < 0.3) path.shift();
      }
      pace = Math.hypot(P.x - x0, P.z - z0) / DT;
    }
    goblins.update(DT);
    for (const g of goblins.list) { if (g.state === 'search' && !searching.has(g)) { searching.add(g); tally.heardYou++; } if (g.tac !== 'none') tactics[g.tac] = (tactics[g.tac] ?? 0) + DT; }
  }
  return {
    name: s.name, seed: s.seed, run: s.run, floor: s.floor, style: s.style,
    outcome: fell ? 'fell' : goblins.alive.length ? 'time' : 'cleared', seconds: r2(t),
    player: { ...tally, hp: Math.max(0, tally.hp), at: [r2(P.x), r2(P.z)] },
    /** Goblin-seconds spent in each pack role. */
    tactics: Object.fromEntries(Object.entries(tactics).sort().map(([k, v]) => [k, r2(v)])),
    goblins: goblins.list.map((f, j) => ({ ...start[j], state: f.state, hpLeft: r2(Math.max(0, f.hp)), at: [r2(f.root.position.x), r2(f.root.position.z)] })),
  };
}

// ---- A bout with Kavik (src/fight): a scripted player against the seeded AI ----------------------------------------
function runFight(s: FightScript) {
  const fight = new Fight();
  fight.needed = s.needed;
  const ai = new KavikAI(s.level, mulberry32(s.seed));
  const R = mulberry32(s.seed ^ 0xF16);
  const moves: Record<string, number> = {}, outcomes: Record<string, number> = {};
  fight.onHit = (e) => { const k = `${e.by.name}:${e.move.id}`; moves[k] = (moves[k] ?? 0) + 1; outcomes[`${e.by.name}:${e.outcome}${e.blocked ? '(blocked)' : ''}`] = (outcomes[`${e.by.name}:${e.outcome}${e.blocked ? '(blocked)' : ''}`] ?? 0) + 1; };
  let frames = 0, hold: Pad = IDLE_PAD, holdFor = 0;
  const toward = () => Math.sign((fight.b.x - fight.a.x) * fight.right.x + (fight.b.z - fight.a.z) * fight.right.z) || 1;
  while (fight.phase !== 'matchEnd' && frames < 60 * 60 * 4) {
    frames++;
    if (--holdFor <= 0) {
      const p: Pad = { ...IDLE_PAD }, x = R();
      if (s.style === 'masher') {
        // Walks in and presses a random limb, now and then with a direction (a command move).
        p.x = fight.dist() > 1.1 ? toward() : x < 0.15 ? -toward() : 0;
        if (fight.dist() < 1.4) { const limb = (['lp', 'rp', 'lk', 'rk'] as const)[Math.floor(R() * 4)]; p[limb] = true; if (R() < 0.25) p.down = true; }
        holdFor = 4 + Math.floor(R() * 8);
      } else {
        // Holds back (blocks) most of the time, and pokes when it's close.
        p.x = -toward(); if (x < 0.3) p.down = true;
        if (fight.dist() < 1.2 && R() < 0.25) { p.x = 0; p.lp = true; }
        holdFor = 10 + Math.floor(R() * 20);
      }
      hold = p;
    }
    // A press is one frame; the stick is held.
    const pa: Pad = holdFor > 1 ? { ...hold, lp: false, rp: false, lk: false, rk: false } : hold;
    fight.step(pa, ai.pad(fight));
  }
  return {
    name: s.name, seed: s.seed, level: s.level,
    winner: fight.winner?.name ?? null, wins: fight.wins, rounds: fight.round, seconds: r2(frames / 60),
    hp: { player: r2(fight.a.hp), kavik: r2(fight.b.hp) },
    moves: Object.fromEntries(Object.entries(moves).sort()), outcomes: Object.fromEntries(Object.entries(outcomes).sort()),
  };
}
