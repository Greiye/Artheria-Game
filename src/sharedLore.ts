// Shared lore as red books in the library. Three sources: the TTRPG Session Tool's pages in this repo
// (content/table/ and content/creatures/, Markdown), lore bundle v1 files (the format the TTRPG tool, MLLM-Texttale
// and the lore repo share) dropped into content/shared-lore/*.json, both baked in at build time, and bundles
// imported in Extras → Shared lore (kept on this device only, outside the profiles). Every entity but items becomes a
// readable book on the last shelves, labelled "Shared lore". Characters become books too, not aisle figures.
// GM notes are never read: the adapter (src/loreAdapter.ts) and the body below both skip them.
import type { LoreEntry } from './lore';
import { fromLoreBundle, toLoreBundle, type ItemFile } from './loreAdapter';
import { stringify, validate, type Entity, type LoreBundle } from './loreSchema';
import { parseFrontMatter, textOnly } from './loreRemote';

export const STORE_KEY = 'artheria.sharedLore.v1';
/** Books per shelf: two eye-level rows of fragments (0.06 m each on a 2.8 m row) with room to spare. */
export const PER_SHELF = 40;
/** At most this many shelves (the back of the right wall) hold shared lore; the rest stays readable in the book. */
export const MAX_SHELVES = 3;
/** localStorage is small; past this the import is refused rather than half saved. */
export const MAX_STORED_CHARS = 2_000_000;

const APP_NAMES: Record<string, string> = { 'tavern-screen': 'Tavern Screen', texttale: 'MLLM-Texttale', 'lore-repo': 'The lore repo', 'artheria-3d': 'Tales of Artheria' };
export const appName = (app: string): string => APP_NAMES[app] ?? app;

export interface StoredBundle { name: string; importedAt: string; bundle: LoreBundle }
export interface SharedBundle { name: string; origin: 'built-in' | 'imported'; bundle: LoreBundle }
export interface SharedResult { entries: LoreEntry[]; perBundle: { name: string; origin: SharedBundle['origin']; app: string; world: string; books: number; error?: string }[] }

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
const line = (k: string, v: unknown): string | null => (typeof v === 'string' && v.trim() ? `- **${k}:** ${v.trim()}` : null);

/** The book's text: summary, body, then what the source app knows (its fields and facts). Never gmNotes. */
export function bodyOf(e: Entity): string {
  const r = e as unknown as Record<string, unknown>;
  const parts: string[] = [];
  if (e.summary && e.body && !e.body.includes(e.summary)) parts.push(`*${e.summary}*`);
  if (e.body) parts.push(e.body);
  else if (e.summary) parts.push(e.summary);
  const known = [
    e.aliases?.length ? `- **Also called:** ${e.aliases.join(', ')}` : null,
    line('Role', r.role), line('Race', r.race), line('Type', r.locationType ?? r.itemType), line('Region', r.region),
    line('Goals', r.goals), line('Habitat', r.habitat), line('Danger', r.danger), line('When', r.when ?? r.date),
    ...(e.facts ?? []).filter((f) => !parts.some((p) => p.includes(f.value.trim())))
      .map((f) => line(f.key.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()), f.value)),
  ].filter((x): x is string => !!x);
  if (known.length) parts.push(known.join('\n'));
  return parts.join('\n\n') || '(No text yet.)';
}

/** One bundle → library books. Ids get a prefix so two apps (or the game's own books) never collide. */
export function booksFrom(bundle: unknown): LoreEntry[] {
  const { entries } = fromLoreBundle(bundle);          // validates (throws on a bad file) and drops items
  const b = bundle as LoreBundle;
  const app = b.source?.app ?? 'shared';
  const credit = appName(app);
  const prefix = `shared-${slug(app)}-${slug(b.world?.id ?? 'world')}-`;
  const ents = b.entities.filter((e) => e.kind !== 'item');   // same order as entries
  const idMap = new Map(entries.map((x) => [x.id, prefix + x.id]));
  const byLoreId = new Map(ents.map((e, i) => [e.id, entries[i]?.id]));
  const remap = (ids: string[]) => ids.map((x) => idMap.get(x)).filter((x): x is string => !!x);
  return entries.map((x, i) => {
    const e = ents[i];
    const linked = (e.links ?? []).map((l) => byLoreId.get(l.to)).filter((y): y is string => !!y);
    const tags = [...new Set([...(x.tags.length ? x.tags : []), e.kind, ...(b.world?.name ? [b.world.name] : [])])].slice(0, 12);
    return {
      ...x, id: idMap.get(x.id)!, type: 'lore' as const, body: bodyOf(e), tags,
      contributor: x.contributor && x.contributor !== app ? x.contributor : credit, credit_as: x.credit_as && x.credit_as !== app ? x.credit_as : credit,
      tier: x.tier, words: bodyOf(e).split(/\s+/).filter(Boolean).length,
      replyTo: remap(x.replyTo), links_out: remap([...new Set([...x.links_out, ...linked])]), links_in: [], dedications: remap(x.dedications),
    };
  });
}

