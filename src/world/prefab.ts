// Building files: buildings designed in the BuildingModule sandbox (Greiye/BuildingModule), the same files the Iron
// Sparrow ward generator places (Greiye/IronSparrow-DroneGame, src/world/grid/prefab.js on feat/grid-wards). The
// format is that branch's proposal and not final yet; this reader matches it field for field:
//   { "format": "iron-sparrow-building", "version": 1, "name", "districts", "front": "-z|+z|-x|+x", "weight",
//     "world": BuildWorld.serialize({ terrain: false }) }   // "build-world", version <= 3
// A bare BuildWorld save also loads (front "-z"). Boxes keep the BuildingModule material name ("wood", "brick" ...),
// so each game maps materials to its own look. Local frame: footprint centred on x = z = 0, ground at y = 0, door
// side toward -z.
import type { Collider } from './index';

export const BUILDING_FORMAT = 'iron-sparrow-building';
const BM_CELL = 0.5;
const PIECE_SIZE: Record<string, [number, number, number] | { run: number; rise: number }> = {
  floor: [2, 0.2, 2], floorS: [1, 0.2, 1], wall: [2, 2, 0.2], halfWall: [2, 1, 0.2], beam: [2, 0.2, 0.2], pole: [0.2, 2, 0.2], poleS: [0.2, 1, 0.2],
  roof26: { run: 2, rise: 1 }, roof45: { run: 2, rise: 2 }, stairs: { run: 2, rise: 2 },
};
const FRONT_YAW: Record<string, number> = { '-z': 0, '+x': -Math.PI / 2, '+z': Math.PI, '-x': Math.PI / 2 };

export interface PrefabBox { x: number; y: number; z: number; w: number; h: number; d: number; yaw: number; pitch: number; mat: string; src: string; stairs?: boolean }
export interface Prefab {
  id: string; name: string; districts: string[] | null; weight: number;
  w: number; d: number; h: number; floors: number;
  boxes: PrefabBox[]; markers: { kind?: string; x: number; y: number; z: number }[];
}
type Num = number;
interface BuildWorld {
  format: string; version?: number; cell?: number; thin?: number; mats?: string[];
  cells?: Num[][]; walls?: Num[][]; pieces?: (string | Num)[][]; markers?: { x: number; y?: number; z: number }[];
}

/** Greedy merge of unit cells ("x,y,z" keys) into boxes, in cell units: [x, y, z, nx, ny, nz]. */
function mergeCells(cells: Set<string>): Num[][] {
  const used = new Set<string>(), out: Num[][] = [];
  const free = (x: Num, y: Num, z: Num) => cells.has(`${x},${y},${z}`) && !used.has(`${x},${y},${z}`);
  const keys = [...cells].map((k) => k.split(',').map(Number)).sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0]);
  for (const [x, y, z] of keys) {
    if (!free(x, y, z)) continue;
    let nx = 1; while (free(x + nx, y, z)) nx++;
    let nz = 1; for (;;) { let ok = true; for (let i = 0; i < nx && ok; i++) ok = free(x + i, y, z + nz); if (!ok) break; nz++; }
    let ny = 1; for (;;) { let ok = true; for (let k = 0; k < nz && ok; k++) for (let i = 0; i < nx && ok; i++) ok = free(x + i, y + ny, z + k); if (!ok) break; ny++; }
    for (let a = 0; a < ny; a++) for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) used.add(`${x + i},${y + a},${z + k}`);
    out.push([x, y, z, nx, ny, nz]);
  }
  return out;
}

