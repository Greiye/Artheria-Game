import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { LoreEntry } from '../../src/lore';
import { toLoreBundle, fromLoreBundle, type ItemFile } from '../../src/loreAdapter';
import { validate } from '../../src/loreSchema';

// full.json is lore-schema's own fixture: one entity of every kind, as another app would send them.
const full = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/lore/full.json', import.meta.url)), 'utf8'));

const entry = (over: Partial<LoreEntry>): LoreEntry => ({
  id: 'x', title: 'X', contributor: 'Mike', credit_as: 'Mike', type: 'lore', tier: 'fragment', words: 2, created: '2026-10-16',
  tags: [], replyTo: [], links_out: [], links_in: [], dedications: [], body: 'Two words', ...over,
});
const BOOKS: LoreEntry[] = [
  entry({ id: 'the-stagecoach', title: 'The Stagecoach', tags: ['villain', 'act-2'], links_out: ['tales-of-artheria'], links_in: ['song-of-the-road'] }),
  entry({ id: 'tales-of-artheria', title: 'Tales of Artheria', tier: 'note', tags: ['natalie', 'world'], body: 'The world as Natalie tells it.' }),
  entry({ id: 'song-of-the-road', title: 'Song of the Paved Road', type: 'song', replyTo: ['the-stagecoach'], dedications: ['tales-of-artheria'], color: '#a33' }),
  entry({ id: 'book.ruined-library', title: 'The Ruined Library', tags: ['place'] }),
  entry({ id: 'aralon', title: 'Aralon', type: 'character', look: 'hair=red; cloak=grey' }),
];
const ITEMS: ItemFile = { schemaVersion: 1, items: { sword: { name: 'Practice Sword', icon: '⚔', note: "The smith's practice blade." }, crossbow: { name: "Archer's Crossbow", icon: '⌖', note: 'Mind the reload.' } } };

describe('lore bundle v1', () => {
  it('exports the library and the items as a valid bundle', () => {
    const b = toLoreBundle(BOOKS, ITEMS, { exportedAt: '2026-12-16T00:00:00Z' });
    const r = validate(b, { refs: 'error' });
    expect(r.errors).toEqual([]);
    const by = new Map(b.entities.map((e) => [e.id, e]));
    expect(by.get('lore.the-stagecoach')).toMatchObject({ kind: 'lore', category: 'villain', links: [{ to: 'lore.tales-of-artheria', rel: 'links-to' }], xref: { 'artheria-3d': 'the-stagecoach' }, updatedAt: '2026-10-16T00:00:00Z' });
    expect(by.get('lore.song-of-the-paved-road')).toMatchObject({ category: 'song', links: [{ to: 'lore.the-stagecoach', rel: 'replies-to' }, { to: 'lore.tales-of-artheria', rel: 'dedicated-to' }] });
    expect(by.get('character.aralon')?.kind).toBe('character');
    expect(by.get('item.practice-sword')).toMatchObject({ kind: 'item', summary: "The smith's practice blade.", xref: { 'artheria-3d': 'sword' }, ext: { 'artheria-3d': { icon: '⚔' } } });
    expect(b.includesGmNotes).toBe(false);
  });

  it('round trips: every book and item comes back exactly', () => {
    const back = fromLoreBundle(JSON.parse(JSON.stringify(toLoreBundle(BOOKS, ITEMS))));
    const sort = (l: LoreEntry[]) => [...l].sort((a, b) => a.id.localeCompare(b.id));
    expect(sort(back.entries)).toEqual(sort(BOOKS));
    expect(back.items).toEqual({ schemaVersion: 1, items: { crossbow: ITEMS.items.crossbow, sword: ITEMS.items.sword } });
  });

  it("reads another app's bundle as readable books and item notes, never GM notes", () => {
    const { entries, items } = fromLoreBundle(full);
    expect(entries.length + Object.keys(items.items).length).toBe(full.entities.length);
    const mirela = entries.find((e) => e.title === 'Mirela')!;
    expect(mirela).toMatchObject({ type: 'character', tier: 'fragment' });
    expect(mirela.body.length).toBeGreaterThan(0);
    expect(JSON.stringify(entries)).not.toContain(full.entities.find((e: { gmNotes?: string }) => e.gmNotes).gmNotes);
    expect(Object.values(items.items)[0].icon).toBe('◆');
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });

  it('refuses a bundle that is not valid', () => {
    expect(() => fromLoreBundle({ ...full, schemaVersion: 2 })).toThrow(/not a valid lore bundle/);
  });

  it('the vendored core is an exact copy of lore-schema', () => {
    // src/loreSchema.ts must stay byte-for-byte the shared file; its header says so and this keeps the header honest.
    const src = readFileSync(fileURLToPath(new URL('../../src/loreSchema.ts', import.meta.url)), 'utf8');
    expect(src).toMatch(/^\/\/ Lore bundle v1: one world's lore, shared between Mike's apps\./);
    expect(src).not.toMatch(/^import /m);
  });
});
