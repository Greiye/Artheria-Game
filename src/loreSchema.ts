// Lore bundle v1: one world's lore, shared between Mike's apps.
//
// This file is the whole core: types, validation, ids, canonical JSON, merge. It has no imports and only
// uses ES2020, so an app can vendor it as one file (Tales of Artheria 3D keeps a copy as src/loreSchema.ts).
// The JSON Schema in schema/lore-bundle.v1.schema.json says the same thing for apps that are not TypeScript
// (Tavern Screen validates with Ajv, MLLM-Texttale with Pydantic). test/schema-parity.test.ts keeps the two in step.
//
// Vendored copies: do not edit them by hand. Change this file in Greiye/lore-schema, then copy it over.

export const FORMAT = 'lore-bundle';
export const SCHEMA_VERSION = 1;

export const KINDS = ['character', 'location', 'faction', 'creature', 'item', 'event', 'lore'] as const;
export type Kind = (typeof KINDS)[number];

/** App keys used in `xref`, `ext` and `source`. Any lowercase kebab key is allowed; these are the known ones. */
export const APPS = ['tavern-screen', 'texttale', 'artheria-3d', 'lore-repo'] as const;

export type Id = string;

export interface Link { to: Id; rel?: string }
export interface Fact { key: string; value: string; locked?: boolean; source?: string; note?: string }

interface Base {
  id: Id;
  kind: Kind;
  name: string;
  aliases?: string[];
  summary?: string;
  /** Markdown. */
  body?: string;
  /** GM-only. Never shown to players. */
  gmNotes?: string;
  tags?: string[];
  links?: Link[];
  facts?: Fact[];
  /** This entity's native id in each app, so a round trip lands on the same record. */
  xref?: Record<string, string>;
  /** App-only fields with no shared meaning, kept so a round trip loses nothing. */
  ext?: Record<string, Record<string, unknown>>;
  /** The app that last wrote this entity. */
  source?: string;
  updatedAt?: string;
}

export interface Character extends Base { kind: 'character'; role?: string; race?: string; pronouns?: string; location?: Id; factions?: Id[] }
export interface Location extends Base { kind: 'location'; locationType?: string; region?: string; parent?: Id }
export interface Faction extends Base { kind: 'faction'; goals?: string; members?: Id[]; base?: Id }
export interface Creature extends Base { kind: 'creature'; habitat?: string; danger?: string }
export interface Item extends Base { kind: 'item'; itemType?: string; holder?: Id }
/** `when` is the in-world date (free text); `date` is a real-world date, e.g. the play session, YYYY-MM-DD. */
export interface LoreEvent extends Base { kind: 'event'; when?: string; date?: string; at?: Id; participants?: Id[] }
export interface LoreText extends Base { kind: 'lore'; category?: string }

export type Entity = Character | Location | Faction | Creature | Item | LoreEvent | LoreText;

export interface World { id: string; name: string; summary?: string }

export interface LoreBundle {
  format: 'lore-bundle';
  schemaVersion: 1;
  world: World;
  exportedAt?: string;
  source?: { app: string; version?: string };
  /** False when gmNotes were stripped on export (a player-safe bundle). */
  includesGmNotes?: boolean;
  entities: Entity[];
}

// ----- ids -----

const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
export const SLUG_RE = new RegExp(`^${SLUG}$`);
export const ID_RE = new RegExp(`^(${KINDS.join('|')})\\.${SLUG}(?:\\.${SLUG})*$`);
export const APP_RE = SLUG_RE;
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** "Teofilo Blackthorn (King)" -> "teofilo-blackthorn-king". Accents are folded, emoji and marks dropped. */
export function slugify(text: string, max = 80): string {
  const s = String(text)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = s.slice(0, max).replace(/-+$/g, '');
  return cut || 'untitled';
}

export const makeId = (kind: Kind, name: string): Id => `${kind}.${slugify(name)}`;
export const kindOf = (id: Id): Kind | null => {
  const k = id.split('.')[0] as Kind;
  return KINDS.indexOf(k) >= 0 ? k : null;
};