export function parseBuildingFile(json: unknown, { id = null as string | null } = {}): Prefab {
  const file = (typeof json === 'string' ? JSON.parse(json) : json) as Record<string, unknown> | null;
  const wrapped = file?.format === BUILDING_FORMAT;
  const world = (wrapped ? file!.world : file) as BuildWorld | null;
  if (!world || world.format !== 'build-world') throw new Error('not a building file or a BuildingModule save');
  if ((world.version ?? 0) > 3) throw new Error(`build-world version ${world.version} is newer than this reader (3)`);
  const C = world.cell ?? BM_CELL, thin = world.thin ?? 0.15, mats = world.mats ?? [];
  const matOf = (i: unknown) => mats[i as number] ?? 'stone';
  const boxes: PrefabBox[] = [];
  const byMat = new Map<string, Set<string>>();
  for (const [x, y, z, i] of world.cells ?? []) { const m = matOf(i); if (!byMat.has(m)) byMat.set(m, new Set()); byMat.get(m)!.add(`${x},${y},${z}`); }
  for (const [m, set] of byMat) for (const [x, y, z, nx, ny, nz] of mergeCells(set))
    boxes.push({ x: (x + nx / 2) * C, y: (y + ny / 2) * C, z: (z + nz / 2) * C, w: nx * C, h: ny * C, d: nz * C, yaw: 0, pitch: 0, mat: m, src: 'cell' });
  // Edge walls: axis 0 lies along x at z = z*C, axis 1 along z at x = x*C. Merged along the wall, then up.
  const wallSets = new Map<string, Set<string>>();
  for (const [x, y, z, a, i] of world.walls ?? []) {
    const key = `${a}|${matOf(i)}`;
    if (!wallSets.has(key)) wallSets.set(key, new Set());
    wallSets.get(key)!.add(a === 0 ? `${x},${y},${z}` : `${z},${y},${x}`);
  }
  for (const [key, set] of wallSets) {
    const [a, m] = key.split('|');
    for (const [u, y, v, nu, ny, nv] of mergeCells(set)) for (let k = 0; k < nv; k++) {
      const along = (u + nu / 2) * C, line = (v + k) * C;
      boxes.push(a === '0'
        ? { x: along, y: (y + ny / 2) * C, z: line, w: nu * C, h: ny * C, d: thin, yaw: 0, pitch: 0, mat: m, src: 'wall' }
        : { x: line, y: (y + ny / 2) * C, z: along, w: thin, h: ny * C, d: nu * C, yaw: 0, pitch: 0, mat: m, src: 'wall' });
    }
  }
  for (const [, defId, i, x, y, z, yaw] of world.pieces ?? []) {
    const sz = PIECE_SIZE[defId as string];
    if (!sz) continue;
    const at = { x: x as number, y: y as number, z: z as number, yaw: (yaw as number) || 0, mat: matOf(i), src: defId as string };
    if (Array.isArray(sz)) boxes.push({ ...at, w: sz[0], h: sz[1], d: sz[2], pitch: 0 });
    else boxes.push({ ...at, w: 2, h: 0.2, d: Math.hypot(sz.run, sz.rise), pitch: -Math.atan2(sz.rise, sz.run), stairs: defId === 'stairs' });
  }
  if (!boxes.length) throw new Error('the building file has no cells, walls or pieces');

  let X0 = Infinity, X1 = -Infinity, Y0 = Infinity, Y1 = -Infinity, Z0 = Infinity, Z1 = -Infinity;
  for (const b of boxes) {
    const c = Math.abs(Math.cos(b.yaw)), s = Math.abs(Math.sin(b.yaw)), hd = b.pitch ? (b.d / 2) * Math.cos(b.pitch) : b.d / 2;
    const hy = b.pitch ? (b.d / 2) * Math.abs(Math.sin(b.pitch)) + b.h / 2 : b.h / 2;
    const ex = (b.w / 2) * c + hd * s, ez = (b.w / 2) * s + hd * c;
    X0 = Math.min(X0, b.x - ex); X1 = Math.max(X1, b.x + ex); Z0 = Math.min(Z0, b.z - ez); Z1 = Math.max(Z1, b.z + ez);
    Y0 = Math.min(Y0, b.y - hy); Y1 = Math.max(Y1, b.y + hy);
  }
  const ox = (X0 + X1) / 2, oz = (Z0 + Z1) / 2;
  const front = wrapped && typeof file!.front === 'string' ? file!.front : '-z';
  const fy = FRONT_YAW[front] ?? 0, cf = Math.cos(-fy), sf = Math.sin(-fy);
  const rot = (x: number, z: number) => [cf * x + sf * z, -sf * x + cf * z];
  for (const b of boxes) { const [x, z] = rot(b.x - ox, b.z - oz); b.x = x; b.z = z; b.y -= Y0; b.yaw -= fy; }
  const markers = (world.markers ?? []).map((m) => { const [x, z] = rot(m.x - ox, m.z - oz); return { ...m, x, z, y: (m.y ?? 0) - Y0 }; });
  const quarter = Math.round(Math.abs(fy) / (Math.PI / 2)) % 2 === 1;
  const name = wrapped && typeof file!.name === 'string' ? file!.name : null;
  const height = Y1 - Y0;
  return {
    id: id ?? name ?? 'building', name: name ?? id ?? 'building',
    districts: wrapped && Array.isArray(file!.districts) ? file!.districts as string[] : null,
    weight: wrapped && typeof file!.weight === 'number' ? file!.weight : 1,
    w: quarter ? Z1 - Z0 : X1 - X0, d: quarter ? X1 - X0 : Z1 - Z0, h: height,
    floors: Math.max(1, Math.round((height - 1) / 3)),
    boxes, markers,
  };
}

