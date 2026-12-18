// Lore text from the lore repo (Mike 2026-12-03: "fetch lore from the lore repo", "just text").
// At start-up the game reads the Markdown of https://github.com/Greiye/Artheria-Lore-Repo-2027 and shelves it
// in place of the bundled red books. Text only: images, comics and artifacts stay as they are.
// The lore repo is read-only for us (its README's app contract): we only GET, and keep our cache here.
// Which files count: the repo's contract, Markdown whose front matter has schema_version + id + type + title.
import type { LoreEntry } from './lore';

export const LORE_REPO = 'Greiye/Artheria-Lore-Repo-2027';
const API = `https://api.github.com/repos/${LORE_REPO}`;
const BRANCH = 'main';
const CACHE_KEY = 'artheria.loreRepo.v1';
const CONCURRENCY = 12;

export interface RemoteDoc { path: string; text: string }
export interface RemoteLore { sha: string; date: string; docs: RemoteDoc[] }
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const unquote = (s: string) => s.replace(/^(['"])(.*)\1$/, '$2');

/** Front matter of a lore-repo file: top-level `key: value` lines only (lists and nested blocks are skipped). */
export function parseFrontMatter(src: string): { data: Record<string, string>; body: string } | null {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(src);
  if (!m) return null;
  const data: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (kv && kv[2].trim()) data[kv[1]] = unquote(kv[2].trim());
  }
  return { data, body: m[2] };
}

/** "Just text": drop pictures, and turn links the game can't follow into their plain words. */
export function textOnly(md: string): string {
  return md
    .replace(/!\[\[[^\]]*\]\]/g, '')                       // Obsidian embeds ![[file]]
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')                  // ![alt](src)
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')         // [[Target|Label]] -> Label
    .replace(/\[\[([^\]]+)\]\]/g, (_m, t: string) => t.split('#').pop()!.trim())   // [[Target#Head]] -> Head
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')               // [text](url) -> text
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const wordCount = (s: string) => (s.match(/[\p{L}\p{N}'’-]+/gu) ?? []).length;
const tierOf = (n: number): LoreEntry['tier'] => (n < 200 ? 'fragment' : n <= 800 ? 'note' : 'work');

/** One contract-ready lore-repo file as a red book; null if it isn't part of the contract. */
export function toEntry(doc: RemoteDoc, created: string): LoreEntry | null {
  const fm = parseFrontMatter(doc.text);
  if (!fm) return null;
  const { schema_version, id, type, title, author } = fm.data;
  if (!schema_version || !id || !type || !title) return null;
  const body = textOnly(fm.body);
  if (!body) return null;
  const words = wordCount(body);
  return {
    id, title, type: 'lore', tier: tierOf(words), words, created,
    contributor: author ?? 'lore-repo',
    credit_as: author ?? 'Artheria Lore Repo',
    tags: [type],
    replyTo: [], links_out: [], links_in: [], dedications: [],
    body,
  };
}

/** Red books from the lore repo, books first, then stories and sessions, A to Z. */
export function entriesFrom(r: RemoteLore): LoreEntry[] {
  const order = (t: string) => ['book', 'story', 'session'].indexOf(t) + 1 || 9;
  return r.docs.map((d) => toEntry(d, r.date)).filter((e): e is LoreEntry => !!e)
    .sort((a, b) => order(a.tags[0]) - order(b.tags[0]) || a.title.localeCompare(b.title));
}

async function json(f: Fetch, url: string): Promise<any> {
  const res = await f(url, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

/** Latest lore from the repo. Reuses `cached` when main hasn't moved (two small API calls, no file downloads). */
export async function fetchLoreRepo(f: Fetch = fetch, cached?: RemoteLore | null): Promise<RemoteLore> {
  const commit = await json(f, `${API}/commits/${BRANCH}`);
  const sha: string = commit.sha;
  const date = String(commit.commit?.committer?.date ?? '').slice(0, 10);
  if (cached && cached.sha === sha) return cached;
  const tree = await json(f, `${API}/git/trees/${sha}?recursive=1`);
  const paths: string[] = (tree.tree ?? [])
    .filter((t: { type: string; path: string }) => t.type === 'blob' && /\.md$/i.test(t.path) && !t.path.startsWith('.'))
    .map((t: { path: string }) => t.path);
  const docs: RemoteDoc[] = [];
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const path = paths[next++];
      const url = `https://raw.githubusercontent.com/${LORE_REPO}/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`;
      const res = await f(url);
      if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
      const text = await res.text();
      if (parseFrontMatter(text)?.data.schema_version) docs.push({ path, text });   // keep only contract files
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  docs.sort((a, b) => a.path.localeCompare(b.path));
  return { sha, date, docs };
}

export function readCache(): RemoteLore | null {
  try { const v = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null'); return v?.sha && Array.isArray(v.docs) ? v : null; }
  catch { return null; }
}
function writeCache(r: RemoteLore) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(r)); } catch { /* full or blocked: the bundled books still work */ }
}

export type LoreSource = 'repo' | 'cache' | 'bundled';

/**
 * Newest lore text we can get within `waitMs`: the repo, else the last copy this device saved, else null
 * (the caller keeps the bundled books). A fetch that outlives the wait keeps going and saves for next launch.
 */
export async function loadLoreRepo(waitMs = 6000, f: Fetch = fetch): Promise<{ lore: RemoteLore; source: LoreSource } | null> {
  const cached = readCache();
  const net = fetchLoreRepo(f, cached).then((r) => { writeCache(r); return r; }).catch((e) => { console.warn('Lore repo not reached:', e); return null; });
  const got = await Promise.race([net, new Promise<null>((res) => setTimeout(() => res(null), waitMs))]);
  if (got) return { lore: got, source: 'repo' };
  return cached ? { lore: cached, source: 'cache' } : null;
}
