// Seeded deterministic replays (test/replay/harness.ts): a week of dungeon layouts, goblin fights on the quick
// dungeon and on descent floors 5 to 26, and two bouts with Kavik, each compared with its stored summary in
// test/replay/snapshots/. A failure means gameplay numbers moved. If that was the point (a balance or AI change),
// run `npm run replay:update`, read the snapshot diff, and commit it with the change.
import { describe, expect, it } from 'vitest';
import { runReplay } from './harness';
import { SCRIPTS, type DelveScript } from './scripts';

describe('seeded replays', () => {
  for (const s of SCRIPTS) {
    it(`${s.name} matches its snapshot`, async () => {
      await expect(JSON.stringify(runReplay(s), null, 2) + '\n').toMatchFileSnapshot(`./snapshots/${s.name}.json`);
    });
  }

  it('a replay is deterministic (twice in a row gives the same result)', () => {
    for (const s of SCRIPTS) expect(runReplay(s)).toEqual(runReplay(s));
  });

  it('the seed is really used (another run seed rolls another fight)', () => {
    const s = SCRIPTS.find((x): x is DelveScript => x.kind === 'delve')!;
    expect(runReplay({ ...s, run: s.run + 1 })).not.toEqual(runReplay(s));
  });

  it('a replay that reads the clock fails instead of drifting', () => {
    const real = Math.random;
    expect(() => runReplay({ kind: 'delve', name: 'probe', seed: 1, run: 1, floor: 0, style: 'brawler', duration: 0.1, get sneak() { Date.now(); return false; } })).toThrow(/not deterministic/);
    expect(Math.random).toBe(real);
  });
});