/** Where a prefab stands: centre (x, z), ground y and a turn ry (a multiple of a quarter turn, so walls stay square). */
export interface Placement { x: number; z: number; y?: number; ry: number }

/** Local (x, z) to world, three.js rotation.y convention. */
export function toWorld(p: Placement, x: number, z: number): [number, number] {
  const c = Math.cos(p.ry), s = Math.sin(p.ry);
  return [p.x + x * c + z * s, p.z - x * s + z * c];
}

/**
 * Colliders for the storey you can walk in: every square box that reaches down to the ground. A low one (a sill, a
 * step, a ground slab) is something to stand on; anything taller is a wall. Upper floors and stairs get none: the
 * player's colliders are 2D footprints, so a floor overhead would block the room under it. With `climb`, walls up
 * to that height also get a top (a ruin you can climb over).
 */
export function prefabColliders(pre: Prefab, p: Placement, { step = 0.6, from = 0.5, climb = 0 } = {}): Collider[] {
  const out: Collider[] = [], seen = new Set<string>(), y0 = p.y ?? 0;
  for (const b of pre.boxes) {
    if (b.pitch || b.stairs) continue;
    const a = b.yaw + p.ry, n = Math.round(a / (Math.PI / 2));
    if (Math.abs(a - n * Math.PI / 2) > 0.01) continue;   // only square boxes make box colliders
    const q = ((n % 4) + 4) % 4;
    const bottom = b.y - b.h / 2, top = b.y + b.h / 2;
    if (bottom > from || top < 0.05) continue;
    const [cx, cz] = toWorld(p, b.x, b.z);
    const hw = (q % 2 ? b.d : b.w) / 2, hd = (q % 2 ? b.w : b.d) / 2;
    const c: Collider = { kind: 'box', minX: cx - hw, maxX: cx + hw, minZ: cz - hd, maxZ: cz + hd };
    if (top <= Math.max(step, climb)) c.top = y0 + top;   // `climb`: low ruin walls you can climb or vault
    const key = `${c.minX.toFixed(2)},${c.maxX.toFixed(2)},${c.minZ.toFixed(2)},${c.maxZ.toFixed(2)},${c.top ?? ''}`;
    if (!seen.has(key)) { seen.add(key); out.push(c); }
  }
  return out;
}

/** Points over a prefab's footprint (every metre, plus `pad` round it), in world space. */
export function footprintPoints(pre: Prefab, p: Placement, pad = 0, step = 1): [number, number][] {
  const out: [number, number][] = [], hw = pre.w / 2 + pad, hd = pre.d / 2 + pad;
  for (let x = -hw; x <= hw + 1e-6; x += Math.min(step, hw)) for (let z = -hd; z <= hd + 1e-6; z += Math.min(step, hd)) out.push(toWorld(p, x, z));
  return out;
}

/**
 * A ruin of the ground storey for a low ceiling: boxes below `height`, each cut to a ragged top under it; walls and
 * pieces kept with chance `keep` (cells always); stairs and roofs left out. For the dungeon's 3.2 m halls.
 */
export function ruinOf(pre: Prefab, height: number, R: () => number, keep = 0.8): Prefab {
  const boxes: PrefabBox[] = [];
  for (const b of pre.boxes) {
    if (b.pitch || b.stairs) continue;
    const bottom = b.y - b.h / 2, top = Math.min(b.y + b.h / 2, height * (0.55 + R() * 0.45));
    if (bottom >= height || top - bottom < 0.1) continue;
    if (b.src !== 'cell' && R() > keep) continue;
    boxes.push({ ...b, y: (bottom + top) / 2, h: top - bottom });
  }
  return { ...pre, id: pre.id + '-ruin', name: `Ruin of ${pre.name}`, h: Math.min(pre.h, height), floors: 1, boxes };
}
