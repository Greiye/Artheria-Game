import * as THREE from 'three';
import { mergeMeshes } from './mergeMeshes';
import { pixelTexture, pixelArtTexture, rng, type TexName } from '../tex/pixel';
import { Batch } from './batch';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildSky, type TimeOfDay } from './sky';
import { tufts, leafMaterial, wind, type Tuft } from './foliage';
import { tuftCards, type TuftCard } from './tuftCards';
import { buildFences } from './fenceCards';
import { buildSkyCards } from './skyCards';
import { CARAVAN } from '../spanish/caravan';   // built later (main.ts): keep the fences clear of its camp
import { PERCH } from '../sky/perch';
import { RANGE, rangeClear, buildRange, type Butt } from './archery';   // skyrunner launch perch: keep trees and rocks off it
import { cardTree, cardMesh, CARD_COUNT } from './treeCards';
import { bushCard, bushMesh, BUSH_CARDS } from './bushCards';
import { buildFigure, buildCoach } from './figure';
import { heightAt, shapeGround, setFlatMask, buildMountains } from './terrain';
import { outlineStatic } from '../render/outline';
import { ivyFace, mossTop, mossFoot, flushIvyMoss } from './decor';
import { groundMaterial, outcrop } from './land';
import QUEST from '../../content/quest/missing-party.json';
import { buildSmoke, type Smoke } from './smoke';
import { buildTown, townClear, TOWN_LOTS, GATE, GREEN, type Town } from './town';
import { buildRiver, riverClear, WINDMILL, type River } from './river';
import { buildKavik } from './kavik';
import { BUILDING_POOL, planTown, renderPrefab, onPrefab, texFor } from './buildings';
import { prefabColliders } from './prefab';
import { TOWN_EXITS, WAGON_STOPS } from './regions';
import { GAME_PORTALS } from './gamePortals';
import { PALENGKE } from '../langs/tagalog';
import { TEAHOUSE } from '../langs/japanese';
import { GALLERY } from '../campfire/gallery';
import { DOJO } from '../dojo/dojo';
import { SKILL_TABLE } from '../skills/skills';
import { sinkGround } from './stairs';

// Rebuild R2 (docs/vision.md, docs/rebuild-plan.md): the start glade in the new look.
// Vintage Story environment (pixel-textured, lit, dense undergrowth) + Mega Man Legends figures
// (unlit, painted light) + golden-hour haze and light shafts. Layout, ids and the World contract are
// unchanged from the legacy build (D7, F1.2–F1.4, F2.2–F2.3, D13), so gameplay and tests carry over.

// `top` (v0.04): the collider is a solid that height you can stand on, step onto, vault or climb.
// Without it a collider is a wall as tall as anything the player can reach.
interface CircleCollider { kind: 'circle'; x: number; z: number; r: number; top?: number }
interface BoxCollider { kind: 'box'; minX: number; maxX: number; minZ: number; maxZ: number; top?: number }
export type Collider = CircleCollider | BoxCollider;

export interface World {
  scene: THREE.Scene;
  colliders: Collider[];
  spawn: { pos: THREE.Vector3; yaw: number };
  bounds: number;               // half-size of the walkable square (F1.3)
  readonly sunElevationDeg: number;      // F2.2: < 15° for the sunset
  readonly time: TimeOfDay;              // v0.04: day / sunset / night
  trees: [number, number][];             // v0.06 T2: where the trees stand (birdsong zones)
  lanterns: THREE.Vector3[];             // v0.06 W3: every lantern (town, lamp posts, library door)
  setTime(t: TimeOfDay): void;
  sky: ReturnType<typeof buildSky>;
  libraryDoor: THREE.Mesh;      // F2.3: 3.4 m wooden door, locked until F3.4
  natalieTarget: THREE.Object3D; // F3: E on Natalie opens her dialogue
  town: Town;                    // v0.04: the storybook town (src/world/town.ts)
  smoke: Smoke;                  // UX pass: chimney smoke (src/world/smoke.ts)
  river: River;                  // references review: the river, its bridges and the windmill (src/world/river.ts)
  heightAt(x: number, z: number): number;   // v0.04 hills: ground height
  stations: { mirror: THREE.Object3D; anvil: THREE.Object3D; banner: THREE.Object3D; campfire: THREE.Object3D; bedroll: THREE.Object3D };   // Phase B forges + C sketchbook: E opens them
  campfireFlame: THREE.Mesh;                                  // B8: flickers in main.ts
  bannerCloth: THREE.Mesh;                                    // B10: the page on the writing desk; its map is the stamped sketch
  doorOpen: boolean;
  openDoor(instant?: boolean): void; // F3.4 `unlock:library_door`; open from the start (Mike 2026-11-06)
  standees: Record<string, THREE.Object3D>;  // placeholder characters; .glb model slots replace them
  archery: Butt[];              // Mike 2026-11-06: Candor's three straw butts
  solids: THREE.Object3D[];     // F4.2: what a bolt can stick in (the ground is handled separately)
  update(t: number, camera: THREE.Camera): void;
  setShadows(on: boolean): void;   // F1.1
  setFogDistance(far: number): void; // F1.1
  setFoliage(density: number): void;  // R3 perf: 0..1 share of undergrowth tufts drawn (preset-driven)
}

