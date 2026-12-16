// Lore bundle v1 (Greiye/lore-schema, vendored as src/loreSchema.ts): the library's books and the item list in the
// lore format the TTRPG tool, MLLM-Texttale and the lore repo share, and back. Not wired into play: it only
// converts. Importing gives readable books and item notes; nothing in the town, menus or save changes.
//
// Books keep every library field (contributor, tier, reply book, dedications ...) under ext["artheria-3d"] and their
// own id in xref["artheria-3d"], so a book comes back exactly as it went out.
import type { LoreEntry } from './lore';
import { FORMAT, SCHEMA_VERSION, uniqueId, validate, type Entity, type Id, type Kind, type LoreBundle, type Link, type World } from './loreSchema';

export const APP = 'artheria-3d';
export interface ItemDef { name: string; icon: string; note: string }
export interface ItemFile { schemaVersion: 1; items: Record<string, ItemDef> }

type EntryType = LoreEntry['type'];
const ARTIFACT_TYPES: EntryType[] = ['song', 'food', 'art'];
const ENTRY_EXT = ['contributor', 'credit_as', 'tier', 'words', 'created', 'replyTo', 'links_out', 'links_in', 'dedications', 'color', 'look'] as const;

function kindFor(e: LoreEntry): Kind { return e.type === 'character' ? 'character' : 'lore'; }
const isDate = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s);

export interface ToLoreOptions { world?: World; exportedAt?: string }

// The library (books and artifacts) and the item list as one bundle.
export function toLoreBundle(entries: LoreEntry[], items: ItemFile | null, opts: ToLoreOptions = {}): LoreBundle {
  const taken = new Set<string>();
  const sorted = [...entries].sort((a, b) => a.id.localeCompare(b.id));
  const idOf = new Map<string, Id>();
  for (const e of sorted) idOf.set(e.id, uniqueId(kindFor(e), e.title, taken));
  const links = (ids: string[], rel: string): Link[] => ids.filter((x) => idOf.has(x)).map((x) => ({ to: idOf.get(x)!, rel }));

  const out: Entity[] = sorted.map((e) => {
    const ext: Record<string, unknown> = { type: e.type };
    for (const k of ENTRY_EXT) if (e[k] !== undefined) ext[k] = e[k];
    const ent: Entity = e.type === 'character'
      ? { id: idOf.get(e.id)!, kind: 'character', name: e.title.slice(0, 160) }
      : { id: idOf.get(e.id)!, kind: 'lore', name: e.title.slice(0, 160), category: ARTIFACT_TYPES.includes(e.type) ? e.type : (e.tags[0] || 'book').slice(0, 60) };
    if (e.body) ent.body = e.body;
    if (e.tags.length) ent.tags = e.tags.slice(0, 40).map((t) => t.slice(0, 40));
    const l = [...links(e.replyTo, 'replies-to'), ...links(e.links_out, 'links-to'), ...links(e.dedications, 'dedicated-to')];
    if (l.length) ent.links = l;
    ent.xref = { [APP]: e.id };
    ent.ext = { [APP]: ext };
    ent.source = APP;
    if (isDate(e.created)) ent.updatedAt = `${e.created}T00:00:00Z`;
    return ent;
  });

  for (const [key, it] of Object.entries(items?.items ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const ent: Entity = { id: uniqueId('item', it.name, taken), kind: 'item', name: it.name.slice(0, 160) };
    if (it.note) ent.summary = it.note.slice(0, 1000);
    ent.xref = { [APP]: key };
    ent.ext = { [APP]: { icon: it.icon, ...(it.note.length > 1000 ? { note: it.note } : {}) } };
    ent.source = APP;
    out.push(ent);
  }

  const bundle: LoreBundle = { format: FORMAT, schemaVersion: SCHEMA_VERSION, world: opts.world ?? { id: 'artheria', name: 'Artheria' }, source: { app: APP }, includesGmNotes: false, entities: out };
  if (opts.exportedAt) bundle.exportedAt = opts.exportedAt;
  return bundle;
}

export interface FromLore { entries: LoreEntry[]; items: ItemFile; skipped: string[] }

const words = (s: string): number => (s.match(/\S+/g) ?? []).length;
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

// Every entity as something the library can show: items as item notes, everything else as a readable book.
// GM notes are never shown in the game, so they are left out. Throws on a bundle that is not valid.
export function fromLoreBundle(bundle: unknown): FromLore {
  const r = validate(bundle);
  if (!r.ok) throw new Error(`not a valid lore bundle: ${r.errors.slice(0, 3).map((e) => `${e.path} ${e.message}`).join('; ')}`);
  const b = bundle as LoreBundle;
  const usedEntry = new Set<string>();
  const usedItem = new Set<string>();
  const native = new Map<Id, string>();
  const nativeFor = (e: Entity, used: Set<string>): string => {
    const x = e.xref?.[APP];
    let id = x && /^[a-z0-9][a-z0-9._-]*$/.test(x) && !used.has(x) ? x : e.id.slice(e.id.indexOf('.') + 1).replace(/\./g, '-');
    for (let n = 2; used.has(id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`;
    used.add(id);
    return id;
  };
  for (const e of b.entities) native.set(e.id, nativeFor(e, e.kind === 'item' ? usedItem : usedEntry));
  const back = (ids: unknown): string[] => strs(ids).filter((x) => native.has(x)).map((x) => native.get(x)!);

  const entries: LoreEntry[] = [];
  const items: ItemFile = { schemaVersion: 1, items: {} };
  for (const e of b.entities) {
    const ext = (e.ext?.[APP] ?? {}) as Record<string, unknown>;
    if (e.kind === 'item') {
      items.items[native.get(e.id)!] = { name: e.name, icon: str(ext.icon, '◆'), note: str(ext.note, e.summary ?? '') };
      continue;
    }
    const body = e.body ?? e.summary ?? '';
    const t = str(ext.type);
    const type: EntryType = e.kind === 'character' ? 'character'
      : (['lore', 'song', 'food', 'art'] as string[]).includes(t) ? (t as EntryType)
      : e.kind === 'lore' && ARTIFACT_TYPES.includes(e.category as EntryType) ? (e.category as EntryType) : 'lore';
    const rel = (name: string): string[] => back((e.links ?? []).filter((l) => l.rel === name).map((l) => l.to));
    const tier = str(ext.tier);
    const entry: LoreEntry = {
      id: native.get(e.id)!, title: e.name, contributor: str(ext.contributor, b.source?.app ?? ''), credit_as: str(ext.credit_as),
      type, tier: tier === 'note' || tier === 'work' ? tier : 'fragment', words: typeof ext.words === 'number' ? ext.words : words(body),
      created: str(ext.created, (e.updatedAt ?? b.exportedAt ?? '').slice(0, 10)),
      tags: e.tags ?? (t ? [] : e.kind === 'lore' && e.category ? [e.category] : [e.kind]), // our own books keep no tags
      replyTo: ext.replyTo ? strs(ext.replyTo) : rel('replies-to'), links_out: ext.links_out ? strs(ext.links_out) : rel('links-to'),
      links_in: strs(ext.links_in), dedications: ext.dedications ? strs(ext.dedications) : rel('dedicated-to'), body,
    };
    if (typeof ext.color === 'string') entry.color = ext.color;
    if (typeof ext.look === 'string') entry.look = ext.look;
    entries.push(entry);
  }
  return { entries, items, skipped: [] };
}