const tierOf = (n: number): LoreEntry['tier'] => (n < 200 ? 'fragment' : n <= 800 ? 'note' : 'work');
/** A GM-only section is dropped with its subsections: "## GM notes", "### DM notes", "## Secrets (GM)" ... */
function dropGmSections(md: string): string {
  let skip = 0;   // heading level of the section being dropped, 0 = keeping
  return md.split('\n').filter((l) => {
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h && skip && h[1].length <= skip) skip = 0;
    if (h && !skip && /\b(GM|DM)\b/i.test(h[2])) skip = h[1].length;
    return !skip;
  }).join('\n');
}

/** The TTRPG tool's Markdown pages (table pages and creature pages). A page without front matter or a title is skipped. */
export function pagesFrom(files: Record<string, string>): LoreEntry[] {
  const out: LoreEntry[] = [];
  for (const path of Object.keys(files).sort()) {
    const file = path.split('/').pop() ?? '';
    if (!file.endsWith('.md') || /^(readme|_)/i.test(file)) continue;
    const fm = parseFrontMatter(files[path]);
    const title = fm?.data.title;
    if (!fm || !title) continue;
    const body = textOnly(dropGmSections(fm.body));
    if (!body) continue;
    const folder = path.split('/').slice(-2, -1)[0] ?? 'table';
    const words = body.split(/\s+/).filter(Boolean).length;
    const kind = fm.data.cat ?? fm.data.kind ?? (folder === 'creatures' ? 'creature' : 'note');
    out.push({
      id: `shared-${slug(folder)}-${slug(file.replace(/\.md$/, ''))}`, title, type: 'lore', tier: tierOf(words), words,
      created: /^\d{4}-\d{2}-\d{2}/.test(fm.data.created ?? '') ? fm.data.created.slice(0, 10) : '',
      contributor: fm.data.contributor ?? 'tavern-screen', credit_as: fm.data.credit_as ?? 'TTRPG Session Tool',
      tags: [...new Set([kind, folder === 'creatures' ? 'creature' : 'table', 'TTRPG Session Tool'])],
      replyTo: [], links_out: [], links_in: [], dedications: [], body,
    });
  }
  return out;
}

/** Every bundle in order; a bad one is reported and skipped, a book id already taken keeps its first owner. */
export function collectShared(bundles: SharedBundle[], taken: Set<string> = new Set(), pages: LoreEntry[] = []): SharedResult {
  const out: SharedResult = { entries: [], perBundle: [] };
  const seen = new Set(taken);
  for (const p of pages) if (!seen.has(p.id)) { seen.add(p.id); out.entries.push(p); }
  if (pages.length) out.perBundle.push({ name: 'Table and creature pages', origin: 'built-in', app: 'TTRPG Session Tool', world: 'Artheria', books: pages.length });
  for (const s of bundles) {
    const b = s.bundle as Partial<LoreBundle> | null;
    const info = { name: s.name, origin: s.origin, app: appName(b?.source?.app ?? '?'), world: b?.world?.name ?? '?', books: 0 } as SharedResult['perBundle'][number];
    try {
      for (const e of booksFrom(s.bundle)) if (!seen.has(e.id)) { seen.add(e.id); out.entries.push(e); info.books++; }
    } catch (err) { info.error = err instanceof Error ? err.message : String(err); }
    out.perBundle.push(info);
  }
  // links_in from the links_out we kept
  const byId = new Map(out.entries.map((e) => [e.id, e]));
  for (const e of out.entries) for (const t of e.links_out) byId.get(t)?.links_in.push(e.id);
  return out;
}

