// Smarter goblins (2026-12-16): pathfinding round walls, hearing tied to how you move (sneak to stay quiet), and
// pack roles (press, flank, hang back). Headless, on hand-built rooms, with a seeded dice stream.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { installFakeDom } from '../replay/dom';
import { generate, mulberry32, walkableAt, cellCentre, N, type Layout } from '../../src/dungeon/gen';
import { Goblins, footsteps, type Foe, type FoeWorld } from '../../src/foes/goblins';
import { navFor } from '../../src/foes/nav';
import { rollGoblin } from '../../src/traits/goblin';
import { seedOf } from '../../src/traits/roll';

installFakeDom();

/** A hand-built floor: '#' rock, '.' floor, drawn from the top row down (rows are grid y, columns grid x). */
function floorPlan(rows: string[]): Layout {
  const grid = new Uint8Array(N * N);
  rows.forEach((row, y) => [...row].forEach((c, x) => { if (c === '.') grid[(y + 1) * N + x + 1] = 1; }));
  return { seed: 1, theme: 'Ancient', grid, rooms: [], torches: [] };
}
const at = (x: number, y: number) => { const c = cellCentre(x + 1, y + 1); return new THREE.Vector3(c.x, 0, c.z); };

function scene(L: Layout, opts: { band?: number; noise?: () => number; sneaking?: () => boolean; nav?: boolean } = {}) {
  const P = new THREE.Vector3();
  let hurt = 0;
  const world: FoeWorld = {
    walkable: (x, z) => walkableAt(L, x, z), player: P, aiming: () => false,
    hurt: (d) => { hurt += d; }, steal: () => 0, loot: () => {}, say: () => {},
    nav: opts.nav === false ? undefined : () => navFor(L, world.walkable),
    noise: opts.noise, sneaking: opts.sneaking,
  };
  const g = new Goblins(new THREE.Scene(), world);
  g.rng = mulberry32(7); g.band = opts.band ?? 0;
  return { g, P, world, get hurt() { return hurt; } };
}
/** A goblin with the given behaviour (re-rolled until one fits, so its stats stay real). */
function spawn(g: Goblins, where: THREE.Vector3, behaviour: string, ranged = false): Foe {
  for (let i = 0; i < 4000; i++) {
    const v = rollGoblin(seedOf(1234, i));
    const f = g.spawn(v, where.clone(), 0, true);
    if (f && f.st.behaviour === behaviour && (f.st.range > 0) === ranged) return f;
    if (f) { g.group.remove(f.root); g.list.pop(); }
  }
  throw new Error(`no ${behaviour} rolled`);
}
const run = (g: Goblins, s: number, each?: () => void) => { for (let t = 0; t < s; t += 1 / 30) { each?.(); g.update(1 / 30); } };

// Two rooms joined by a door at the far end of the wall between them (cells are 2 m: the top room is 22 m by 6 m).
const TWO_ROOMS = [
  '...........',
  '...........',
  '...........',
  '#########..',
  '...........',
  '...........',
  '...........',
];

describe('goblin pathfinding', () => {
  it('every room of a generated dungeon can path to every other, and each path leg is walkable', () => {
    for (const seed of [3, 42, 20261216]) {
      const L = generate(seed), nav = navFor(L, (x, z) => walkableAt(L, x, z));
      const centres = L.rooms.map((r) => cellCentre(r.cx, r.cy));
      for (const a of centres) for (const b of centres) {
        const p = nav.path(a, b);
        expect(p, `seed ${seed}`).not.toBeNull();
        const end = p![p!.length - 1];
        expect(Math.hypot(end.x - b.x, end.z - b.z)).toBeLessThan(0.01);
        let from = a;
        for (const c of p!) { expect(nav.clear(from, c) || Math.hypot(c.x - from.x, c.z - from.z) < 2.9).toBe(true); from = c; }
      }
    }
  });

  it('an alerted goblin goes round the wall through the door instead of pressing into it', () => {
    const L = floorPlan(TWO_ROOMS);
    const reach = (useNav: boolean) => {
      const s = scene(L, { nav: useNav });
      s.P.copy(at(2, 5));
      const f = spawn(s.g, at(2, 1), 'rusher');
      s.g.wound(f, 0.001);   // alerts it
      let t = 0;
      for (; t < 20 && f.root.position.distanceTo(s.P) > 1.6; t += 1 / 30) s.g.update(1 / 30);
      return t;
    };
    expect(reach(true)).toBeLessThan(10);
    expect(reach(false)).toBeGreaterThanOrEqual(20);   // the old straight walk sticks on the wall
  });
});

