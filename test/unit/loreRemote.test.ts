import { describe, it, expect } from 'vitest';
import { parseFrontMatter, textOnly, toEntry, entriesFrom, fetchLoreRepo, type RemoteLore } from '../../src/loreRemote';

const book = '---\nschema_version: 1\nid: book.tales-of-artheria\ntype: book\ntitle: Tales of Artheria\n---\n# Tales\n\n![](images/image1.webp)\nSee [Aralon](#aralon) and [[ARTHERIA#The Meridian Institute|the Institute]] or [[Dr. Podrigo]].\n';
const story = '---\nschema_version: 1\nid: story.variegated\ntype: story\ntitle: Variegated\nauthor: Jason Roland\ncover: "[[x.webp]]"\ndetails:\n  - A novel\n---\nAldos Podrigo is Unmorrowed.\n';
const plain = '# Locations\n\nNo front matter here.\n';

describe('lore repo text', () => {
  it('reads top-level front matter and skips lists', () => {
    const fm = parseFrontMatter(story)!;
    expect(fm.data).toMatchObject({ schema_version: '1', id: 'story.variegated', author: 'Jason Roland' });
    expect(fm.data.details).toBeUndefined();
    expect(parseFrontMatter(plain)).toBeNull();
  });
  it('keeps text only: no images, links become their words', () => {
    const t = textOnly(parseFrontMatter(book)!.body);
    expect(t).not.toMatch(/image1|!\[|\]\(|\[\[/);
    expect(t).toContain('See Aralon and the Institute or Dr. Podrigo.');
  });
  it('turns contract files into red books and ignores the rest', () => {
    const e = toEntry({ path: 'Rare Books/Variegated.md', text: story }, '2026-12-02')!;
    expect(e).toMatchObject({ id: 'story.variegated', type: 'lore', credit_as: 'Jason Roland', created: '2026-12-02', tags: ['story'], tier: 'fragment' });
    expect(toEntry({ path: 'Locations/x.md', text: plain }, '')).toBeNull();
    const r: RemoteLore = { sha: 'a', date: '2026-12-02', docs: [{ path: 'b.md', text: story }, { path: 'a.md', text: book }] };
    expect(entriesFrom(r).map((x) => x.id)).toEqual(['book.tales-of-artheria', 'story.variegated']);
  });
});

describe('fetching', () => {
  const ok = (body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body));
  const fake = (calls: string[]) => async (url: string) => {
    calls.push(url);
    if (url.endsWith('/commits/main')) return ok({ sha: 'abc123', commit: { committer: { date: '2026-12-02T10:00:00Z' } } });
    if (url.includes('/git/trees/abc123')) return ok({ tree: [
      { type: 'blob', path: 'ARTHERIA.md' }, { type: 'blob', path: 'Rare Books/Variegated.md' },
      { type: 'blob', path: 'Locations/Caspa.md' }, { type: 'blob', path: 'images/a.webp' }, { type: 'blob', path: '.obsidian/x.md' }, { type: 'tree', path: 'Locations' },
    ] });
    if (url.endsWith('/abc123/ARTHERIA.md')) return ok(book);
    if (url.endsWith('/abc123/Rare%20Books/Variegated.md')) return ok(story);
    if (url.endsWith('/abc123/Locations/Caspa.md')) return ok(plain);
    return new Response('', { status: 404 });
  };
  it('downloads Markdown only (no images) at the latest commit and keeps contract files', async () => {
    const calls: string[] = [];
    const r = await fetchLoreRepo(fake(calls));
    expect(r.sha).toBe('abc123');
    expect(r.date).toBe('2026-12-02');
    expect(r.docs.map((d) => d.path)).toEqual(['ARTHERIA.md', 'Rare Books/Variegated.md']);
    expect(calls.some((u) => /webp|\.obsidian/.test(u))).toBe(false);
  });
  it('skips downloads when main has not moved', async () => {
    const calls: string[] = [];
    const cached: RemoteLore = { sha: 'abc123', date: '2026-12-01', docs: [] };
    expect(await fetchLoreRepo(fake(calls), cached)).toBe(cached);
    expect(calls).toHaveLength(1);
  });
});
