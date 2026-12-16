// The recorded replays. Each is a seed plus a scripted player; the harness re-simulates it headlessly on a fixed
// step and the test compares the outcome with test/replay/snapshots/<name>.json.
// Add one: append a script here, run `npm run replay:update`, review the new snapshot and commit it.
export interface LayoutScript { kind: 'layout'; name: string; seeds: number[] }
export interface DelveScript {
  kind: 'delve'; name: string;
  /** Dungeon layout seed and the goblins' run seed (which goblins are rolled, and every dice roll they make). */
  seed: number; run: number;
  /** Descent floor (0: the quick dungeon, no descent tricks). */
  floor: number;
  /** How the scripted player fights: walks in with the sword, or sneaks and shoots from range then finishes with the sword. */
  style: 'brawler' | 'shooter';
  sneak?: boolean;
  /** Seconds before the replay calls time. */
  duration: number;
}
export interface FightScript { kind: 'fight'; name: string; seed: number; level: 'easy' | 'fair'; /** Kavik's best of 3, or a Monk's duel with a goblin (one round). */ needed: 1 | 2; style: 'masher' | 'turtle' }
export type Script = LayoutScript | DelveScript | FightScript;

export const SCRIPTS: Script[] = [
  { kind: 'layout', name: 'layouts-daily-week', seeds: [20261214, 20261215, 20261216, 20261217, 20261218, 20261219, 20261220] },
  { kind: 'delve', name: 'quick-brawler', seed: 7, run: 101, floor: 0, style: 'brawler', duration: 120 },
  { kind: 'delve', name: 'quick-shooter', seed: 7, run: 101, floor: 0, style: 'shooter', duration: 120 },
  { kind: 'delve', name: 'floor5-packs', seed: 4242, run: 5, floor: 5, style: 'brawler', duration: 150 },
  { kind: 'delve', name: 'floor11-slingers', seed: 911, run: 11, floor: 11, style: 'shooter', duration: 150 },
  { kind: 'delve', name: 'floor21-shamans', seed: 2121, run: 21, floor: 21, style: 'brawler', duration: 150 },
  { kind: 'delve', name: 'floor26-sneak', seed: 2626, run: 26, floor: 26, style: 'shooter', sneak: true, duration: 150 },
  { kind: 'fight', name: 'kavik-fair-masher', seed: 3, level: 'fair', needed: 2, style: 'masher' },
  { kind: 'fight', name: 'kavik-easy-turtle', seed: 9, level: 'easy', needed: 2, style: 'turtle' },
];
