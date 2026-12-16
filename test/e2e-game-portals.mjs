// Mike 2026-12-16: game portals. The 3D world is the hub of Mike's games: walk into a portal's circle and the game
// asks whether to leave for that game; Stay steps you back out, Go saves and opens the game with a return address.
// Usage: node test/e2e-game-portals.mjs [path/to/index.html]   (CHROMIUM_PATH as in e2e.mjs)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve(process.argv[2] ?? 'dist/index.html');
const shots = path.resolve(process.env.SHOTS_DIR ?? 'test/screenshots');
fs.mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.addInitScript(() => localStorage.setItem('gametool.character', JSON.stringify({ name: 'Test', motivation: '', secret: '', created: true })));
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const outbound = [];
await page.route(/^https?:/, (r) => { if (r.request().isNavigationRequest()) outbound.push(r.request().url()); r.abort(); });
await page.goto('file://' + file);
await page.waitForFunction(() => window.__gametool, null, { timeout: 90000 });
await page.waitForTimeout(400);
await page.click('#begin');
await page.waitForFunction(() => window.__gametool.state === 'play', null, { timeout: 90000 });
const G = (fn, a) => page.evaluate(fn, a);
const frames = (n = 6) => G((n) => new Promise((done) => { let k = 0; const t = () => (++k >= n ? done() : requestAnimationFrame(t)); t(); }), n);
const shown = () => G(() => !document.getElementById('gamePortalConfirm').classList.contains('hidden'));

const info = await G(() => { const g = window.__gametool, p = g.gamePortals.portals.find((q) => q.id === 'iron-sparrow'); return { p, marker: !!g.world.scene.getObjectByName('game-portal-iron-sparrow'), sign: !!g.world.scene.getObjectByName('game-portal-sign-iron-sparrow') }; });
check('Iron Sparrow has a portal ring and a signpost in Aralon', info.marker && info.sign && info.p?.region === 'town', JSON.stringify(info));
const [px, pz] = info.p.at;

// Look at it from a few metres away.
await G(([x, z]) => { const g = window.__gametool; g.player.thirdPerson = true; g.player.spawn(new g.Vector3(x - 6, 0, z), -Math.PI / 2); }, [px, pz]);
await frames(20);
await page.screenshot({ path: path.join(shots, 'game-portal-iron-sparrow.png') });
check('Standing outside the circle asks nothing', !(await shown()));

// Walk in: the prompt comes up and play pauses.
await G(([x, z]) => { const g = window.__gametool; g.player.spawn(new g.Vector3(x - 0.5, 0, z), -Math.PI / 2); }, [px, pz]);
await frames(4);
const ask = await G(() => ({ on: !document.getElementById('gamePortalConfirm').classList.contains('hidden'), title: document.getElementById('gpName').textContent, state: window.__gametool.state }));
await page.screenshot({ path: path.join(shots, 'game-portal-prompt.png') });
check('Walking into the circle asks "Leave for Iron Sparrow?"', ask.on && ask.title === 'Leave for Iron Sparrow?' && ask.state !== 'play', JSON.stringify(ask));

// Stay: back out of the circle, playing again, and it does not ask again straight away.
await page.click('#gpStay');
await frames(4);
const after = await G(([x, z]) => { const g = window.__gametool; return { state: g.state, d: Math.hypot(g.player.pos.x - x, g.player.pos.z - z) }; }, [px, pz]);
check('Stay steps you back out and play carries on', !(await shown()) && after.state === 'play' && after.d > info.p.radius, JSON.stringify(after));
check('Staying sends you nowhere', outbound.length === 0, outbound.join(' '));

// In again, then Go: it saves and heads for Iron Sparrow with a way back. The test cancels the leave event to stay put.
await G(([x, z]) => { const g = window.__gametool; g.player.spawn(new g.Vector3(x, 0, z), -Math.PI / 2); }, [px, pz]);
await frames(4);
check('Coming back into the circle asks again', await shown());
const before = await G(() => { window.__left = null; window.addEventListener('gameportal:leave', (e) => { e.preventDefault(); window.__left = e.detail; }, { once: true }); return JSON.parse(localStorage.getItem('gametool.save') || 'null')?.at ?? 0; });
await page.waitForTimeout(20);
await page.click('#gpGo');
await frames(2);
const left = await G(() => ({ detail: window.__left, save: JSON.parse(localStorage.getItem('gametool.save') || 'null') }));
const u = left.detail ? new URL(left.detail.url) : null;
const back = u ? new URL(u.searchParams.get('return')) : null;
check('Go heads for Iron Sparrow with from=artheria and a return address that says arrive=iron-sparrow',
  !!u && u.origin + u.pathname === 'https://greiye.github.io/IronSparrow-DroneGame/' && u.searchParams.get('from') === 'artheria' && back?.searchParams.get('arrive') === 'iron-sparrow', left.detail?.url ?? 'no leave event');
check('Go saved the game first, keeping your spot by the portal', !!left.save && left.save.at > before && Array.isArray(left.save.pos) && Math.hypot(left.save.pos[0] - px, left.save.pos[2] - pz) < 2, JSON.stringify(left.save?.pos));
check('Nothing actually left the page in the test', outbound.length === 0, outbound.join(' '));
check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
