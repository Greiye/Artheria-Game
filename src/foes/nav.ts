// Goblin pathfinding (Mike 2026-12-16: "improve what is already there"). A* over the dungeon's own 2 m grid, the
// same idea as Iron Sparrow's src/ai/nav.js (8 directions, no corner cutting, string-pulled into a few corners),
// scaled down: the dungeon is a 36 × 36 grid, so a search is a few hundred cells. No Three.js here, so the headless
// replays (test/replay) run it too.
// Libraries checked first: three-pathfinding (MIT) needs a navigation mesh we don't build, and Yuka (MIT) is a whole
// game-AI framework last released in 2022; a grid A* on the layout we already have is about 80 lines.
import { isFloor, cellOf, cellCentre, N, type Layout } from '../dungeon/gen';

export interface Pt { x: number; z: number }
export interface Nav {
  layout: Layout;
  /** Can a goblin walk the straight line from a to b (sampled every 0.4 m)? */
  clear(a: Pt, b: Pt): boolean;
  /** Corners from a to b, ending at b (or at the reachable cell nearest it). Null when a is off the grid. */
  path(a: Pt, b: Pt): Pt[] | null;
}

const DIRS: [number, number, number][] = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
const cache = new WeakMap<Layout, Nav>();

/** The nav for a layout (built once per floor). `walkable` is the goblins' own test, with its wall margin. */
export function navFor(L: Layout, walkable: (x: number, z: number) => boolean): Nav {
  const hit = cache.get(L);
  if (hit) return hit;
  const g = new Float32Array(N * N), parent = new Int32Array(N * N), stamp = new Int32Array(N * N), closed = new Int32Array(N * N);
  let search = 0;
  const ok = (i: number, j: number) => isFloor(L, i, j);
  const clear = (a: Pt, b: Pt) => {
    const d = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(d / 0.4);
    for (let k = 1; k <= n; k++) { const t = k / n; if (!walkable(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)) return false; }
    return true;
  };
  const path = (a: Pt, b: Pt): Pt[] | null => {
    const [si, sj] = cellOf(a.x, a.z), [ti, tj] = cellOf(b.x, b.z);
    if (!ok(si, sj)) return null;
    const s = sj * N + si, t = tj * N + ti, id = ++search;
    const h = (k: number) => { const dx = Math.abs((k % N) - ti), dz = Math.abs(((k / N) | 0) - tj); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); };
    // Binary heap of [f, cell].
    const heap: [number, number][] = [];
    const push = (f: number, k: number) => { heap.push([f, k]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
    const pop = () => { const top = heap[0], last = heap.pop()!; if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
    stamp[s] = id; g[s] = 0; parent[s] = -1; push(h(s), s);
    let best = s, bestH = h(s), found = false;
    while (heap.length) {
      const [, k] = pop();
      if (closed[k] === id) continue;
      closed[k] = id;
      if (k === t) { found = true; best = k; break; }
      const hk = h(k); if (hk < bestH) { bestH = hk; best = k; }
      const i = k % N, j = (k / N) | 0;
      for (const [di, dj, c] of DIRS) {
        const ii = i + di, jj = j + dj;
        if (!ok(ii, jj)) continue;
        if (di && dj && (!ok(ii, j) || !ok(i, jj))) continue;   // no cutting a wall's corner
        const kk = jj * N + ii;
        if (closed[kk] === id) continue;
        const gk = g[k] + c;
        if (stamp[kk] !== id || gk < g[kk]) { stamp[kk] = id; g[kk] = gk; parent[kk] = k; push(gk + h(kk), kk); }
      }
    }
    const cells: number[] = [];
    for (let k = best; k >= 0; k = parent[k]) cells.push(k);
    cells.reverse();
    const pts = cells.map((k) => cellCentre(k % N, (k / N) | 0));
    pts[pts.length - 1] = found && ok(ti, tj) ? { x: b.x, z: b.z } : pts[pts.length - 1];
    // String-pull: keep only the corners it can't see past.
    const out: Pt[] = [];
    let anchor: Pt = a;
    for (let i = 1; i < pts.length; i++) if (!clear(anchor, pts[i])) { out.push(pts[i - 1]); anchor = pts[i - 1]; }
    out.push(pts[pts.length - 1]);
    return out;
  };
  const nav: Nav = { layout: L, clear, path };
  cache.set(L, nav);
  return nav;
}

/** What a walker keeps between frames to follow a path. */
export interface Walker { path?: Pt[] | null; goal?: Pt; pathI?: number; repath?: number }

/** The point to head for right now on the way to `goal`: the goal itself when the way is clear, else the next
 *  corner of a path (re-planned when the goal moves more than 2 m, or every 1.5 s). */
export function steer(nav: Nav | null | undefined, w: Walker, from: Pt, goal: Pt, dt: number): Pt {
  if (!nav || nav.clear(from, goal)) { w.path = null; return goal; }
  w.repath = (w.repath ?? 0) - dt;
  const moved = !w.goal || Math.hypot(w.goal.x - goal.x, w.goal.z - goal.z) > 2;
  if (!w.path || moved || w.repath <= 0) { w.path = nav.path(from, goal); w.goal = { x: goal.x, z: goal.z }; w.pathI = 0; w.repath = 1.5; }
  const p = w.path;
  if (!p || !p.length) return goal;
  while ((w.pathI ?? 0) < p.length - 1 && Math.hypot(p[w.pathI!].x - from.x, p[w.pathI!].z - from.z) < 0.6) w.pathI!++;
  return p[w.pathI ?? 0];
}
