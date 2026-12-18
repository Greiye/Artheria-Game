// D4: Vite + TypeScript after M2. `npm run build` emits ONE self-contained dist/index.html
// (three.js, lore and placeholder images inlined) so it runs offline / without CDNs.
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

// Dev only: re-run `npm run lore` whenever a lore file changes, so saving a .md updates the book.
function loreWatch(): Plugin {
  const run = () => {
    try { execFileSync(process.execPath, ['scripts/build-lore.mjs'], { stdio: 'inherit' }); }
    catch { /* the script already printed which file is wrong; keep serving the last good index */ }
  };
  return {
    name: 'lore-watch',
    apply: 'serve',
    configureServer(server) {
      server.watcher.add('content/lore');
      const onFile = (f: string) => { if (/content[\\/]lore[\\/][^\\/]+\.md$/.test(f)) run(); };
      server.watcher.on('change', onFile);
      server.watcher.on('add', onFile);
      server.watcher.on('unlink', onFile);
    },
  };
}

// Installed-app freshness: every build gets an id, baked into the page and written to dist/build.json.
// The running game polls build.json (no-cache) and offers a reload when the live site is newer.
const BUILD_ID = process.env.GITHUB_SHA?.slice(0, 12) || String(Date.now());
function buildStamp(): Plugin {
  return {
    name: 'build-stamp',
    apply: 'build',
    generateBundle() { this.emitFile({ type: 'asset', fileName: 'build.json', source: JSON.stringify({ build: BUILD_ID }) }); },
  };
}

// v0.04 cinema: short clips by Mike and friends live in assets/cinema/ (name.webm only since v0.06 R2,
// optional clips.json for titles and credits). They are too big to inline, so they ship as separate files under
// dist/cinema/ (served from assets/cinema/ in dev), and the list of clips is baked into the page.
const CINEMA_DIR = 'assets/cinema';
const CINEMA_EXT = /\.webm$/i;
function cinemaClips() {
  if (!fs.existsSync(CINEMA_DIR)) return [];
  const files = fs.readdirSync(CINEMA_DIR).filter((f) => CINEMA_EXT.test(f));
  let meta: Record<string, { title?: string; credit?: string; sound?: boolean }> = {};
  try { meta = JSON.parse(fs.readFileSync(`${CINEMA_DIR}/clips.json`, 'utf8')); } catch { /* optional */ }
  const ids = [...new Set(files.map((f) => f.replace(CINEMA_EXT, '')))].sort();
  return ids.map((id) => {
    const has = (ext: string) => files.find((f) => f.toLowerCase() === `${id}.${ext}`.toLowerCase());
    const src = (ext: string) => (has(ext) ? `cinema/${has(ext)}` : undefined);
    return { id, title: meta[id]?.title ?? id.replace(/[-_]+/g, ' '), credit: meta[id]?.credit ?? '', sound: meta[id]?.sound ?? true, webm: src('webm')! };
  });
}
// B21: the wiki pages pulled into content/wiki/ by scripts/pull-wiki.mjs (Home first, then A to Z).
function wikiPages() {
  const dir = 'content/wiki';
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
    const slug = f.slice(0, -3);
    return { slug, title: slug.replace(/-/g, ' '), md: fs.readFileSync(`${dir}/${f}`, 'utf8') };
  }).sort((a, b) => (a.slug === 'Home' ? -1 : b.slug === 'Home' ? 1 : a.title.localeCompare(b.title)));
}
// Files too big to inline ship beside the page: copied into dist/<url>/ on build and served from <dir>/ in dev.
function shipDir(name: string, dir: string, url: string, ext: RegExp, mime: (f: string) => string): Plugin {
  return {
    name,
    generateBundle() {
      if (!fs.existsSync(dir)) return;
      for (const f of fs.readdirSync(dir).filter((f) => ext.test(f))) this.emitFile({ type: 'asset', fileName: `${url}/${f}`, source: fs.readFileSync(`${dir}/${f}`) });
    },
    configureServer(server) {
      server.middlewares.use(`/${url}`, (req, res, next) => {
        const f = `${dir}/${decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\/+/, '')}`;
        if (!ext.test(f) || f.includes('..') || !fs.existsSync(f)) return next();
        res.setHeader('Content-Type', mime(f));
        fs.createReadStream(f).pipe(res);
      });
    },
  };
}
const cinema = () => shipDir('cinema', CINEMA_DIR, 'cinema', CINEMA_EXT, () => 'video/webm');

// v0.05 Extras: the game's evolution in screenshots (assets/evolution/, titles in evolution.json), in file-name order.
const EVO_DIR = 'assets/evolution';
const EVO_EXT = /\.(webp|jpe?g|png)$/i;
function evolutionShots() {
  if (!fs.existsSync(EVO_DIR)) return [];
  let meta: Record<string, { title?: string; caption?: string }> = {};
  try { meta = JSON.parse(fs.readFileSync(`${EVO_DIR}/evolution.json`, 'utf8')); } catch { /* optional */ }
  return fs.readdirSync(EVO_DIR).filter((f) => EVO_EXT.test(f)).sort().map((f) => {
    const id = f.replace(EVO_EXT, '');
    return { src: `evolution/${f}`, title: meta[id]?.title ?? id.replace(/^\d+-/, '').replace(/[-_]+/g, ' '), caption: meta[id]?.caption ?? '' };
  });
}
const evolution = () => shipDir('evolution', EVO_DIR, 'evolution', EVO_EXT, (f) => (f.endsWith('.webp') ? 'image/webp' : f.endsWith('.png') ? 'image/png' : 'image/jpeg'));

