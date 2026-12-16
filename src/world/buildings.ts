// Prefab buildings from building files (content/buildings/*.building.json, the BuildingModule export that Iron
// Sparrow's ward generator also reads; src/world/prefab.ts has the format). In the town a few stand on the outskirts
// round the green, door toward it; in the dungeon a hall may hold the low ruin of one (src/dungeon/dungeon.ts).
// Every box goes through the world's static Batch with the town's pixel textures, so a building costs no extra draw
// calls beyond its materials.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { TexName } from '../tex/pixel';
import type { Batch } from './batch';
import type { Collider } from './index';
import { pixelTexture } from '../tex/pixel';
import { parseBuildingFile, footprintPoints, toWorld, type Placement, type Prefab } from './prefab';

const files = import.meta.glob('../../content/buildings/*.building.json', { eager: true, import: 'default' }) as Record<string, unknown>;
/** Every building file, sorted by id so a seed always picks the same one. A file that doesn't load is skipped. */
export const BUILDING_POOL: Prefab[] = Object.keys(files).sort().flatMap((k) => {
  const id = k.split('/').pop()!.replace(/\.building\.json$/, '');
  try { return [parseBuildingFile(files[k], { id })]; } catch (e) { console.warn(`Building file ${id}: ${e instanceof Error ? e.message : e}`); return []; }
});

/** BuildingModule materials → the town's pixel textures. */
export const MAT_TEX: Record<string, TexName> = { wood: 'planks', core: 'stone', stone: 'stone', brick: 'bricks', plaster: 'plaster', thatch: 'roofTiles', marble: 'paving', iron: 'stone' };
export const texFor = (mat: string): TexName => MAT_TEX[mat] ?? 'plaster';

const UNIT = new THREE.BoxGeometry(1, 1, 1);
/** Bake a placed prefab into a Batch, one material per BuildingModule material. */
export function renderPrefab(B: Batch, mat: (bm: string) => THREE.Material, pre: Prefab, at: Placement) {
  const y0 = at.y ?? 0;
  for (const b of pre.boxes) {
    const [x, z] = toWorld(at, b.x, b.z);
    B.add(mat(b.mat), UNIT, new THREE.Vector3(x, y0 + b.y, z), new THREE.Vector3(b.w, b.h, b.d), at.ry + b.yaw, b.pitch);
  }
}

/** Is (x, z) on a placed prefab's footprint, with `pad` round it? */
export function onPrefab(placed: { pre: Prefab; at: Placement }[], x: number, z: number, pad: number): boolean {
  for (const { pre, at } of placed) {
    const c = Math.cos(at.ry), s = Math.sin(at.ry), dx = x - at.x, dz = z - at.z;
    const lx = dx * c - dz * s, lz = dx * s + dz * c;   // world → local (inverse of toWorld)
    if (Math.abs(lx) < pre.w / 2 + pad && Math.abs(lz) < pre.d / 2 + pad) return true;
  }
  return false;
}

const segDist = (px: number, pz: number, [ax, az, bx, bz]: number[]) => {
  const vx = bx - ax, vz = bz - az, t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / (vx * vx + vz * vz || 1)));
  return Math.hypot(px - (ax + t * vx), pz - (az + t * vz));
};
const inCollider = (c: Collider, x: number, z: number, pad: number) => c.kind === 'circle'
  ? Math.hypot(x - c.x, z - c.z) < c.r + pad : x > c.minX - pad && x < c.maxX + pad && z > c.minZ - pad && z < c.maxZ + pad;

export interface TownPlan {
  /** The keep-out test of everything already planned (true = taken). */
  blocked: (x: number, z: number, pad: number) => boolean;
  colliders: Collider[];
  /** The green the doors face, and the ring the search starts from. */
  centre: { x: number; z: number; rx: number; rz: number };
  /** Paths to keep open (exits, gates), as segments [ax, az, bx, bz]. */
  paths: number[][];
  /** Stay inside the flat play area. */
  limit: number;
  count: number;
}

/** Find room for up to `count` prefabs, nearest the green first: on clear, flat ground, off the paths, door toward the green when it fits. */
export function planTown(pool: Prefab[], plan: TownPlan): { pre: Prefab; at: Placement }[] {
  const out: { pre: Prefab; at: Placement }[] = [], C = plan.centre;
  const free = (pre: Prefab, at: Placement) => footprintPoints(pre, at, 1.5).every(([x, z]) =>
    Math.abs(x) < plan.limit && Math.abs(z) < plan.limit && !plan.blocked(x, z, 0) && !onPrefab(out, x, z, 2)
    && plan.paths.every((p) => segDist(x, z, p) > 3) && !plan.colliders.some((c) => inCollider(c, x, z, 0.3)));
  // Candidates every metre over the play area, nearest the green's edge first (the town grows outward).
  const spots: [number, number, number][] = [];
  for (let x = -plan.limit; x <= plan.limit; x++) for (let z = -plan.limit; z <= plan.limit; z++)
    spots.push([x, z, Math.hypot((x - C.x) / C.rx, (z - C.z) / C.rz)]);
  spots.sort((a, b) => a[2] - b[2]);
  for (const pre of pool) {
    if (out.length >= plan.count) break;
    let found: Placement | null = null;
    for (const [x, z, k] of spots) {
      if (k < 1) continue;
      const face = Math.round(Math.atan2(-(C.x - x), -(C.z - z)) / (Math.PI / 2));   // door side (local -z) toward the green
      for (const t of [face, face + 1, face - 1]) {
        const at = { x, z, ry: t * (Math.PI / 2) };
        if (free(pre, at)) { found = at; break; }
      }
      if (found) break;
    }
    if (found) out.push({ pre, at: found });
  }
  return out;
}

/**
 * A placed prefab as standalone meshes (one per material, unlit, tinted), for scenes without the world's Batch: the
 * dungeon. UVs are projected from world space, half a metre to a tile, like the Batch.
 */
export function prefabMeshes(pre: Prefab, at: Placement, tint: THREE.ColorRepresentation): THREE.Mesh[] {
  const byMat = new Map<TexName, THREE.BufferGeometry[]>(), y0 = at.y ?? 0, n = new THREE.Vector3();
  for (const b of pre.boxes) {
    const [x, z] = toWorld(at, b.x, b.z);
    const g = new THREE.BoxGeometry(b.w, b.h, b.d);
    if (b.pitch) g.rotateX(b.pitch);
    g.rotateY(at.ry + b.yaw).translate(x, y0 + b.y, z);
    const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      n.fromBufferAttribute(nor, i);
      const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z), px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      if (ay >= ax && ay >= az) uv.setXY(i, px / 2, pz / 2); else if (ax >= az) uv.setXY(i, pz / 2, py / 2); else uv.setXY(i, px / 2, py / 2);
    }
    const t = texFor(b.mat), list = byMat.get(t) ?? [];
    list.push(g); byMat.set(t, list);
  }
  return [...byMat].map(([t, gs]) => {
    const m = new THREE.Mesh(mergeGeometries(gs), new THREE.MeshBasicMaterial({ map: pixelTexture(t), color: tint }));
    gs.forEach((g) => g.dispose());
    m.name = `prefab:${pre.id}:${t}`;
    return m;
  });
}
