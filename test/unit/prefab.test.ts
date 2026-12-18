import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseBuildingFile, prefabColliders, footprintPoints, ruinOf, toWorld, BUILDING_FORMAT } from '../../src/world/prefab';
import { mulberry32 } from '../../src/dungeon/gen';

// The building files the game ships (copied from Iron Sparrow's starter set, IS main since #21).
const dir = fileURLToPath(new URL('../../content/buildings/', import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith('.building.json')).sort();
const load = (f: string) => parseBuildingFile(JSON.parse(readFileSync(dir + f, 'utf8')), { id: f.replace('.building.json', '') });

const world = (cells: number[][], walls: number[][] = [], pieces: unknown[][] = []) =>
  ({ format: 'build-world', version: 3, cell: 0.5, thin: 0.15, mats: ['wood', 'brick'], cells, walls, pieces, decor: [], markers: [] });

describe('building files', () => {
  it('loads every shipped file with a ground storey', () => {
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const pre = load(f);
      expect(pre.boxes.length).toBeGreaterThan(10);
      expect(pre.w).toBeGreaterThan(3);
      expect(pre.d).toBeGreaterThan(3);
      expect(prefabColliders(pre, { x: 0, z: 0, ry: 0 }).length).toBeGreaterThan(3);
    }
  });

  it('merges cells into fewer boxes and keeps materials by name', () => {
    const cells = [] as number[][];
    for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) cells.push([x, 0, z, 1]);
    const pre = parseBuildingFile({ format: BUILDING_FORMAT, version: 1, name: 'Slab', front: '-z', world: world(cells) });
    expect(pre.boxes).toHaveLength(1);
    expect(pre.boxes[0].mat).toBe('brick');
    expect(pre.w).toBe(2);
  });

  it('turns the door side to -z', () => {
    const cells = [[0, 0, 0, 0], [1, 0, 0, 0], [2, 0, 0, 0], [3, 0, 0, 0]];
    const plusX = parseBuildingFile({ format: BUILDING_FORMAT, version: 1, name: 'Bar', front: '+x', world: world(cells) });
    const minusZ = parseBuildingFile({ format: BUILDING_FORMAT, version: 1, name: 'Bar', front: '-z', world: world(cells) });
    expect([plusX.w, plusX.d]).toEqual([minusZ.d, minusZ.w]);
  });

  it('rejects files that are not buildings', () => {
    expect(() => parseBuildingFile({ format: 'something-else' })).toThrow();
    expect(() => parseBuildingFile(null)).toThrow();
  });
});

describe('placing a prefab', () => {
  const pre = load(files[0]);

  it('gives square ground colliders only, turned with the building', () => {
    for (const ry of [0, Math.PI / 2, Math.PI]) {
      const at = { x: 10, z: -4, ry };
      const cs = prefabColliders(pre, at);
      const hw = Math.max(pre.w, pre.d) / 2 + 0.2;
      for (const c of cs) {
        expect(c.kind).toBe('box');
        if (c.kind !== 'box') continue;
        expect(c.minX).toBeGreaterThan(at.x - hw); expect(c.maxX).toBeLessThan(at.x + hw);
        expect(c.minZ).toBeGreaterThan(at.z - hw); expect(c.maxZ).toBeLessThan(at.z + hw);
        if (c.top !== undefined) expect(c.top).toBeLessThan(0.61);
      }
    }
  });

  it('maps local to world with a quarter turn', () => {
    const [x, z] = toWorld({ x: 1, z: 2, ry: Math.PI / 2 }, 1, 0);
    expect(x).toBeCloseTo(1); expect(z).toBeCloseTo(1);
    expect(footprintPoints(pre, { x: 0, z: 0, ry: 0 }, 1).every(([px, pz]) => Math.abs(px) <= pre.w / 2 + 1.01 && Math.abs(pz) <= pre.d / 2 + 1.01)).toBe(true);
  });

  it('cuts a ruin under the given height, with climbable walls', () => {
    for (const f of files) {
      const ruin = ruinOf(load(f), 1.4, mulberry32(7));
      expect(ruin.boxes.length).toBeGreaterThan(0);
      for (const b of ruin.boxes) { expect(b.y + b.h / 2).toBeLessThan(1.41); expect(b.stairs).toBeFalsy(); expect(b.pitch).toBe(0); }
      expect(prefabColliders(ruin, { x: 0, z: 0, ry: 0 }, { climb: 1.4 }).every((c) => c.top !== undefined)).toBe(true);
    }
  });
});