const HALF = 50; // F1.2: ~100 x 100 m start area
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export function buildWorld(): World {
  const scene = new THREE.Scene();
  const colliders: Collider[] = [];
  const R = rng(20261016);
  const SUN_ELEV = 13, SUN_AZ = 38;
  const sky = buildSky(scene, SUN_ELEV, SUN_AZ);
  sky.setTime('sunset');   // v0.04: every visit starts at a dark sunset
  buildMountains(scene);
  const skyCards = buildSkyCards(scene);   // quad detail 3: rolling hill cards and drifting clouds

  // One lit material per pixel texture (Lambert: cheap on phones, takes shadows).
  const mats = new Map<TexName, THREE.MeshLambertMaterial>();
  const tex = (n: TexName) => mats.get(n) ?? (mats.set(n, new THREE.MeshLambertMaterial({ map: pixelTexture(n) })), mats.get(n)!);
  // Town style 2: the town's own materials use the pixel-art cut of the same tiles (the countryside stays painted).
  const townMats = new Map<TexName, THREE.MeshLambertMaterial>();
  const townTex = (n: TexName) => townMats.get(n) ?? (townMats.set(n, new THREE.MeshLambertMaterial({ map: pixelArtTexture(n) })), townMats.get(n)!);
  const B = new Batch();
  const solids: THREE.Object3D[] = [];
  const shadowCasters: THREE.Object3D[] = [];

  // ---------- ground ----------
  const groundGeo = new THREE.PlaneGeometry(HALF * 2 + 60, HALF * 2 + 60, 80, 80).rotateX(-Math.PI / 2);
  const gUV = groundGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < gUV.count; i++) gUV.setXY(i, gUV.getX(i) * (HALF * 2 + 60), gUV.getY(i) * (HALF * 2 + 60));   // 1 tile per metre
  // Shaped once the keep-out zones are known (below): v0.04 hills at the edge, style pass 2 bumps in the meadow.
  const ground = new THREE.Mesh(groundGeo, groundMaterial());
  ground.name = 'ground';
  scene.add(ground);
  // Bare-earth patches: alpha-blended dirt decals along the walk.
  const dirtMat = new THREE.MeshLambertMaterial({ map: pixelTexture('dirt'), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 });
  dirtMat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      vec2 dc = vMapUv2 - 0.5; diffuseColor.a *= smoothstep(0.5, 0.3, length(dc));`).replace('void main() {', 'varying vec2 vMapUv2;\nvoid main() {');
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'attribute vec2 edge;\nvarying vec2 vMapUv2;\nvoid main() {\n  vMapUv2 = edge;').replace('#include <uv_vertex>', '#include <uv_vertex>');
  };
  // Dirt patches, merged into one mesh (one draw call): `edge` keeps 0..1 across each patch for the soft rim,
  // `uv` is scaled by the patch size so the dirt texture keeps the same pixel size on every patch.
  const patches = ([[0, 6, 2.2], [0, -10, 2.6], [0, -15.5, 3.4], [-4.2, -2.2, 2.2]] as const).map(([x, z, r]) => {
    const g = new THREE.CircleGeometry(r, 20).rotateX(-Math.PI / 2).translate(x, 0.006, z);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    g.setAttribute('edge', uv.clone());
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * r * 2, uv.getY(i) * r * 2);
    return g;
  });
  const decals = new THREE.Mesh(mergeGeometries(patches), dirtMat);
  decals.name = 'dirt-patches'; decals.raycast = () => {};
  scene.add(decals);

  // ---------- paved path spawn -> library ----------
  const pave = (z0: number, z1: number, gap: number) => {
    for (let z = z0; z1 > z0 ? z <= z1 : z >= z1; z += z1 > z0 ? 0.7 : -0.7) {
      for (const x of [-0.36, 0.36]) {
        if (R() < gap) continue;
        B.box(tex('paving'), V(x + (R() - 0.5) * 0.06, 0.025, z), 0.64, 0.05, 0.64, (R() - 0.5) * 0.12);
      }
    }
  };
  pave(1.6, 9, 0.14);

  // v0.06 W1: the rune dais, its pillars, the lectern and the book are gone; the paving now runs straight from the
  // spawn to the library. The red book is read in the town library. (No random draws here, so the scatter is unchanged.)
  for (let z = 1.2; z >= -2.6; z -= 0.7) for (const x of [-0.36, 0.36]) B.box(tex('paving'), V(x + Math.sin(z * 7 + x) * 0.03, 0.025, z), 0.64, 0.05, 0.64, Math.sin(z * 3 + x * 5) * 0.06);
  const glowBits: THREE.Mesh[] = [];

  // ---------- F2.3 / D13: the Ruined Library ----------
  // Giant scorched stone hall up the path, front toward spawn, 3.4 m door (2x player). Roof burned away.
  const LIB = { x: 0, front: -18, w: 26, d: 24, h: 8.5 };
  const DOOR = { w: 1.8, h: 3.4 };
  const back = LIB.front - LIB.d, midZ = LIB.front - LIB.d / 2, T = 0.8;
  const wall = (x: number, y: number, z: number, w: number, h: number, d: number, t: TexName = 'bricks') => B.box(tex(t), V(x, y, z), w, h, d);
  const side = (LIB.w - DOOR.w) / 2;
  wall(-(DOOR.w / 2 + side / 2), LIB.h / 2, LIB.front, side, LIB.h, T);
  wall(DOOR.w / 2 + side / 2, LIB.h / 2, LIB.front, side, LIB.h, T);
  wall(0, DOOR.h + (LIB.h - DOOR.h) / 2, LIB.front, DOOR.w, LIB.h - DOOR.h, T);
  wall(-LIB.w / 2, LIB.h / 2, midZ, T, LIB.h, LIB.d);
  wall(LIB.w / 2, LIB.h / 2, midZ, T, LIB.h, LIB.d);
  wall(0, LIB.h / 2, back, LIB.w, LIB.h, T);
  // Buttresses (mossy at the foot), plinth and cornice in lighter stone: built grand, then burned.
  for (const x of [-LIB.w / 2, -LIB.w / 4, LIB.w / 4, LIB.w / 2]) {
    wall(x, LIB.h * 0.4, LIB.front + 0.6, 1.2, LIB.h * 0.8, 1.2, 'stone');
    wall(x, 0.5, LIB.front + 0.6, 1.5, 1.0, 1.5, 'mossStone');
  }
  wall(0, 0.3, LIB.front + 0.5, LIB.w + 0.4, 0.6, 0.3, 'mossStone');
  wall(0, LIB.h - 0.2, LIB.front + 0.1, LIB.w + 0.6, 0.4, T + 0.3, 'stone');
  // Door frame and broken crenellations.
  wall(-DOOR.w / 2 - 0.25, DOOR.h / 2 + 0.1, LIB.front + 0.45, 0.4, DOOR.h + 0.2, 0.3, 'stone');
  wall(DOOR.w / 2 + 0.25, DOOR.h / 2 + 0.1, LIB.front + 0.45, 0.4, DOOR.h + 0.2, 0.3, 'stone');
  wall(0, DOOR.h + 0.3, LIB.front + 0.45, DOOR.w + 0.9, 0.4, 0.3, 'stone');
  for (let x = -LIB.w / 2 + 0.8; x < LIB.w / 2; x += 1.9) {
    if (R() < 0.3) continue;
    const mh = 0.6 + R() * 0.7;
    wall(x, LIB.h + mh / 2, LIB.front, 0.9, mh, T, R() < 0.5 ? 'bricks' : 'stone');
  }
  // Ivy curtains on the front face: alpha leaf slabs, thickest near the corners.
  const ivy = leafMaterial('leaves');
  const ivyB = new Batch();
  for (let i = 0; i < 16; i++) {
    const x = (R() < 0.5 ? -1 : 1) * (3 + R() * (LIB.w / 2 - 3.5)), h = 1.5 + R() * 4.5;
    ivyB.box(ivy, V(x, LIB.h - h / 2 - R() * 1.5, LIB.front + 0.46 + R() * 0.05), 0.8 + R() * 1.6, h, 0.08);
  }
  ivyB.flush(scene, 'ivy').forEach((m) => { m.raycast = () => {}; shadowCasters.push(m); });
  // Decor 6: real 3D ivy climbing the library's outer side and back walls, moss along its foot.
  for (const sd of [-1, 1]) {
    const o = V(sd * (LIB.w / 2 + T / 2), 0, LIB.front), along = V(0, 0, -1), n = V(sd, 0, 0);
    ivyFace(o, along, n, LIB.d, LIB.h, 12);
    mossFoot(o, along, n, LIB.d, 40);
  }
  ivyFace(V(-LIB.w / 2, 0, back - T / 2), V(1, 0, 0), V(0, 0, -1), LIB.w, LIB.h, 10);
  mossFoot(V(-LIB.w / 2, 0, back - T / 2), V(1, 0, 0), V(0, 0, -1), LIB.w, 40);
  // Fallen blocks at the base (orc fire, D13).
  for (let i = 0; i < 9; i++) {
    const x = (R() * 2 - 1) * (LIB.w / 2 - 1), z = LIB.front + 1.2 + R() * 2.5;
    if (Math.abs(x) < 3.2) continue;
    const s = 0.4 + R() * 0.6;
    B.add(tex(R() < 0.5 ? 'bricks' : 'stone'), new THREE.BoxGeometry(1, 1, 1), V(x, s * 0.35, z), V(s * 1.3, s * 0.8, s), R() * 6, (R() - 0.5) * 0.3, (R() - 0.5) * 0.3);
    colliders.push({ kind: 'circle', x, z, r: s * 1.1 });
  }
  const box = (minX: number, maxX: number, minZ: number, maxZ: number) => colliders.push({ kind: 'box', minX, maxX, minZ, maxZ });
  box(-LIB.w / 2 - T / 2, -DOOR.w / 2, LIB.front - T / 2, LIB.front + 1.2);
  box(DOOR.w / 2, LIB.w / 2 + T / 2, LIB.front - T / 2, LIB.front + 1.2);
  box(-LIB.w / 2 - T / 2, -LIB.w / 2 + T / 2, back - T / 2, LIB.front);
  box(LIB.w / 2 - T / 2, LIB.w / 2 + T / 2, back - T / 2, LIB.front);
  box(-LIB.w / 2, LIB.w / 2, back - T / 2, back + T / 2);
  const doorCollider: Collider = { kind: 'box', minX: -DOOR.w / 2, maxX: DOOR.w / 2, minZ: LIB.front - T / 2, maxZ: LIB.front + 1.2 };
  colliders.push(doorCollider);
  // The door: its own unit-box mesh scaled to 1.8 x 3.4 m (the door texture is drawn for that shape).
  const libraryDoor = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), tex('door'));
  libraryDoor.name = 'library_door';
  libraryDoor.scale.set(DOOR.w, DOOR.h, 0.2);
  libraryDoor.position.set(DOOR.w / 2, DOOR.h / 2, 0);
  const hinge = new THREE.Group();
  hinge.position.set(-DOOR.w / 2, 0, LIB.front + 0.35);
  hinge.add(libraryDoor);
  scene.add(hinge);
  shadowCasters.push(libraryDoor);
  solids.push(libraryDoor);
  // A warm lantern either side of the door (bloom).
  const libLanterns: THREE.Vector3[] = [];
  const lamp = new THREE.MeshBasicMaterial({ color: new THREE.Color('#FFC878').multiplyScalar(1.7) });
  for (const x of [-1.6, 1.6]) {
    B.box(tex('wood'), V(x, 2.7, LIB.front + 0.55), 0.08, 0.5, 0.3);
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.3, 0.22), lamp);
    l.position.set(x, 2.45, LIB.front + 0.72); scene.add(l); glowBits.push(l); libLanterns.push(l.position.clone());
  }
  pave(-2.9, LIB.front + 0.8, 0.22);

  // Keep-out zone for scattered props: the old dais clearing + path + spawn + library and its forecourt.
  const clearBase = (x: number, z: number, pad: number) => Math.hypot(x, z) < 4.5 + pad || (Math.abs(x) < 2 + pad && z > LIB.front && z < 12 + pad)
    || (Math.abs(x) < LIB.w / 2 + 2 + pad && z < LIB.front + 4 + pad && z > back - 2 - pad)
    // Phases B–E: the camp, the gallery hall, the quest's forest tracks and its two outdoor leads.
    || (x > -11 - pad && x < -3 + pad && z > -7 - pad && z < 5 + pad) || (x > 9.5 - pad && x < 20.5 + pad && z > 2 - pad && z < 10 + pad)
    || Math.hypot(x - 9.5, z + 10) < 3.5 + pad || Math.hypot(x - 16, z + 14) < 2 + pad || Math.hypot(x + 16, z + 4) < 2 + pad
    || (x > -19 - pad && x < -9 + pad && z > 9 - pad && z < 19 + pad)   // Phase F dojo
    || (x > 19 - pad && x < 29 + pad && z > -28 - pad && z < -17 + pad)   // v0.04 rock climb
    || townClear(x, z, pad)   // v0.04 town
    || riverClear(x, z, pad)   // references review: the river and the windmill
    || Math.hypot(x - PERCH.x, z - PERCH.z) < PERCH.r + pad   // the skyrunner perch
    || rangeClear(x, z, pad);   // Mike 2026-11-06: Candor's archery range
  // Mike 2026-12-16: prefab buildings from building files (content/buildings, src/world/buildings.ts) on the town's
  // outskirts, door toward the green, clear of everything above, the stations below and the roads to the exits.
  const keepOut: [number, number, number][] = [   // stations built later (main.ts) and the quest's clues and leads
    [CARAVAN.x, CARAVAN.z, 8], [WAGON_STOPS.town!.at[0], WAGON_STOPS.town!.at[1], 5], [PALENGKE.x, PALENGKE.z, 8], [TEAHOUSE.x, TEAHOUSE.z, 8],
    [GALLERY.x, GALLERY.z, 8], [DOJO.x, DOJO.z, 8], [SKILL_TABLE.x, SKILL_TABLE.z, 5],
    ...QUEST.clues.map((c) => [c.at[0], c.at[2], 3] as [number, number, number]),
    ...Object.values(QUEST.leads).map((l) => [l.at[0], l.at[2], 4] as [number, number, number]),
    ...GAME_PORTALS.filter((g) => g.region === 'town').map((g) => [g.at[0], g.at[1], g.radius + 4] as [number, number, number]),
  ];
  const prefabs = planTown(BUILDING_POOL, {
    blocked: (x, z, pad) => clearBase(x, z, pad) || keepOut.some(([kx, kz, r]) => Math.hypot(x - kx, z - kz) < r + pad),
    colliders, centre: { x: GREEN.x, z: GREEN.z, rx: GREEN.rx + 8, rz: GREEN.rz + 8 }, limit: 36, count: 3,
    paths: Object.values(TOWN_EXITS).map((e) => [GREEN.x, GREEN.z, e.inside[0], e.inside[1]]),
  });
  const clear = (x: number, z: number, pad: number) => clearBase(x, z, pad) || onPrefab(prefabs, x, z, pad + 0.5);
  for (const { pre, at } of prefabs) {
    renderPrefab(B, (m) => tex(texFor(m)), pre, at);
    colliders.push(...prefabColliders(pre, at));
  }
  // Style pass 2: the meadow gets gentle bumps, except where something stands on flat ground.
  const flatSpots: [number, number, number][] = [
    ...QUEST.clues.map((c) => [c.at[0], c.at[2], 2.5] as [number, number, number]),
    ...Object.values(QUEST.leads).map((l) => [l.at[0], l.at[2], 3] as [number, number, number]),
    [3.8, 3.2, 1.5], [-6, -5, 4.5], [5.5, -6, 4.5], [-8, 2, 4.5], [8, 1, 4.5],   // the hero standee; the ruined walls (flat landings for vaults)
  ];
  setFlatMask((x, z) => clear(x, z, 0.5) || flatSpots.some(([fx, fz, r]) => Math.hypot(x - fx, z - fz) < r));
  shapeGround(groundGeo);
  sinkGround(groundGeo);   // Mike 2026-11-06: under the library's stairwell (src/world/stairs.ts)

  // ---------- trees: crossed-quad cards (Mike 2026-11-03: "crossed on all"), one merged mesh ----------
  // Every tree in the meadow and the horizon ring is two or three upright cards from src/art/trees/tree-cards.png,
  // the same as the far forest (src/world/treeCards.ts). A trunk collider keeps them solid.
  const trees: [number, number][] = [];
  const cardGeos: THREE.BufferGeometry[] = [];
  const tree = (x: number, z: number) => {
    const h = 4.5 + R() * 3.5;
    cardGeos.push(...cardTree(Math.floor(R() * CARD_COUNT), x, heightAt(x, z) - 0.05, z, h, R() * Math.PI, R() < 0.5 ? 2 : 3));
    colliders.push({ kind: 'circle', x, z, r: 0.35 });
  };
  for (let i = 0; i < 400 && trees.length < 95; i++) {
    const x = (R() * 2 - 1) * (HALF - 2), z = (R() * 2 - 1) * (HALF - 2);
    if (clear(x, z, 3) || trees.some(([a, b]) => Math.hypot(a - x, b - z) < 3.6)) continue;
    trees.push([x, z]);
    tree(x, z);
  }
  // A ring of tall trees past the boundary so the horizon is forest, not a hard edge (fog swallows it).
  for (let a = 0; a < Math.PI * 2; a += 0.09) {
    const r = HALF + 4 + R() * 12, x = Math.cos(a) * r, z = Math.sin(a) * r, h = 8 + R() * 5;
    cardGeos.push(...cardTree(Math.floor(R() * CARD_COUNT), x, heightAt(x, z) - 0.3, z, h, R() * Math.PI, 2));
  }
  shadowCasters.push(cardMesh(scene, cardGeos, 'tree-cards'));
  // Bushes: crossed-quad cards like the trees (Mike 2026-11-04, Graphics thread), walk-through (soft foliage).
  // G4's chunky, simple look: fewer, bigger bushes, two or three cards each from a painted pixel sheet (bushCards.ts).
  const bushGeos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 75; i++) {
    const x = (R() * 2 - 1) * (HALF - 1), z = (R() * 2 - 1) * (HALF - 1);
    if (clear(x, z, 1.4)) continue;
    const s = 0.9 + R() * 0.6;
    bushGeos.push(...bushCard(Math.floor(R() * BUSH_CARDS), x, heightAt(x, z) - 0.05, z, s * 2.1, R() * Math.PI, R() < 0.5 ? 2 : 3));
  }
  shadowCasters.push(bushMesh(scene, bushGeos));

  // ---------- rocks + ruined walls ----------
  const rock = (x: number, z: number, s: number, t: TexName) => {
    B.add(tex(t), new THREE.DodecahedronGeometry(1, 0), V(x, heightAt(x, z) + s * 0.4, z), V(s * (1 + R() * 0.4), s * 0.8, s), R() * 6);
    colliders.push({ kind: 'circle', x, z, r: s * 1.05 });
  };
  for (let i = 0; i < 70; i++) {
    const x = (R() * 2 - 1) * (HALF - 1), z = (R() * 2 - 1) * (HALF - 1);
    if (clear(x, z, 1.5)) continue;
    rock(x, z, 0.35 + R() * R() * 1.6, R() < 0.55 ? 'mossStone' : 'stone');
  }
  // Style pass 2: a few rock outcrops with moss on top, out in the open meadow.
  const OR = rng(5150);
  for (let i = 0, made = 0; i < 60 && made < 7; i++) {
    const x = (OR() * 2 - 1) * (HALF - 8), z = (OR() * 2 - 1) * (HALF - 8);
    if (clear(x, z, 4) || trees.some(([a, b]) => Math.hypot(a - x, b - z) < 4)) continue;
    outcrop(B, tex, colliders, x, z, heightAt(x, z), OR);
    trees.push([x, z]);
    made++;
  }
  // Two rocks flanking the path near spawn so collision is easy to test (F1.3 Done-when).
  rock(-2.4, 6.5, 0.8, 'mossStone'); rock(2.6, 8.5, 0.95, 'stone');
  colliders.splice(-2, 2, { kind: 'circle', x: -2.4, z: 6.5, r: 0.88 }, { kind: 'circle', x: 2.6, z: 8.5, r: 1.05 });
  const walls: [number, number, number, number][] = [[-6, -5, 4, 0.5], [5.5, -6, 3, 0.5], [-8, 2, 0.5, 3.5], [8, 1, 0.5, 4]];
  walls.forEach(([x, z, w, d]) => {
    B.box(tex('bricks'), V(x, 0.45, z), w, 0.9, d);
    B.box(tex('mossStone'), V(x, 0.96, z), w + 0.15, 0.12, d + 0.15);
    colliders.push({ kind: 'box', minX: x - w / 2 - 0.05, maxX: x + w / 2 + 0.05, minZ: z - d / 2 - 0.05, maxZ: z + d / 2 + 0.05, top: 1.02 });   // v0.04: vaultable
    // Decor 6 (Mike 2026-11-05): ivy up the long faces, moss on the coping and at the foot.
    const long = w > d, L = Math.max(w, d), H = 0.9;
    for (const sd of [-1, 1]) {
      const n = long ? V(0, 0, sd) : V(sd, 0, 0), along = long ? V(1, 0, 0) : V(0, 0, 1);
      const o = long ? V(x - w / 2, 0, z + sd * d / 2) : V(x + sd * w / 2, 0, z - d / 2);
      ivyFace(o, along, n, L, H, Math.round(L * 0.8));
      mossFoot(o, along, n, L, Math.round(L * 2));
    }
    mossTop(x, 1.03, z, w + 0.1, d + 0.1, Math.round(L * 3));
  });

  // v0.04: a fall of rocks to climb (Mirror's Edge style: jump, vault and mantle up), with a lookout on top.
  const ROCKS = { x: 24, z: -22 }, RR = rng(4404);   // own random stream: the glade's layout stays as it was
  const slabs: [number, number, number, number, number][] = [   // x, z (from ROCKS), w, d, top
    [0, 3.2, 2.4, 1.8, 0.7], [0.6, 1.4, 2.2, 2.0, 1.4], [0.2, -0.6, 2.6, 2.0, 2.1], [-1.8, -1.6, 2.0, 2.2, 2.8], [-0.4, -3.3, 3.0, 2.6, 3.5],
    [2.6, -2.8, 1.6, 1.6, 1.2], [-3.4, 0.6, 1.8, 1.8, 1.0],
  ];
  for (const [dx, dz, w, d, top] of slabs) {
    const x = ROCKS.x + dx, z = ROCKS.z + dz, ry = (dx * 7 + dz * 3) % 0.5 - 0.25;
    B.box(tex(top > 2 ? 'stone' : 'mossStone'), V(x, top / 2 - 0.02, z), w, top, d, ry * 0.3);
    B.box(tex('mossStone'), V(x - 0.05, top + 0.04, z + 0.05), w * 0.86, 0.1, d * 0.86, ry * 0.3);
    colliders.push({ kind: 'box', minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, top });
    // Broken chunks leaning on it (dressing, a little lower than the top so they never change the footing).
    for (const [cx, cz, k] of [[-0.5, 0.5, 0.55], [0.5, -0.5, 0.45]] as const) {
      const h = top * k + 0.2;
      B.box(tex(RR() < 0.5 ? 'stone' : 'mossStone'), V(x + cx * w, h / 2 - 0.05, z + cz * d), w * 0.42, h, d * 0.42, 0.5 + RR());
    }
  }

  const town = buildTown(scene, B, townTex, colliders);   // v0.04
  const river = buildRiver(scene, B, tex, colliders);   // references review (Willowbrook)
  const smoke = buildSmoke(scene, town.chimneys);   // UX pass
  const statics = [...B.flush(scene, 'static'), ...town.props];
  flushIvyMoss(scene).forEach((m) => shadowCasters.push(m));   // decor 6: one ivy mesh, one moss mesh   // + the merged barrels and crates
  statics.forEach((m) => { solids.push(m); shadowCasters.push(m); });
  outlineStatic(statics, scene);   // G2: ink outlines on buildings and props

  // ---------- undergrowth (instanced, wind-swayed) ----------
  const scatter = (n: number, minR: number, maxR: number, pad: number, near = 0.6): Tuft[] => {
    const out: Tuft[] = [];
    for (let i = 0; i < n * 3 && out.length < n; i++) {
      // Biased toward the player's area: dense near the glade, sparser far out (fog hides the rest).
      const a = R() * Math.PI * 2, r = minR + Math.pow(R(), near) * (maxR - minR);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (Math.abs(x) > HALF + 8 || Math.abs(z) > HALF + 8) continue;
      if (clear(x, z, pad) && !(Math.hypot(x, z) > 2.5 && Math.hypot(x, z) < 4.2 && R() < 0.5)) continue;
      out.push({ x, z, s: 0.7 + R() * 0.6, ry: R() * Math.PI, y: heightAt(x, z) });
    }
    return out;
  };
  // Quad detail 1 (Mike 2026-11-04): painted tuft cards on their own random stream (the rest of the layout stays put).
  // Grass of three kinds everywhere, clover low between, and wildflowers in patches of one kind. Shuffled at the
  // end so drawing the first N (lower quality presets) still spreads them evenly.
  const meadowTufts = () => {
    const TR = rng(31337), out: (Tuft & { card: TuftCard })[] = [];
    const ok = (x: number, z: number, pad: number) => Math.abs(x) <= HALF + 8 && Math.abs(z) <= HALF + 8 && !clear(x, z, pad);
    const at = (x: number, z: number, card: TuftCard, s: number) => out.push({ x, z, card, s, ry: TR() * Math.PI, y: heightAt(x, z) });
    for (let i = 0; i < 9000 && out.length < 2600; i++) {
      const a = TR() * Math.PI * 2, r = 2 + Math.pow(TR(), 0.75) * 34, x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (!ok(x, z, -0.4)) continue;
      const k = TR();
      at(x, z, k < 0.45 ? 'short' : k < 0.72 ? 'tall' : k < 0.86 ? 'seed' : 'clover', 0.75 + TR() * 0.55);
    }
    const FLOWERS: TuftCard[] = ['daisy', 'buttercup', 'bluebell', 'poppy'];
    for (let p = 0, tries = 0; p < 70 && tries < 600; tries++) {
      const a = TR() * Math.PI * 2, r = 4 + Math.pow(TR(), 0.8) * 32, cx = Math.cos(a) * r, cz = Math.sin(a) * r;
      if (!ok(cx, cz, 0.4)) continue;
      p++;
      const card = FLOWERS[Math.floor(TR() * FLOWERS.length)], n = 5 + Math.floor(TR() * 9), spread = 0.8 + TR() * 1.4;
      for (let j = 0; j < n; j++) {
        const x = cx + (TR() - 0.5) * 2 * spread, z = cz + (TR() - 0.5) * 2 * spread;
        if (ok(x, z, 0.2)) at(x, z, card, 0.8 + TR() * 0.4);
      }
    }
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(TR() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
  };
  // Tufts are scattered in random order, so drawing the first N keeps an even spread at any density.
  // Quad detail 2 (Mike 2026-11-04): painted fence panels along the paths, kept off anything already standing.
  const inCollider = (x: number, z: number, pad: number) => colliders.some((c) => c.kind === 'circle' ? Math.hypot(x - c.x, z - c.z) < c.r + pad
    : x > c.minX - pad && x < c.maxX + pad && z > c.minZ - pad && z < c.maxZ + pad);
  buildFences(scene, heightAt, colliders, (x, z) => Math.hypot(x, z) < 5 || Math.hypot(x - CARAVAN.x, z - CARAVAN.z) < 7.5 || Math.hypot(x - GATE.x, z - GATE.z) < 4 || inCollider(x, z, 0.5));
  const undergrowth = [
    tufts(scene, 'grassBlades', scatter(2000, 1.5, 30, -0.6, 0.8), [0.6, 0.5]),
    tufts(scene, 'flowers', scatter(200, 3, 30, 0.2), [0.75, 0.62]),   // G4: fewer, bigger flower clumps
    tufts(scene, 'fern', scatter(240, 4, 40, 0.6), [1.35, 1.0], 0.05),
    tuftCards(scene, meadowTufts(), 0.62),   // quad detail 1: denser, more varied grass and flower patches
  ];
  const fullCounts = undergrowth.map((m) => m.count);

  // ---------- characters: Mega Man Legends-style placeholders (model slots) ----------
  const standees: Record<string, THREE.Object3D> = {};
  const place = (id: string, obj: THREE.Object3D, x: number, z: number, ry: number, r: number) => {
    obj.position.set(x, 0, z); obj.rotation.y = ry; obj.name = 'standee:' + id;
    scene.add(obj);
    colliders.push({ kind: 'circle', x, z, r });
    standees[id] = obj;
  };
  place('stagecoach', buildCoach(3.4), -5.0, -2.6, 0.5, 1.5);
  place('hero', buildFigure({ art: 'hero', skin: '#F0C8A0', hair: '#6B3E22', primary: '#3E6FA8', secondary: '#7FA8D0', boots: '#2E4A6E', accent: '#F2C94C', hairStyle: 'spiky' }, 1.8), 3.8, 3.2, -0.6, 0.35);
  // Kavik (Mike's character, 2026-10-29): watches the dojo's pupils spar, beside its door (off the doorway, so
  // his "Spar with Kavik" hitbox never covers the door's "Enter the Dojo").
  { const d = TOWN_LOTS.find((l) => l.id === 'dojo')!, c = Math.cos(d.ry), s = Math.sin(d.ry), lx = 2.2, lz = d.d / 2 + 1.1;
    place('kavik', buildKavik(1.85), d.x + lx * c + lz * s, d.z - lx * s + lz * c, d.ry - 0.5, 0.35); }
  // v0.05 D13: Natalie Bourbon, the warner, left of the library door (§3 step 4).
  const NAT = { x: -2.8, z: LIB.front + 1.8 };
  place('natalie', buildFigure({ art: 'natalie', skin: '#EBC2A0', hair: '#3A2418', primary: '#7A3A5A', secondary: '#C9A36B', boots: '#4A2E22', accent: '#2B2A24', eyes: '#5A3A7A', hairStyle: 'long', skirt: true }, 1.75), NAT.x, NAT.z, 0.35, 0.35);
  // Phase D (B12): Magister Greer, Aralon's wizard-trader (half the time a rooster), by the coach road (Mike's pick for the Curio Pedlar).
  place('pedlar', buildFigure({ art: 'pedlar', skin: '#F2EEE6', hair: '#F2EEE6', primary: '#4A3A7A', secondary: '#5A4A8A', boots: '#3A2E22', accent: '#C8423A', hairStyle: 'hood', skirt: true, species: 'owlkin', eyeStyle: 'round', feature: '#E0A020', marks: '#C8423A', build: 1.1 }, 1.6), -7.8, -5.4, 0.9, 0.4);
  // Skyrunner (Mike 2026-11-05): Lenju the pilot stands at the foot of the launch perch, and his close friend Taitai,
  // the carpenter who built it (and the beacons) with him, works at a sawhorse beside it.
  place('lenju', buildFigure({ skin: '#D9A77A', hair: '#2A1E16', primary: '#7A4A2A', secondary: '#4FA6D8', boots: '#3A2A1E', accent: '#C9A23A', eyes: '#3A2A1E', hairStyle: 'cap', build: 0.95 }, 1.78), PERCH.x - 2.6, PERCH.z + 3.4, 0.5, 0.35);
  place('taitai', buildFigure({ skin: '#C98E62', hair: '#1E1A16', primary: '#5E6E3A', secondary: '#B08A5A', boots: '#4A3420', accent: '#8A5A32', eyes: '#2A2018', hairStyle: 'short', build: 1.2 }, 1.74), PERCH.x + 3.2, PERCH.z + 3.0, -0.6, 0.4);
  { // Taitai's sawhorse with a plank on it, and a few offcuts.
    const wood = new THREE.MeshLambertMaterial({ color: '#9A6A3E' }), x = PERCH.x + 4.4, z = PERCH.z + 2.0;
    const g = new THREE.Group(); g.name = 'taitai-sawhorse';
    for (const sx of [-0.45, 0.45]) for (const sz of [-0.18, 0.18]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.7, 0.06), wood); leg.position.set(sx, 0.33, sz * 1.4); leg.rotation.x = sz > 0 ? -0.25 : 0.25; g.add(leg); }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.08, 0.1), wood); beam.position.y = 0.68; g.add(beam);
    const plank = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.04, 0.24), new THREE.MeshLambertMaterial({ color: '#C8955A' })); plank.position.set(0.15, 0.74, 0); plank.rotation.y = 0.12; g.add(plank);
    for (let i = 0; i < 3; i++) { const cut = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.04, 0.12), wood); cut.position.set(-0.3 + i * 0.35, 0.02, 0.6 + (i % 2) * 0.15); cut.rotation.y = i; g.add(cut); }
    g.position.set(x, 0, z); g.rotation.y = -0.4; mergeMeshes(g); scene.add(g);
    colliders.push({ kind: 'circle', x, z, r: 0.7 });
  }
  // Mike 2026-11-06: Candor the archer (Mike's Painted Archer model) teaches archery at his range in the east meadow.
  place('candor', buildFigure({ skin: '#E2B48C', hair: '#E8E0D0', primary: '#1F5A5A', secondary: '#C9B48A', boots: '#3A2A1E', accent: '#B08A3E', eyes: '#2A3A3A', hairStyle: 'long', build: 0.95 }, 1.8), RANGE.x, RANGE.z, RANGE.ry, 0.35);
  const archery = buildRange(scene, solids, colliders, heightAt);
  // References review models (CC0, Quaternius): public/models/witch.glb and sword.glb replace these placeholders.
  // The Witch (a placeholder NPC, role name only) keeps the windmill on the far bank.
  place('witch', buildFigure({ skin: '#E8C8A8', hair: '#1E1A22', primary: '#5A3A7A', secondary: '#C9A23A', boots: '#3A2A1E', accent: '#C9A23A', hairStyle: 'long', dress: true }, 1.7), WINDMILL.x + 3.4, WINDMILL.z - 1.4, Math.PI / 2 + 0.3, 0.35);
  // A display sword stood on a stone block in front of the smithy.
  { const L = TOWN_LOTS.find((l) => l.id === 'smithy')!, c = Math.cos(L.ry), sn = Math.sin(L.ry), lx = -L.w / 2 + 0.6, lz = L.d / 2 + 0.8;
    const x = L.x + lx * c + lz * sn, z = L.z - lx * sn + lz * c;
    const block = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.5), tex('stone')); block.position.set(x, 0.15, z); block.rotation.y = L.ry; scene.add(block);
    const sw = new THREE.Group(), steel = new THREE.MeshLambertMaterial({ color: '#B8BCC2' }), grip = new THREE.MeshLambertMaterial({ color: '#4A3222' });
    for (const [w, h, d, y, m] of [[0.07, 0.72, 0.02, 0.36, steel], [0.26, 0.04, 0.05, 0.74, steel], [0.04, 0.2, 0.04, 0.86, grip], [0.07, 0.06, 0.06, 0.99, steel]] as const) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.y = y; sw.add(b);
    }
    sw.userData.height = 1.02;
    place('sword', sw, x, z, L.ry, 0.3);
    sw.position.y = 0.3; }
  const natalieTarget = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.8, 0.9), new THREE.MeshBasicMaterial({ visible: false }));
  natalieTarget.name = 'natalie';
  natalieTarget.position.set(NAT.x, 0.9, NAT.z);
  scene.add(natalieTarget);

  // ---------- Phase B: the travellers' camp by the coach: a standing mirror (B4) and an anvil (B5) ----------
  // Batched like the rest of the world: 3 materials + the glass = 4 draw calls for the whole camp.
  const campB = new Batch();
  const iron = new THREE.MeshLambertMaterial({ color: '#4A4C50' });
  // Anvil on a tree stump.
  const AX = -7.6, AZ = 1.2;
  campB.add(tex('bark'), new THREE.CylinderGeometry(0.42, 0.48, 0.55, 8), V(AX, 0.27, AZ));
  campB.box(iron, V(AX, 0.63, AZ), 0.34, 0.16, 0.24);
  campB.box(iron, V(AX, 0.78, AZ), 0.62, 0.14, 0.3, 0.2);
  campB.box(iron, V(AX + 0.36 * Math.cos(0.2), 0.8, AZ - 0.36 * Math.sin(0.2)), 0.22, 0.1, 0.16, 0.2);   // horn
  campB.box(tex('wood'), V(AX - 0.1, 0.88, AZ + 0.08), 0.05, 0.05, 0.3, 1.1);                          // hammer handle
  campB.box(iron, V(AX - 0.02, 0.89, AZ - 0.05), 0.1, 0.08, 0.08, 1.1);
  colliders.push({ kind: 'circle', x: AX, z: AZ, r: 0.5 });
  // Standing mirror: wooden frame, a pale glass that catches the sky.
  const MX = -8.4, MZ = -0.6, MR = 1.1;
  campB.box(tex('wood'), V(MX, 1.0, MZ), 0.9, 1.8, 0.08, MR);
  for (const s of [-1, 1]) campB.box(tex('wood'), V(MX + Math.cos(MR) * s * 0.36, 0.05, MZ - Math.sin(MR) * s * 0.36), 0.08, 0.1, 0.5, MR);
  // v0.06 S5: the sketchbook station is a writing desk (it was a banner pole): a slanted top with the page you
  // sketched on (B10: still called `bannerCloth`, its map is the stamped sketch), a quill in an inkpot.
  const BX = -9.2, BZ = 1.0, BR = Math.atan2(-BX, -BZ);   // the desk faces the camp; you stand on that side
  const at = (lx: number, y: number, lz: number) => V(BX + lx * Math.cos(BR) + lz * Math.sin(BR), y, BZ - lx * Math.sin(BR) + lz * Math.cos(BR));
  for (const lx of [-0.36, 0.36]) for (const lz of [-0.2, 0.18]) campB.add(tex('wood'), new THREE.BoxGeometry(0.07, lz < 0 ? 0.98 : 0.8, 0.07), at(lx, lz < 0 ? 0.49 : 0.4, lz), undefined, BR);
  campB.add(tex('planks'), new THREE.BoxGeometry(0.9, 0.05, 0.6), at(0, 0.9, 0), undefined, BR, 0.3);
  campB.add(tex('wood'), new THREE.BoxGeometry(0.8, 0.05, 0.04), at(0, 0.21, 0), undefined, BR);                  // foot rail
  campB.add(tex('wood'), new THREE.BoxGeometry(0.9, 0.04, 0.05), at(0, 0.8, 0.29), undefined, BR, 0.3);          // ledge under the page
  const ink = new THREE.MeshLambertMaterial({ color: '#1E1A22' }), feather = new THREE.MeshLambertMaterial({ color: '#EFE6D2' });
  campB.add(ink, new THREE.CylinderGeometry(0.04, 0.05, 0.08, 8), at(0.36, 1.0, -0.2));
  campB.add(feather, new THREE.BoxGeometry(0.03, 0.34, 0.012), at(0.38, 1.17, -0.21), undefined, BR, 0.15, -0.3);
  colliders.push({ kind: 'circle', x: BX, z: BZ, r: 0.5 });
  const bannerCloth = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.48), new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }));
  bannerCloth.name = 'bannerCloth';
  bannerCloth.position.copy(at(-0.08, 0.93, 0.02));
  bannerCloth.rotation.set(-Math.PI / 2 + 0.3, BR, 0, 'YXZ');
  bannerCloth.castShadow = true;
  scene.add(bannerCloth);
  // B8 campfire: a ring of stones, crossed logs, and log seats; the flame is its own flickering mesh.
  const FX = -5.4, FZ = 3.2;
  for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2; campB.add(tex('stone'), new THREE.DodecahedronGeometry(0.13, 0), V(FX + Math.cos(a) * 0.55, 0.08, FZ + Math.sin(a) * 0.55), new THREE.Vector3(1, 0.7, 1), a); }
  for (const a of [0.3, 1.35, 2.4]) campB.add(tex('bark'), new THREE.CylinderGeometry(0.06, 0.07, 0.75, 6), V(FX, 0.12, FZ), undefined, a, Math.PI / 2 - 0.25);
  for (const [dx, dz, ry] of [[1.5, 0.3, 1.4], [-0.6, 1.5, 0.2], [-1.3, -0.9, 2.3]] as const) campB.add(tex('bark'), new THREE.CylinderGeometry(0.2, 0.2, 1.2, 7), V(FX + dx, 0.2, FZ + dz), undefined, ry, Math.PI / 2);
  colliders.push({ kind: 'circle', x: FX, z: FZ, r: 0.65 });
  // v0.04: a bedroll by the fire. Sleeping on it moves the time of day on.
  const BRX = FX + 1.1, BRZ = FZ - 1.7;
  campB.box(tex('cover'), V(BRX, 0.05, BRZ), 0.8, 0.08, 1.8, 0.35);
  campB.box(tex('wood'), V(BRX + 0.05, 0.06, BRZ - 0.1), 0.86, 0.04, 1.7, 0.35);
  campB.add(tex('cover'), new THREE.CylinderGeometry(0.16, 0.16, 0.8, 8), V(BRX + Math.sin(0.35) * 0.82, 0.16, BRZ + Math.cos(0.35) * 0.82), undefined, 0.35, Math.PI / 2, 0);
  const flame = new THREE.Mesh(mergeGeometries([
    new THREE.ConeGeometry(0.22, 0.6, 5).translate(0, 0.3, 0), new THREE.ConeGeometry(0.14, 0.42, 5).translate(0.09, 0.21, 0.05), new THREE.ConeGeometry(0.12, 0.36, 5).translate(-0.08, 0.18, -0.06),
  ].map((g, i) => { const n = g.toNonIndexed(); const c = new THREE.Color(['#F2783A', '#FFD25A', '#FFB347'][i]); n.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n.attributes.position.count }, () => [c.r, c.g, c.b]).flat(), 3)); n.deleteAttribute('uv'); return n; })), new THREE.MeshBasicMaterial({ vertexColors: true }));
  flame.position.set(FX, 0.12, FZ); flame.name = 'campfire-flame'; flame.raycast = () => {};
  scene.add(flame);
  const campMeshes = campB.flush(scene, 'camp');
  campMeshes.forEach((m) => { m.castShadow = true; shadowCasters.push(m); });
  outlineStatic(campMeshes, scene, 'outline-camp');
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 1.6), new THREE.MeshBasicMaterial({ color: '#BFD8E0' }));
  glass.name = 'camp';
  glass.position.set(MX + Math.sin(MR) * 0.045, 1.0, MZ + Math.cos(MR) * 0.045); glass.rotation.y = MR; scene.add(glass);
  colliders.push({ kind: 'circle', x: MX, z: MZ, r: 0.45 });
  const hitbox = (name: string, x: number, y: number, z: number, w: number, h: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), new THREE.MeshBasicMaterial({ visible: false }));
    m.name = name; m.position.set(x, y, z); scene.add(m); return m;
  };
  const stations = { mirror: hitbox('mirror', MX, 1.0, MZ, 1.0, 2.0), anvil: hitbox('anvil', AX, 0.6, AZ, 1.0, 1.2), banner: hitbox('banner', BX, 0.7, BZ, 1.0, 1.4), campfire: hitbox('campfire', FX, 0.4, FZ, 1.4, 0.8), bedroll: hitbox('bedroll', BRX, 0.3, BRZ, 1.2, 0.6) };

  stations.mirror.rotation.y = MR;   // v0.06: the way the glass faces (the character forge stands you in front of it)
  let doorOpen = false, doorAngle = 0, fogFar = 85;
  // Style pass 1: the haze starts later, so the painted colour reads. v0.06 W3: night fog closes in.
  const applyFog = () => {
    const far = fogFar * (sky.time === 'night' ? 0.72 : 1);
    if (scene.fog instanceof THREE.Fog) { scene.fog.near = far * (sky.time === 'night' ? 0.3 : 0.45); scene.fog.far = far; }
  };
  return {
    stations,
    town,
    river,
    smoke,
    trees,
    lanterns: [...town.lanterns, ...libLanterns],
    heightAt,
    bannerCloth,
    campfireFlame: flame,
    scene,
    colliders,
    spawn: { pos: new THREE.Vector3(0, 0, 8.5), yaw: 0 },  // yaw 0 looks toward -Z: up the path to the library
    bounds: HALF,
    get sunElevationDeg() { return sky.elevationDeg; },
    get time() { return sky.time; },
    setTime(t: TimeOfDay) { sky.setTime(t); applyFog(); },
    sky,
    libraryDoor,
    natalieTarget,
    standees,
    archery,
    solids,
    get doorOpen() { return doorOpen; },
    openDoor(instant = false) {
      if (doorOpen) return;
      doorOpen = true;
      colliders.splice(colliders.indexOf(doorCollider), 1);
      if (instant) { doorAngle = THREE.MathUtils.degToRad(100); hinge.rotation.y = doorAngle; }
    },
    update(t: number, camera: THREE.Camera) {
      const targetAngle = doorOpen ? THREE.MathUtils.degToRad(100) : 0;
      if (doorAngle !== targetAngle) { doorAngle = Math.min(targetAngle, doorAngle + 0.03); hinge.rotation.y = doorAngle; }
      wind.value = t;
      river.update(t);
      smoke.update(t);
      skyCards.update(t);
      sky.update(t, camera);
    },
    setShadows(on: boolean) {
      sky.sun.castShadow = on;
      ground.receiveShadow = on;
      shadowCasters.forEach((o) => { o.castShadow = on; o.receiveShadow = on; });
    },
    setFoliage(density: number) {
      undergrowth.forEach((m, i) => { m.count = Math.round(fullCounts[i] * THREE.MathUtils.clamp(density, 0, 1)); });
    },
    setFogDistance(far: number) { fogFar = far; applyFog(); },
  };
}