/** A new id for `kind`/`name` that is not in `taken` (adds -2, -3 ... on a clash). Adds the result to `taken`. */
export function uniqueId(kind: Kind, name: string, taken: Set<string>): Id {
  const base = makeId(kind, name);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

// ----- field specs (the same rules as the JSON Schema) -----

type Spec =
  | { t: 'str'; max: number; min?: number; re?: RegExp }
  | { t: 'strs'; max: number; items: number }
  | { t: 'ref' }
  | { t: 'refs' }
  | { t: 'bool' };

const str = (max: number, extra: { min?: number; re?: RegExp } = {}): Spec => ({ t: 'str', max, ...extra });
const REF: Spec = { t: 'ref' };
const REFS: Spec = { t: 'refs' };

const BASE_FIELDS: Record<string, Spec | 'special'> = {
  id: 'special', kind: 'special', name: str(160, { min: 1 }), aliases: { t: 'strs', max: 160, items: 50 },
  summary: str(1000), body: str(200000), gmNotes: str(50000), tags: { t: 'strs', max: 40, items: 40 },
  links: 'special', facts: 'special', xref: 'special', ext: 'special', source: str(40, { re: APP_RE }),
  updatedAt: str(40, { re: DATE_TIME_RE }),
};

/** Fields every kind may carry. */
export const BASE_FIELD_NAMES = Object.keys(BASE_FIELDS);

export const KIND_FIELDS: Record<Kind, Record<string, Spec>> = {
  character: { role: str(200), race: str(80), pronouns: str(40), location: REF, factions: REFS },
  location: { locationType: str(60), region: str(120), parent: REF },
  faction: { goals: str(4000), members: REFS, base: REF },
  creature: { habitat: str(200), danger: str(60) },
  item: { itemType: str(60), holder: REF },
  event: { when: str(120), date: str(10, { re: DATE_RE }), at: REF, participants: REFS },
  lore: { category: str(60) },
};

/** Field names of each kind that hold ids of other entities. */
export const REF_FIELDS: Record<Kind, string[]> = {
  character: ['location', 'factions'], location: ['parent'], faction: ['members', 'base'], creature: [],
  item: ['holder'], event: ['at', 'participants'], lore: [],
};

// ----- validation -----

export interface Problem { path: string; message: string }
export interface Report { ok: boolean; errors: Problem[]; warnings: Problem[] }
export interface ValidateOptions {
  /** 'error': a link or ref to an id not in the bundle is an error. 'warn' (default): a warning. 'off': not checked. */
  refs?: 'error' | 'warn' | 'off';
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function checkSpec(spec: Spec, v: unknown, path: string, out: Problem[]): void {
  const bad = (message: string): void => { out.push({ path, message }); };
  switch (spec.t) {
    case 'str':
      if (typeof v !== 'string') return bad('must be a string');
      if (spec.min !== undefined && v.length < spec.min) return bad(`must be at least ${spec.min} character(s)`);
      if (v.length > spec.max) return bad(`must be at most ${spec.max} characters`);
      if (spec.re && !spec.re.test(v)) return bad(`does not match ${spec.re.source}`);
      return;
    case 'bool':
      if (typeof v !== 'boolean') bad('must be true or false');
      return;
    case 'strs':
      if (!Array.isArray(v)) return bad('must be a list');
      if (v.length > spec.items) return bad(`must have at most ${spec.items} items`);
      v.forEach((x, i) => checkSpec({ t: 'str', max: spec.max }, x, `${path}/${i}`, out));
      return;
    case 'ref':
      if (typeof v !== 'string' || !ID_RE.test(v) || v.length > 120) bad('must be an entity id like "character.mirela"');
      return;
    case 'refs':
      if (!Array.isArray(v)) return bad('must be a list of entity ids');
      if (v.length > 200) return bad('must have at most 200 ids');
      v.forEach((x, i) => checkSpec(REF, x, `${path}/${i}`, out));
      if (new Set(v).size !== v.length) bad('has the same id twice');
      return;
  }
}

function checkEntity(e: unknown, path: string, out: Problem[]): void {
  if (!isObj(e)) { out.push({ path, message: 'must be an object' }); return; }
  for (const k of ['id', 'kind', 'name']) if (!has(e, k)) out.push({ path, message: `needs "${k}"` });
  const kind = e.kind as Kind;
  const knownKind = KINDS.indexOf(kind) >= 0;
  if (has(e, 'kind') && !knownKind) out.push({ path: `${path}/kind`, message: `must be one of ${KINDS.join(', ')}` });
  if (has(e, 'id')) {
    if (typeof e.id !== 'string' || !ID_RE.test(e.id) || e.id.length > 120) out.push({ path: `${path}/id`, message: 'must look like "<kind>.<slug>", lowercase, e.g. "character.mirela"' });
    else if (knownKind && kindOf(e.id) !== kind) out.push({ path: `${path}/id`, message: `must start with "${kind}."` });
  }
  const kindFields = knownKind ? KIND_FIELDS[kind] : {};
  for (const [k, v] of Object.entries(e)) {
    const p = `${path}/${k}`;
    const spec = BASE_FIELDS[k] ?? kindFields[k];
    if (spec === undefined) {
      const other = KINDS.find((x) => has(KIND_FIELDS[x], k));
      out.push({ path: p, message: other ? `is only allowed on kind "${other}"` : 'is not a lore field (app-only fields go in ext.<app>)' });
      continue;
    }
    if (spec !== 'special') { checkSpec(spec, v, p, out); continue; }
    if (k === 'links') {
      if (!Array.isArray(v)) { out.push({ path: p, message: 'must be a list' }); continue; }
      if (v.length > 500) out.push({ path: p, message: 'must have at most 500 links' });
      v.forEach((l, i) => {
        const lp = `${p}/${i}`;
        if (!isObj(l)) return void out.push({ path: lp, message: 'must be an object' });
        if (!has(l, 'to')) out.push({ path: lp, message: 'needs "to"' });
        for (const [lk, lv] of Object.entries(l)) {
          if (lk === 'to') checkSpec(REF, lv, `${lp}/to`, out);
          else if (lk === 'rel') checkSpec(str(60), lv, `${lp}/rel`, out);
          else out.push({ path: `${lp}/${lk}`, message: 'is not a link field' });
        }
      });
    } else if (k === 'facts') {
      if (!Array.isArray(v)) { out.push({ path: p, message: 'must be a list' }); continue; }
      if (v.length > 500) out.push({ path: p, message: 'must have at most 500 facts' });
      const FACT: Record<string, Spec> = { key: str(80), value: str(2000), locked: { t: 'bool' }, source: str(200), note: str(1000) };
      v.forEach((f, i) => {
        const fp = `${p}/${i}`;
        if (!isObj(f)) return void out.push({ path: fp, message: 'must be an object' });
        for (const r of ['key', 'value']) if (!has(f, r)) out.push({ path: fp, message: `needs "${r}"` });
        for (const [fk, fv] of Object.entries(f)) {
          if (FACT[fk]) checkSpec(FACT[fk], fv, `${fp}/${fk}`, out);
          else out.push({ path: `${fp}/${fk}`, message: 'is not a fact field' });
        }
      });
    } else if (k === 'xref' || k === 'ext') {
      if (!isObj(v)) { out.push({ path: p, message: 'must be an object keyed by app' }); continue; }
      for (const [app, val] of Object.entries(v)) {
        if (!APP_RE.test(app) || app.length > 40) out.push({ path: `${p}/${app}`, message: 'app key must be lowercase kebab-case' });
        if (k === 'xref') checkSpec(str(400, { min: 1 }), val, `${p}/${app}`, out);
        else if (!isObj(val)) out.push({ path: `${p}/${app}`, message: 'must be an object' });
      }
    }
  }
}

/** Every reference an entity makes: its typed ref fields and its links. */
export function refsOf(e: Entity): { path: string; to: Id }[] {
  const out: { path: string; to: Id }[] = [];
  const rec = e as unknown as Record<string, unknown>;
  for (const f of REF_FIELDS[e.kind] ?? []) {
    const v = rec[f];
    if (typeof v === 'string') out.push({ path: f, to: v });
    else if (Array.isArray(v)) v.forEach((x, i) => typeof x === 'string' && out.push({ path: `${f}/${i}`, to: x }));
  }
  (e.links ?? []).forEach((l, i) => out.push({ path: `links/${i}/to`, to: l.to }));
  return out;
}

/** Check a bundle against the v1 rules. Never throws. */
export function validate(bundle: unknown, opts: ValidateOptions = {}): Report {
  const errors: Problem[] = [];
  const warnings: Problem[] = [];
  const done = (): Report => ({ ok: errors.length === 0, errors, warnings });
  if (!isObj(bundle)) { errors.push({ path: '', message: 'must be an object' }); return done(); }
  const TOP = ['format', 'schemaVersion', 'world', 'exportedAt', 'source', 'includesGmNotes', 'entities'];
  for (const k of ['format', 'schemaVersion', 'world', 'entities']) if (!has(bundle, k)) errors.push({ path: '', message: `needs "${k}"` });
  for (const k of Object.keys(bundle)) if (TOP.indexOf(k) < 0) errors.push({ path: `/${k}`, message: 'is not a bundle field' });
  if (has(bundle, 'format') && bundle.format !== FORMAT) errors.push({ path: '/format', message: `must be "${FORMAT}"` });
  if (has(bundle, 'schemaVersion') && bundle.schemaVersion !== SCHEMA_VERSION) errors.push({ path: '/schemaVersion', message: `must be ${SCHEMA_VERSION} (this reader knows v${SCHEMA_VERSION} only)` });
  if (has(bundle, 'exportedAt')) checkSpec(str(40, { re: DATE_TIME_RE }), bundle.exportedAt, '/exportedAt', errors);
  if (has(bundle, 'includesGmNotes')) checkSpec({ t: 'bool' }, bundle.includesGmNotes, '/includesGmNotes', errors);
  if (has(bundle, 'world')) {
    const w = bundle.world;
    if (!isObj(w)) errors.push({ path: '/world', message: 'must be an object' });
    else {
      const W: Record<string, Spec> = { id: str(64, { re: SLUG_RE }), name: str(120), summary: str(4000) };
      for (const r of ['id', 'name']) if (!has(w, r)) errors.push({ path: '/world', message: `needs "${r}"` });
      for (const [k, v] of Object.entries(w)) W[k] ? checkSpec(W[k], v, `/world/${k}`, errors) : errors.push({ path: `/world/${k}`, message: 'is not a world field' });
    }
  }
  if (has(bundle, 'source')) {
    const s = bundle.source;
    if (!isObj(s)) errors.push({ path: '/source', message: 'must be an object' });
    else {
      if (!has(s, 'app')) errors.push({ path: '/source', message: 'needs "app"' });
      for (const [k, v] of Object.entries(s)) {
        if (k === 'app') checkSpec(str(40, { re: APP_RE }), v, '/source/app', errors);
        else if (k === 'version') checkSpec(str(40), v, '/source/version', errors);
        else errors.push({ path: `/source/${k}`, message: 'is not a source field' });
      }
    }
  }
  if (!has(bundle, 'entities')) return done();
  if (!Array.isArray(bundle.entities)) { errors.push({ path: '/entities', message: 'must be a list' }); return done(); }
  if (bundle.entities.length > 20000) errors.push({ path: '/entities', message: 'must have at most 20000 entities' });
  const seen = new Map<string, number>();
  bundle.entities.forEach((e, i) => {
    const before = errors.length;
    checkEntity(e, `/entities/${i}`, errors);
    if (isObj(e) && typeof e.id === 'string') {
      if (seen.has(e.id)) errors.push({ path: `/entities/${i}/id`, message: `"${e.id}" is already used by /entities/${seen.get(e.id)}` });
      else seen.set(e.id, i);
    }
    if (errors.length !== before) return;
    if (bundle.includesGmNotes === false && isObj(e) && has(e, 'gmNotes')) errors.push({ path: `/entities/${i}/gmNotes`, message: 'must be absent when includesGmNotes is false' });
  });
  const level = opts.refs ?? 'warn';
  if (level !== 'off') {
    bundle.entities.forEach((e, i) => {
      if (!isObj(e) || KINDS.indexOf(e.kind as Kind) < 0) return;
      for (const r of refsOf(e as unknown as Entity)) {
        if (ID_RE.test(r.to) && !seen.has(r.to)) (level === 'error' ? errors : warnings).push({ path: `/entities/${i}/${r.path}`, message: `"${r.to}" is not in this bundle` });
      }
    });
  }
  return done();
}

/** Throws with every problem listed when the bundle is not valid; returns it typed otherwise. */
export function assertValid(bundle: unknown, opts: ValidateOptions = {}): LoreBundle {
  const r = validate(bundle, opts);
  if (!r.ok) throw new Error(`Not a valid lore bundle:\n${r.errors.slice(0, 20).map((p) => `  ${p.path || '/'} ${p.message}`).join('\n')}${r.errors.length > 20 ? `\n  ... and ${r.errors.length - 20} more` : ''}`);
  return bundle as LoreBundle;
}

// ----- canonical form -----

const ENTITY_ORDER = ['id', 'kind', 'name', 'aliases', 'summary', 'role', 'race', 'pronouns', 'location', 'factions', 'locationType', 'region', 'parent',
  'goals', 'members', 'base', 'habitat', 'danger', 'itemType', 'holder', 'when', 'date', 'at', 'participants', 'category',
  'tags', 'body', 'gmNotes', 'links', 'facts', 'xref', 'ext', 'source', 'updatedAt'];
const TOP_ORDER = ['format', 'schemaVersion', 'world', 'exportedAt', 'source', 'includesGmNotes', 'entities'];

function ordered(o: Record<string, unknown>, order: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of order) if (o[k] !== undefined) out[k] = o[k];
  for (const k of Object.keys(o).sort()) if (out[k] === undefined && o[k] !== undefined) out[k] = o[k];
  return out;
}
function sortKeysDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeysDeep);
  if (!isObj(v)) return v;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v).sort()) out[k] = sortKeysDeep(v[k]);
  return out;
}

