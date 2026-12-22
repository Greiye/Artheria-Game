import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { booksFrom, collectShared, pagesFrom, shelveShared, importBundle, loadStored, removeBundle, exportLibrary, EXPORT_NAME, PER_SHELF, MAX_SHELVES, STORE_KEY, type ShelfLike } from '../../src/sharedLore';
import { fromLoreBundle } from '../../src/loreAdapter';
import { validate } from '../../src/loreSchema';
import type { LoreEntry } from '../../src/lore';

// full.json is lore-schema's own fixture: one entity of every kind, from the TTRPG tool (tavern-screen).
const goblin = readFileSync(fileURLToPath(new URL('../../content/creatures/goblin.md', import.meta.url)), 'utf8');
const full = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/lore/full.json', import.meta.url)), 'utf8'));
const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
const shelves = (n: number): ShelfLike[] => Array.from({ length: n }, (_, i) => ({ id: `shelf-${i + 1}`, label: `S${i + 1}`, red: [`own-${i}`], grey: 12 }));

describe('shared lore', () => {
  it('turns every entity but items into a readable red book credited to its app', () => {
    const books = booksFrom(full);
    expect(books.length).toBe(full.entities.filter((e: { kind: string }) => e.kind !== 'item').length);
    expect(books.every((b) => b.type === 'lore' && b.id.startsWith('shared-tavern-screen-artheria-'))).toBe(true);
    const mirela = books.find((b) => b.title === 'Mirela')!;
    expect(mirela.credit_as).toBe('Tavern Screen');
    expect(mirela.tags).toEqual(expect.arrayContaining(['npc', 'character', 'Artheria']));
    expect(mirela.body).toContain('Keeps a ledger of every debt in town.');
    expect(mirela.body).toContain('**Role:** Innkeeper');
    expect(mirela.body).toContain('**Status:** alive');
  });

  it('never reads GM notes', () => {
    const gm = full.entities.map((e: { gmNotes?: string }) => e.gmNotes).filter(Boolean) as string[];
    expect(gm.length).toBeGreaterThan(0);
    const text = JSON.stringify(booksFrom(full));
    for (const g of gm) expect(text).not.toContain(g);
  });

  it('keeps links inside the bundle and fills links_in', () => {
    const { entries } = collectShared([{ name: 'a.json', origin: 'built-in', bundle: full }]);
    const ids = new Set(entries.map((e) => e.id));
    for (const e of entries) for (const l of [...e.links_out, ...e.links_in]) expect(ids.has(l)).toBe(true);
    const mirela = entries.find((e) => e.title === 'Mirela')!;
    expect(mirela.links_out.length).toBeGreaterThan(0);
    expect(entries.find((e) => e.id === mirela.links_out[0])!.links_in).toContain(mirela.id);
  });

  it('reports a bad bundle and skips duplicates', () => {
    const r = collectShared([
      { name: 'a.json', origin: 'built-in', bundle: full },
      { name: 'bad.json', origin: 'imported', bundle: { format: 'nope' } as never },
      { name: 'again.json', origin: 'imported', bundle: full },
    ]);
    expect(r.perBundle[1].error).toMatch(/not a valid lore bundle/);
    expect(r.perBundle[2].books).toBe(0);
    expect(new Set(r.entries.map((e) => e.id)).size).toBe(r.entries.length);
  });

  it('takes the last shelves and moves their books to the shelf before', () => {
    const s = shelves(12);
    const ids = Array.from({ length: PER_SHELF + 5 }, (_, i) => `shared-${i}`);
    expect(shelveShared(s, ids)).toBe(ids.length);
    expect(s[10].label).toBe('Shared lore 1');
    expect(s[11].red).toEqual(ids.slice(PER_SHELF));
    expect(s[9].red).toEqual(['own-9', 'own-10', 'own-11']);
    const big = shelves(12);
    expect(shelveShared(big, Array.from({ length: 999 }, (_, i) => `x${i}`))).toBe(MAX_SHELVES * PER_SHELF);
    expect(shelveShared(shelves(12), [])).toBe(0);
  });

  it('prefers empty unlabelled shelves and keeps a labelled one', () => {
    const s = shelves(12);
    for (const i of [9, 10]) { s[i].red = []; s[i].label = ''; }
    s[11].red = []; s[11].label = 'New arrivals';
    expect(shelveShared(s, ['a'])).toBe(1);
    expect(s[10]).toMatchObject({ label: 'Shared lore', red: ['a'] });
    expect(s[11].label).toBe('New arrivals');
  });

  it('imports, replaces and removes a file on this device without GM notes', () => {
    const st = mem();
    expect(importBundle('t.json', 'not json', st)).toMatch(/isn't a JSON file/);
    expect(importBundle('t.json', JSON.stringify({ format: 'lore-bundle' }), st)).toMatch(/isn't a lore bundle/);
    expect(importBundle('t.json', JSON.stringify(full), st)).toBeNull();
    expect(importBundle('t.json', JSON.stringify(full), st)).toBeNull();
    expect(loadStored(st)).toHaveLength(1);
    expect(st.m.get(STORE_KEY)).not.toContain('gmNotes');
    removeBundle('t.json', st);
    expect(loadStored(st)).toHaveLength(0);
  });
  it("shelves the TTRPG tool's table and creature pages, without GM sections or READMEs", () => {
    const page = '---\ntitle: "Old Mill"\ncredit_as: "Mike"\ncreated: 2026-11-20\ntype: table\ncat: location\n---\n# Old Mill\nThe wheel is still.\n\n## GM notes\nThe miller is a ghoul.\n### Stats\nGhoul stats.\n\n## Sights\nFlour dust.\n';
    const books = pagesFrom({ '/content/creatures/goblin.md': goblin, '/content/table/old-mill.md': page, '/content/table/README.md': '# x', '/content/table/bad.md': 'no front matter' });
    expect(books.map((b) => b.id)).toEqual(['shared-creatures-goblin', 'shared-table-old-mill']);
    expect(books[0]).toMatchObject({ title: 'Goblin', credit_as: 'Mike', type: 'lore', created: '2026-11-16' });
    expect(books[0].tags).toEqual(expect.arrayContaining(['people', 'creature', 'TTRPG Session Tool']));
    expect(books[1].body).toContain('Flour dust.');
    expect(books[1].body).not.toContain('ghoul');
    expect(books[1].body).not.toContain('Ghoul stats');
  });

  it('exports the library as one lore file, leaving shared lore out', () => {
    const own: LoreEntry = { id: 'natalie-bourbon', title: 'Natalie Bourbon', contributor: 'mike', credit_as: 'Mike', type: 'character', tier: 'note', words: 3, created: '2026-11-01', tags: ['town'], replyTo: [], links_out: ['old-mill'], links_in: [], dedications: [], body: 'Keeps the inn.' };
    const mill: LoreEntry = { ...own, id: 'old-mill', title: 'The Old Mill', type: 'lore', tags: ['place'], links_out: [], body: 'The wheel is still.' };
    const shared = booksFrom(full);
    const items = { schemaVersion: 1 as const, items: { crossbow: { name: "Archer's Crossbow", icon: '⌖', note: 'Mind the reload.' } } };
    const out = exportLibrary([own, mill, ...shared], items, new Date('2026-12-22T00:00:00Z'));
    expect(out.name).toBe(EXPORT_NAME);
    expect(out.name).toMatch(/^artheria-3d-[a-z0-9-]+\.lore\.json$/);
    const bundle = JSON.parse(out.text);
    expect(validate(bundle).ok).toBe(true);
    expect(bundle.source.app).toBe('artheria-3d');
    expect(bundle.includesGmNotes).toBe(false);
    expect(bundle.exportedAt).toBe('2026-12-22T00:00:00.000Z');
    expect(out.count).toBe(3);
    expect(bundle.entities.map((e: { xref: Record<string, string> }) => e.xref['artheria-3d']).sort()).toEqual(['crossbow', 'natalie-bourbon', 'old-mill']);
    expect(out.text).not.toContain('shared-tavern-screen');
    // Same bytes for the same library, so exports diff cleanly.
    expect(exportLibrary([mill, own], items, new Date('2026-12-22T00:00:00Z')).text).toBe(out.text);
    // And the file comes back as the same books.
    const back = fromLoreBundle(bundle);
    expect(back.entries.map((e) => e.id).sort()).toEqual(['natalie-bourbon', 'old-mill']);
    expect(back.items.items.crossbow.name).toBe("Archer's Crossbow");
  });
});