describe('goblin hearing', () => {
  it('footsteps: sneaking is near silent, a sprint carries furthest', () => {
    expect(footsteps(true, 0)).toBe(0);
    expect(footsteps(true, 1.6)).toBeLessThan(footsteps(false, 2.5));
    expect(footsteps(false, 2.5)).toBeLessThan(footsteps(false, 5));
    expect(footsteps(false, 5)).toBeLessThan(footsteps(false, 8));
  });

  it('a goblin round the corner hears you run and comes looking, but not if you sneak past', () => {
    const L = floorPlan(TWO_ROOMS);
    for (const [sneak, want] of [[false, 'search'], [true, 'idle']] as const) {
      const s = scene(L, { noise: () => footsteps(sneak, sneak ? 1.6 : 8), sneaking: () => sneak });
      s.P.copy(at(4, 4));
      const f = spawn(s.g, at(4, 2), 'skirmisher');   // 4 m away, behind the wall
      run(s.g, 0.2);
      expect(f.state, sneak ? 'sneaking' : 'running').toBe(want);
      expect(f.alerted).toBe(false);
    }
  });

  it('a searching goblin walks over to the noise, and spots you when it gets you in view', () => {
    const L = floorPlan(TWO_ROOMS);
    const s = scene(L, { noise: () => 0 });
    s.P.copy(at(8, 5));
    const f = spawn(s.g, at(8, 1), 'skirmisher');   // 8 m away through the wall, near the door
    s.g.noise(s.P, 16);
    expect(f.state).toBe('search');
    run(s.g, 12);
    expect(f.alerted).toBe(true);
  });

  it('walls muffle a noise: a crossbow heard down the hall is not heard through rock at the same distance', () => {
    const L = floorPlan(TWO_ROOMS);
    const open = scene(L), shut = scene(L);
    const fo = spawn(open.g, at(0, 1), 'skirmisher'), fs = spawn(shut.g, at(4, 1), 'skirmisher');
    open.g.noise(at(5, 1), 12 / fo.ears);   // 10 m down the open room: within 12 m
    shut.g.noise(at(4, 6), 12 / fs.ears);   // 10 m through the wall: muffled to 16 m, out of range
    expect(fo.state).toBe('search');
    expect(fs.state).toBe('idle');
  });

  it('sneaking lets you get closer before a goblin in plain view spots you', () => {
    const L = floorPlan(TWO_ROOMS.slice(0, 3));
    for (const [sneak, want] of [[false, true], [true, false]] as const) {
      const s = scene(L, { noise: () => 0, sneaking: () => sneak });
      s.P.copy(at(10, 1));
      const f = spawn(s.g, at(0, 1), 'rusher');   // 20 m: out of sight range either way
      f.root.position.x = s.P.x - 9;              // 9 m away, in plain view
      run(s.g, 0.1);
      expect(f.alerted, sneak ? 'sneaking' : 'walking').toBe(want);
    }
  });

  it('a hidden ambusher springs at 4 m on a loud step, but lets a sneaking player get closer', () => {
    const L = floorPlan(TWO_ROOMS.slice(0, 3));
    for (const [foot, want] of [[7, true], [1.5, false]] as const) {
      const s = scene(L, { noise: () => foot });
      s.P.copy(at(5, 1));
      const f = spawn(s.g, at(0, 1), 'ambusher');
      f.root.position.x = s.P.x - 3.2;
      run(s.g, 0.1);
      expect(f.alerted).toBe(want);
    }
  });
});