/**
 * The canonical form: entities sorted by id, fields in a fixed order, empty lists/strings dropped,
 * xref and ext keys sorted. Two bundles with the same lore canonicalize to the same bytes.
 */
export function canonicalize(bundle: LoreBundle): LoreBundle {
  const empty = (v: unknown) => v === undefined || v === '' || (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0);
  const entities = bundle.entities.map((e) => {
    const rec: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(e)) if (!empty(v)) rec[k] = k === 'xref' || k === 'ext' ? sortKeysDeep(v) : v;
    if (Array.isArray(rec.links)) rec.links = (rec.links as Link[]).map((l) => ordered(l as unknown as Record<string, unknown>, ['to', 'rel']));
    if (Array.isArray(rec.facts)) rec.facts = (rec.facts as Fact[]).map((f) => ordered(f as unknown as Record<string, unknown>, ['key', 'value', 'locked', 'source', 'note']));
    return ordered(rec, ENTITY_ORDER) as unknown as Entity;
  }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const top: Record<string, unknown> = { ...bundle, world: ordered(bundle.world as unknown as Record<string, unknown>, ['id', 'name', 'summary']), entities };
  if (bundle.source) top.source = ordered(bundle.source as unknown as Record<string, unknown>, ['app', 'version']);
  return ordered(top, TOP_ORDER) as unknown as LoreBundle;
}

