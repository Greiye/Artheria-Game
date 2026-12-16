// Mike 2026-12-16: "the 3D world will be my game universe hub". Game portals: walk into a marked spot on the map and
// the game asks whether to leave for another of Mike's games, then opens it. This file is the hub's registry, plain
// data plus a few pure helpers (unit-tested in test/unit/gamePortals.test.ts); src/app/gamePortals.ts builds the
// markers, the trigger and the prompt from it.
//
// To add a game: add one entry to GAME_PORTALS below. Pick a spot that is clear ground (see the keep-out zones in
// src/world/index.ts, the `clear` function), give it a unique id and the game's live https address. Nothing else
// needs changing: the marker, the signpost, the walk-in trigger and the prompt all come from the entry.
import type { RegionId } from './regions';

export interface GamePortal {
  /** Unique, URL-safe: it comes back as ?arrive=<id> when the other game links home. */
  id: string;
  /** The game's name, on the signpost and the prompt. */
  name: string;
  /** One line on the prompt under the name. */
  blurb: string;
  /** The game's live address (https). The hub adds ?from=artheria&return=<this page>. */
  url: string;
  /** Which map it stands on ('town' is Aralon and the glade). */
  region: RegionId;
  /** Ground position [x, z] in metres (world space for 'town', the region's local space otherwise). */
  at: [number, number];
  /** Walk within this many metres of `at` to be asked. */
  radius: number;
  /** Yaw of the marker (radians); the signpost faces the same way. */
  yaw: number;
  /** The swirl's colour. */
  color: string;
}

export const GAME_PORTALS: GamePortal[] = [
  {
    id: 'iron-sparrow',
    name: 'Iron Sparrow',
    blurb: 'Drone falconry in the Unending Burgh. Fly a Sparrow against the Iron Host.',
    url: 'https://greiye.github.io/IronSparrow-DroneGame/',
    region: 'town',
    at: [25, 4],          // open meadow east of the spawn, between the gallery hall and the skyrunner perch
    radius: 1.4,
    yaw: -Math.PI / 2,    // faces west, back toward the spawn
    color: '#5FB4E8',
  },
];

/** Query keys shared with the other games. */
export const HUB_FROM = 'artheria';
export const ARRIVE_KEY = 'arrive';

/** The portal (in `region`) whose circle holds (x, z), or null. */
export function portalAt(list: readonly GamePortal[], region: RegionId, x: number, z: number): GamePortal | null {
  for (const p of list) if (p.region === region && Math.hypot(x - p.at[0], z - p.at[1]) <= p.radius) return p;
  return null;
}

/** Where to send the player: the game's address with ?from=artheria&return=<hub address that says ?arrive=<id>>. */
export function portalUrl(p: GamePortal, hubHref: string): string {
  const back = new URL(hubHref);
  back.hash = '';
  back.searchParams.delete(ARRIVE_KEY);
  back.searchParams.set(ARRIVE_KEY, p.id);
  const out = new URL(p.url);
  out.searchParams.set('from', HUB_FROM);
  out.searchParams.set('return', back.toString());
  return out.toString();
}

/** The portal a player came home through (?arrive=<id>), or null. */
export function arrivedFrom(list: readonly GamePortal[], search: string): GamePortal | null {
  const id = new URLSearchParams(search).get(ARRIVE_KEY);
  return (id && list.find((p) => p.id === id)) || null;
}

/** Checks the registry: unique ids, https addresses, sensible radii. Returns a list of problems (empty when fine). */
export function registryProblems(list: readonly GamePortal[]): string[] {
  const out: string[] = [], seen = new Set<string>();
  for (const p of list) {
    if (!/^[a-z0-9-]+$/.test(p.id)) out.push(`${p.id}: id must be lowercase letters, digits and dashes`);
    if (seen.has(p.id)) out.push(`${p.id}: duplicate id`);
    seen.add(p.id);
    let u: URL | null = null;
    try { u = new URL(p.url); } catch { out.push(`${p.id}: url is not a valid address`); }
    if (u && u.protocol !== 'https:') out.push(`${p.id}: url must be https`);
    if (!(p.radius >= 0.8 && p.radius <= 4)) out.push(`${p.id}: radius should be 0.8 to 4 m`);
    if (!p.name.trim()) out.push(`${p.id}: needs a name`);
  }
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.region === b.region && Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]) < a.radius + b.radius + 2) out.push(`${a.id} and ${b.id} overlap`);
  }
  return out;
}