// B30 (Mike 2026-11-01): dialogue portraits, Ren'Py style. Drop <speaker>.png (or .webp / .jpg) into assets/portraits/;
// <speaker>-<mood>.png is an expression. They ship beside the page (dist/portraits/); the list is baked in, so a
// speaker without a file gets a drawn placeholder and the game never asks for a missing image.
const PORTRAIT_DIR = 'assets/portraits';
const PORTRAIT_EXT = /\.(webp|png|jpe?g)$/i;
const portraitFiles = () => (fs.existsSync(PORTRAIT_DIR) ? fs.readdirSync(PORTRAIT_DIR).filter((f) => PORTRAIT_EXT.test(f)).sort() : []);
const portraits = () => shipDir('portraits', PORTRAIT_DIR, 'portraits', PORTRAIT_EXT, (f) => (f.endsWith('.webp') ? 'image/webp' : f.endsWith('.png') ? 'image/png' : 'image/jpeg'));

// B26: the camera push-up counter's pose model (MediaPipe Pose Lite, Apache-2.0). Library + WebAssembly come from the
// pinned @mediapipe/tasks-vision package, the model from assets/pose/. ~15 MB, fetched only when the camera is turned on.
const MP_DIR = 'node_modules/@mediapipe/tasks-vision';
const POSE_MIME = (f: string) => (f.endsWith('.wasm') ? 'application/wasm' : f.endsWith('.task') ? 'application/octet-stream' : 'text/javascript');
const pose = () => [
  shipDir('pose-model', 'assets/pose', 'pose', /\.task$/, POSE_MIME),
  shipDir('pose-lib', MP_DIR, 'pose', /vision_bundle\.mjs$/, POSE_MIME),
  shipDir('pose-wasm', `${MP_DIR}/wasm`, 'pose/wasm', /\.(js|wasm)$/, POSE_MIME),
];

// The promo / lore page (site/index.html, a plain hand-written page with no build step) ships at dist/about/index.html,
// so the live site has the game at ./ and its storybook pitch at ./about/. Served from site/ in dev.
function aboutPage(): Plugin {
  const FILE = 'site/index.html';
  return {
    name: 'about-page',
    // Written after the bundle, not emitted into it: vite-plugin-singlefile rewrites every .html in the bundle.
    writeBundle(opts) {
      if (!fs.existsSync(FILE)) return;
      const dir = `${opts.dir ?? 'dist'}/about`;
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(FILE, `${dir}/index.html`);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const u = (req.url ?? '').split('?')[0];
        if (u === '/about') { res.statusCode = 301; res.setHeader('Location', '/about/'); return res.end(); }
        if (u !== '/about/' && u !== '/about/index.html') return next();
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        fs.createReadStream(FILE).pipe(res);
      });
    },
  };
}

// One version: src/version.ts (the corner label) and package.json must agree, so a round can't bump only one of them.
const GAME_VERSION = /VERSION = '([\d.]+)'/.exec(fs.readFileSync('src/version.ts', 'utf8'))?.[1];
const PKG_VERSION = JSON.parse(fs.readFileSync('package.json', 'utf8')).version as string;
if (!GAME_VERSION || !PKG_VERSION.startsWith(GAME_VERSION + '.')) {
  throw new Error(`Version mismatch: src/version.ts says ${GAME_VERSION}, package.json says ${PKG_VERSION}. Bump both (0.NN → 0.NN.0).`);
}

export default defineConfig({
  base: './',
  plugins: [viteSingleFile(), loreWatch(), buildStamp(), cinema(), evolution(), portraits(), aboutPage(), ...pose()],
  server: { host: true }, // also reachable from a phone on the same Wi-Fi for testing
  build: { target: 'es2022',   // es2022 for the top-level await in src/lore.ts
    assetsInlineLimit: 100_000_000, chunkSizeWarningLimit: 2000 },
  // .glb slots that actually exist in public/models (so the game never requests a missing file).
  define: {
    __BUILD_ID__: JSON.stringify(BUILD_ID),
    __CINEMA__: JSON.stringify(cinemaClips()),
    __EVOLUTION__: JSON.stringify(evolutionShots()),
    __WIKI__: JSON.stringify(wikiPages()),
    __PORTRAITS__: JSON.stringify(portraitFiles()),
    __MODEL_IDS__: JSON.stringify(fs.existsSync('public/models') ? fs.readdirSync('public/models').filter((f) => f.endsWith('.glb')).map((f) => f.slice(0, -4)) : []),
  },
});