describe('goblin packs', () => {
  const ARENA = Array.from({ length: 13 }, () => '.............');
  it('a pack gets a plan: a rusher pins you and the others come round your sides', () => {
    const s = scene(floorPlan(ARENA), { band: 1 });
    s.P.copy(at(6, 6));
    // Rushers all (skirmishers hop back after a blow, which muddles where they stand); the nearest pins you.
    const rusher = spawn(s.g, at(6, 1), 'rusher'), a = spawn(s.g, at(5, 0), 'rusher'), b = spawn(s.g, at(7, 0), 'rusher');
    for (const f of s.g.list) s.g.wound(f, 0.001);
    run(s.g, 0.6);
    expect(rusher.tac).toBe('press');
    expect([a.tac, b.tac].sort()).toEqual(['flank', 'flank']);
    // Where each flanker is as it comes within reach: either side of you, not queued behind the rusher.
    const ang = (f: Foe) => Math.atan2(f.root.position.x - s.P.x, f.root.position.z - s.P.z);
    const diff = (x: number, y: number) => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y)));
    const arrived = new Map<Foe, number>();
    run(s.g, 8, () => { for (const f of [a, b]) if (!arrived.has(f) && f.root.position.distanceTo(s.P) < f.st.reach + 1.2) arrived.set(f, ang(f)); });
    expect(arrived.size).toBe(2);
    expect(diff(arrived.get(a)!, arrived.get(b)!)).toBeGreaterThan(Math.PI / 2);
    for (const x of arrived.values()) expect(diff(x, Math.PI)).toBeGreaterThan(0.7);   // the rusher came from the north (angle π); 40°+ off its line
    expect(s.hurt).toBeGreaterThan(0);
  });

  it('a coward hangs back until someone else is on you; a pack of four sends two in', () => {
    const s = scene(floorPlan(ARENA), { band: 1 });
    s.P.copy(at(6, 6));
    const rusher = spawn(s.g, at(6, 0), 'rusher'), a = spawn(s.g, at(5, 0), 'skirmisher'), coward = spawn(s.g, at(7, 0), 'coward');
    for (const f of s.g.list) s.g.wound(f, 0.001);
    run(s.g, 0.6);
    expect([rusher.tac, a.tac, coward.tac]).toEqual(['press', 'flank', 'hang']);
    const b = spawn(s.g, at(4, 0), 'skirmisher');
    s.g.wound(b, 0.001);
    run(s.g, 0.6);
    expect([rusher, a, b].filter((f) => f.tac === 'press')).toHaveLength(2);
    expect(coward.tac).toBe('hang');
  });

  it('on the first floors, without a leader, they all just come at you', () => {
    const s = scene(floorPlan(ARENA), { band: 0 });
    s.P.copy(at(6, 6));
    const fs = [spawn(s.g, at(6, 0), 'rusher'), spawn(s.g, at(5, 0), 'skirmisher'), spawn(s.g, at(7, 0), 'skirmisher')];
    for (const f of fs) s.g.wound(f, 0.001);
    run(s.g, 0.6);
    expect(fs.map((f) => f.tac)).toEqual(['press', 'press', 'press']);
  });

  it('out of sight they go where the pack last saw you', () => {
    const L = floorPlan(TWO_ROOMS);
    const s = scene(L);
    s.P.copy(at(4, 1));   // 10 m off, in view
    const f = spawn(s.g, at(9, 1), 'rusher');
    s.g.wound(f, 0.001);
    run(s.g, 0.2);   // it sees you
    s.P.copy(at(2, 5));   // you slip behind the wall
    run(s.g, 1.5);
    // It heads for where you were (west along the top room), not straight at the wall.
    expect(f.root.position.x).toBeLessThan(at(9, 1).x - 2);
    expect(Math.abs(f.root.position.z - at(0, 1).z)).toBeLessThan(1.5);
  });
});