/** Canonical JSON text: two-space indent, trailing newline. */
export const stringify = (bundle: LoreBundle): string => `${JSON.stringify(canonicalize(bundle), null, 2)}\n`;

/** Parse and validate. Throws if the text is not JSON or not a valid bundle. */
export function parse(text: string, opts: ValidateOptions = {}): LoreBundle {
  return assertValid(JSON.parse(text), opts);
}

/** A copy without GM notes, safe to hand to players. */
export function withoutGmNotes(bundle: LoreBundle): LoreBundle {
  return { ...bundle, includesGmNotes: false, entities: bundle.entities.map((e) => { const c = { ...e }; delete c.gmNotes; return c; }) };
}

// ----- merge -----

export interface MergeResult { bundle: LoreBundle; added: Id[]; updated: Id[]; kept: Id[]; conflicts: { id: Id; message: string }[] }

const time = (e: Entity) => (e.updatedAt ? Date.parse(e.updatedAt) || 0 : 0);

/**
 * Merge `incoming` into `base` by id. For an id in both, the newer `updatedAt` wins (a tie keeps `base`);
 * `xref` and `ext` are joined key by key so neither app loses its own ids or fields. A kind change is a
 * conflict: the base record is kept and the conflict listed.
 */
export function merge(base: LoreBundle, incoming: LoreBundle): MergeResult {
  const byId = new Map<Id, Entity>(base.entities.map((e) => [e.id, e]));
  const res: MergeResult = { bundle: base, added: [], updated: [], kept: [], conflicts: [] };
  for (const inc of incoming.entities) {
    const cur = byId.get(inc.id);
    if (!cur) { byId.set(inc.id, inc); res.added.push(inc.id); continue; }
    if (cur.kind !== inc.kind) { res.conflicts.push({ id: inc.id, message: `kind ${cur.kind} here, ${inc.kind} incoming` }); continue; }
    const newer = time(inc) > time(cur);
    const [win, lose] = newer ? [inc, cur] : [cur, inc];
    const out = { ...win } as Entity;
    const xref = { ...(lose.xref ?? {}), ...(win.xref ?? {}) };
    const ext = { ...(lose.ext ?? {}), ...(win.ext ?? {}) };
    if (Object.keys(xref).length) out.xref = xref;
    if (Object.keys(ext).length) out.ext = ext;
    byId.set(inc.id, out);
    (newer ? res.updated : res.kept).push(inc.id);
  }
  res.bundle = { ...base, includesGmNotes: base.includesGmNotes === false || incoming.includesGmNotes === false ? false : base.includesGmNotes, entities: Array.from(byId.values()) };
  if (res.bundle.includesGmNotes === undefined) delete res.bundle.includesGmNotes;
  return res;
}

/** An empty bundle for `world`. */
export const emptyBundle = (world: World, app?: string): LoreBundle => ({
  format: FORMAT, schemaVersion: SCHEMA_VERSION, world, ...(app ? { source: { app } } : {}), entities: [],
});
