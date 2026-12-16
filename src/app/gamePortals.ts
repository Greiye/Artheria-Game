// Mike 2026-12-16: game portals, the hub's doors to Mike's other games (registry: src/world/gamePortals.ts).
// Each entry gets a standing-stone ring with a swirl in the game's colour and a signpost. Walking into the ring asks
// "Leave for <game>?"; Go saves (like Quit to menu, keeping your spot) and opens the game with a return address, so a
// game that supports it can link straight back here. Stay steps you back out of the ring.
// main.ts passes what it owns as getters, so nothing is read before it exists.
import * as THREE from 'three';
import { pixelTexture } from '../tex/pixel';
import { signpost, REGIONS, type RegionId } from '../world/regions';
import { GAME_PORTALS, portalAt, portalUrl, arrivedFrom, type GamePortal } from '../world/gamePortals';
import type { GamePortalDeps } from '../main';

function tintedSwirl(color: string): THREE.Texture {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d')!, g = x.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, '#FFFFFF'); g.addColorStop(0.3, color); g.addColorStop(1, 'rgba(10,20,30,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  x.strokeStyle = 'rgba(255,255,255,.55)'; x.lineWidth = 3;
  for (let k = 0; k < 3; k++) { x.beginPath(); for (let t = 0; t < 1; t += 0.02) { const a = t * Math.PI * 3 + k * 2.09, r = 6 + t * 54; x.lineTo(64 + Math.cos(a) * r, 64 + Math.sin(a) * r); } x.stroke(); }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function setupGamePortals(d: GamePortalDeps, list: readonly GamePortal[] = GAME_PORTALS) {
  // ---- markers: town portals now; a far map's portals the first time that map is built (regions are lazy)
  const stone = new THREE.MeshLambertMaterial({ color: '#7E8690', map: pixelTexture('mossStone') });
  const swirls: THREE.Mesh[] = [];
  const markers: { p: GamePortal; g: THREE.Group }[] = [];
  function buildMarker(p: GamePortal, parent: THREE.Object3D, y: number) {
    const g = new THREE.Group(); g.name = 'game-portal-' + p.id;
    g.position.set(p.at[0], y, p.at[1]); g.rotation.y = p.yaw;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.14, 8, 24), stone); ring.position.y = 1.2; ring.castShadow = true; g.add(ring);
    for (const x of [-0.75, 0.75]) { const foot = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.3, 0.45), stone); foot.position.set(x, 0.15, 0); foot.castShadow = true; g.add(foot); }
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.95, 24), new THREE.MeshBasicMaterial({ map: tintedSwirl(p.color), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    disc.position.y = 1.2; disc.name = 'game-portal-swirl'; g.add(disc); swirls.push(disc);
    // A glowing circle on the ground shows the walk-in area.
    const pad = new THREE.Mesh(new THREE.RingGeometry(p.radius - 0.12, p.radius, 32), new THREE.MeshBasicMaterial({ color: p.color, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
    pad.rotation.x = -Math.PI / 2; pad.position.y = 0.04; g.add(pad);
    const post = signpost(p.name); post.position.set(1.7, 0, 0.9); post.name = 'game-portal-sign-' + p.id; g.add(post);
    parent.add(g);
    markers.push({ p, g });
    return g;
  }
  const built = new Set<string>();
  function buildFor(region: RegionId) {
    for (const p of list) {
      if (p.region !== region || built.has(p.id)) continue;
      if (region === 'town') buildMarker(p, d.world.scene, d.world.heightAt(p.at[0], p.at[1]));
      else { const g = d.regions.groups.get(region); if (!g) continue; buildMarker(p, g, 0); }
      built.add(p.id);
    }
  }
  buildFor('town');
  /** The portal's centre in world space. */
  const centre = (p: GamePortal) => {
    const o = p.region === 'town' ? null : REGIONS[p.region].origin;
    return new THREE.Vector3(p.at[0] + (o ? o.x : 0), o ? o.y : d.world.heightAt(p.at[0], p.at[1]), p.at[1] + (o ? o.z : 0));
  };
  // A heads-up in the console (not an error) if a portal's spot already has something you can use on it.
  for (const { p, g } of markers) {
    const near = d.interactables.find((i) => i.obj.getWorldPosition(new THREE.Vector3()).setY(0).distanceTo(g.position.clone().setY(0)) < p.radius + 1.5);
    if (near) console.warn(`[game portals] ${p.id} stands next to "${near.verb()}"; move it in src/world/gamePortals.ts`);
  }

  // ---- the prompt
  const el = document.createElement('div');
  el.id = 'gamePortalConfirm'; el.className = 'screen hidden'; el.style.zIndex = '46';
  el.innerHTML = `<div class="card narrow" role="dialog" aria-labelledby="gpName">
    <div class="eyebrow">Game portal</div>
    <h1 id="gpName"></h1>
    <p id="gpBlurb"></p>
    <p id="gpParty" class="fine hidden">You are in a party: leaving takes you out of it.</p>
    <p class="fine">Your bag, the hour and this spot are saved first. Continue brings you back here.</p>
    <button id="gpGo" class="primary">Go</button>
    <button id="gpStay" class="secondary">Stay in Artheria</button>
  </div>`;
  document.body.appendChild(el);
  const $ = (id: string) => el.querySelector('#' + id) as HTMLElement;
  let open: GamePortal | null = null;
  let armed = new Set<string>();   // a portal asks again only after you have stepped out of its circle
  let lastRegion: RegionId | null = null;

  function ask(p: GamePortal) {
    open = p;
    $('gpName').textContent = `Leave for ${p.name}?`;
    $('gpBlurb').textContent = p.blurb;
    $('gpParty').classList.toggle('hidden', !d.inParty());
    $('gpGo').textContent = `Go to ${p.name}`;
    d.enterForge();
    el.classList.remove('hidden');
    ($('gpGo') as HTMLButtonElement).focus();
  }
  function stay() {
    const p = open; if (!p) return;
    open = null;
    el.classList.add('hidden');
    // Step back out of the ring, the way you came in (away from its centre).
    const c = centre(p), cx = c.x, cz = c.z, pos = d.player.pos;
    let dx = pos.x - cx, dz = pos.z - cz; const L = Math.hypot(dx, dz);
    if (L < 1e-3) { dx = Math.sin(p.yaw); dz = Math.cos(p.yaw); } else { dx /= L; dz /= L; }   // dead centre: out the front
    const x = cx + dx * (p.radius + 1), z = cz + dz * (p.radius + 1);
    d.player.spawn(new THREE.Vector3(x, p.region === 'town' ? d.world.heightAt(x, z) : c.y, z), Math.atan2(dx, dz));
    d.leaveForge();
  }
  function go() {
    const p = open; if (!p) return;
    d.snapshot(true);
    const url = portalUrl(p, location.href);
    open = null;
    el.classList.add('hidden');
    // A cancelable 'gameportal:leave' event goes out first (the e2e suite cancels it to stay on the page).
    const ev = new CustomEvent('gameportal:leave', { detail: { id: p.id, url }, cancelable: true });
    if (!window.dispatchEvent(ev)) { d.leaveForge(); return; }
    d.navigate(url);
  }
  $('gpGo').addEventListener('click', go);
  $('gpStay').addEventListener('click', stay);

  // ---- coming home: ?arrive=<id> from the other game. Say hello once you are in the world, and tidy the address.
  let home = arrivedFrom(list, location.search);
  if (home) { try { const u = new URL(location.href); u.searchParams.delete('arrive'); history.replaceState(history.state, '', u.toString()); } catch { /* file:// */ } }

  // ---- every frame (main's loop)
  function check() {
    const region = d.regions.current;
    if (region !== lastRegion) { lastRegion = region; armed = new Set(); buildFor(region); }   // fresh arrival: you must step out first
    for (const s of swirls) s.rotation.z = -d.clock() * 0.8;
    if (d.state !== 'play' || d.inDungeon || d.travelling || open || d.gateOpen) return;
    if (home) { d.toast(`Back from ${home.name}. Welcome home to Aralon.`, 3600); home = null; }
    const o = region === 'town' ? null : REGIONS[region].origin;
    const x = d.player.pos.x - (o ? o.x : 0), z = d.player.pos.z - (o ? o.z : 0);
    const p = portalAt(list, region, x, z);
    for (const q of list) if (q !== p) armed.add(q.id);
    if (!p || !armed.has(p.id)) return;
    armed.delete(p.id);
    if (d.player.piloting) { d.toast(`The knight frame is too big for the ${p.name} portal.`, 2600); return; }
    ask(p);
  }
  return { check, close: stay, get isOpen() { return !!open; }, el, markers: markers.map((m) => m.g), portals: list };
}