export interface ShelfLike { id: string; label: string; red: string[]; grey: number; auto?: boolean }
/**
 * Shared lore takes shelves at the back of the right wall: empty unlabelled ones first, then the last shelves, whose
 * books move to the nearest shelf before them. Returns how many books were shelved (the rest stay readable in the book).
 */
export function shelveShared<S extends ShelfLike>(shelves: S[], ids: string[]): number {
  if (!ids.length || shelves.length < 2) return 0;
  const k = Math.min(MAX_SHELVES, Math.ceil(ids.length / PER_SHELF), shelves.length - 1);
  const free = shelves.map((s, i) => i).filter((i) => !shelves[i].red.length && !shelves[i].label).slice(-k);
  for (let i = shelves.length - 1; free.length < k; i--) if (!free.includes(i)) free.push(i);
  const pick = free.sort((x, y) => x - y);
  let placed = 0;
  pick.forEach((i, j) => {
    const s = shelves[i];
    if (s.red.length) {
      let to = i - 1;
      while (pick.includes(to)) to--;
      shelves[to].red.push(...s.red);
    }
    const chunk = ids.slice(j * PER_SHELF, (j + 1) * PER_SHELF);
    s.red = chunk; s.label = k > 1 ? `Shared lore ${j + 1}` : 'Shared lore'; s.grey = chunk.length >= PER_SHELF / 2 ? 0 : 10; s.auto = true;
    placed += chunk.length;
  });
  return placed;
}

// ---------- imported bundles (this device only) ----------
export function loadStored(storage?: Pick<Storage, 'getItem'>): StoredBundle[] {
  try {   // reading localStorage itself can throw where site data is blocked
    const v = JSON.parse((storage ?? localStorage).getItem(STORE_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x.name === 'string' && x.bundle) : [];
  } catch { return []; }
}

/** Check a file's text and add it to the device's shared lore. Returns an error to show, or null. Same name replaces. */
export function importBundle(name: string, text: string, storage?: Pick<Storage, 'getItem' | 'setItem'>, now = new Date()): string | null {
  let bundle: unknown;
  try { bundle = JSON.parse(text); } catch { return `${name} isn't a JSON file.`; }
  let books: LoreEntry[];
  try { books = booksFrom(bundle); } catch (err) { return `${name} isn't a lore bundle (${err instanceof Error ? err.message : err}).`; }
  if (!books.length) return `${name} has no lore to shelve (items only).`;
  const b = bundle as LoreBundle;
  const clean: LoreBundle = { ...b, entities: b.entities.map(({ gmNotes: _gm, ...rest }) => rest as Entity), includesGmNotes: false };   // never keep GM notes
  const list = loadStored(storage).filter((s) => s.name !== name);
  list.push({ name, importedAt: now.toISOString(), bundle: clean });
  const json = JSON.stringify(list);
  if (json.length > MAX_STORED_CHARS) return `${name} is too big to keep on this device next to the others. Remove one first, or put it in content/shared-lore/.`;
  try { (storage ?? localStorage).setItem(STORE_KEY, json); } catch { return 'This browser would not save it (private window or storage full).'; }
  return null;
}

// ---------- export (the same lore bundle v1 the other apps read) ----------
/** File name for an export, the same pattern in every app: <app>-<world>.lore.json */
export const EXPORT_NAME = 'artheria-3d-artheria.lore.json';

/**
 * The game's own library (books, characters, songs, food, art) and its items as one canonical lore bundle.
 * Shared lore (ids starting "shared-") came from another app, so it stays out: re-exporting it would hand the
 * TTRPG tool its own records back under this game's name. Throws if the result is not a valid bundle.
 */
export function exportLibrary(entries: LoreEntry[], items: ItemFile | null, now = new Date()): { name: string; text: string; count: number } {
  const own = entries.filter((e) => !e.id.startsWith('shared-'));
  const bundle = toLoreBundle(own, items, { exportedAt: now.toISOString() });
  const v = validate(bundle);
  if (!v.ok) throw new Error(`export is not a valid lore bundle: ${v.errors.slice(0, 3).map((e) => `${e.path} ${e.message}`).join('; ')}`);
  return { name: EXPORT_NAME, text: stringify(bundle), count: bundle.entities.length };
}

export function removeBundle(name: string, storage?: Pick<Storage, 'getItem' | 'setItem'>): void {
  try { (storage ?? localStorage).setItem(STORE_KEY, JSON.stringify(loadStored(storage).filter((s) => s.name !== name))); } catch { /* blocked */ }
}
