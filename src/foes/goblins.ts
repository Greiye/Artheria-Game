import * as THREE from 'three';
import { FigureAnim } from '../anim/procedural';
import { Lean, LEAN, NO_LEAN, leanTarget } from '../lean';
import type { Collider } from '../world/index';
import type { FigureRig } from '../world/figure';
import type { Variant } from '../traits/roll';
import { buildGoblin, goblinStats, damageRoll, RARITY_COLOUR, type GoblinStats } from '../traits/goblin';
import { steer, type Nav, type Pt, type Walker } from './nav';

// Real-time goblins (docs/trait-roll-tables.md §5, Mike: both combat modes). Each rolled goblin gets a small state
// machine picked by its behaviour row: rushers charge, skirmishers hit and back off, cowards flee and call the others,
// thieves grab bolts and run, ambushers wait crouched, archers keep their distance, trappers set snares, pack leaders
// shout (+1 damage nearby while they live), mimics dodge while you aim. Bolts hurt them; their loot uses the economy.
export const MAX_FOES = 6;
const HURT = new THREE.Color('#FF3020');
const SIGHT = 13, ALERT_RADIUS = 10, SEP = 0.55;
/** Mike 2026-12-16, smarter goblins: walls muffle sound (a noise behind one carries this much less far), how long a
 *  goblin hunts for something it heard, how long a sighting stays fresh for the pack, and how often the pack re-plans. */
const MUFFLE = 1.6, SEARCH_S = 7, SEEN_S = 6, TACTICS_S = 0.5;

export interface FoeWorld {
  /** Can a goblin stand at (x, z)? */
  walkable(x: number, z: number): boolean;
  /** The player's feet, and whether they're aiming the crossbow. */
  player: THREE.Vector3;
  aiming(): boolean;
  /** A goblin hurt the player. `slow` is seconds of slow, if any. */
  hurt(dmg: number, by: Foe, slow: number, from?: THREE.Vector3 | null): void;   // `from`: where the blow came from (null: from below, unblockable)
  /** A thief grabs what it can; returns how many bolts it took. */
  steal(by: Foe): number;
  /** A goblin fell: pay out its loot. */
  loot(by: Foe, crowns: number, bolts: number): void;
  say(text: string): void;
  /** B42: what blocks a view (the same colliders the player leans on). */
  colliders?: Collider[];
  /** Mike 2026-11-05, deeper floors: a thief takes a carried book first (its title, or null); you get it back from the body. */
  stealBook?(by: Foe): string | null;
  recover?(by: Foe, book: string): void;
  /** F2: a goblin carrying a fallen hero's gear fell; you win it back. */
  reclaim?(by: Foe, item: string): void;
  /** A blow puts your torch out. */
  douse?(): void;
  /** A shaman's hex: the dark closes in, or your legs go heavy. */
  hex?(kind: 'dark' | 'slow', by: Foe): void;
  /** Round D4 (leader): a goblin's blow landed on a friend on this floor. */
  hurtFriend?(id: string, dmg: number, by: Foe): void;
  /** Pathfinding over this floor (src/foes/nav.ts); without it goblins walk straight at you and slide on walls. */
  nav?(): Nav | null;
  /** How far the player's footsteps carry right now, in metres (0 standing still; sneaking is quiet). */
  noise?(): number;
  /** Sneaking: harder to spot, as well as to hear. */
  sneaking?(): boolean;
}
/** Mike 2026-11-05: what a goblin does on the deeper floors, beyond its rolled behaviour (see src/delve/descent.ts). */
export type Role = 'none' | 'slinger' | 'guard' | 'dropper' | 'shaman' | 'captain' | 'keeper' | 'guardian';
const ROLE_TITLE: Record<Role, string> = { none: '', slinger: 'Slinger', guard: 'Pot-lid Guard', dropper: 'Shelf-lurker', shaman: 'Shaman', captain: 'Captain', keeper: 'Hoard-keeper', guardian: 'Guardian' };

// 'search': heard something and went to look (not alerted yet). Added last so snapshot indices stay the same.
type State = 'idle' | 'hidden' | 'chase' | 'back' | 'flee' | 'dead' | 'search';
const STATES: State[] = ['idle', 'hidden', 'chase', 'back', 'flee', 'dead', 'search'];
/** How far your footsteps carry (m): sneaking is near silent, a sprint is heard across a room. */
export function footsteps(sneaking: boolean, speed: number): number {
  if (speed < 0.3) return sneaking ? 0 : 1;
  if (sneaking) return 1.5;
  return speed <= 2.7 ? 4 : speed <= 5.3 ? 7 : 10;
}

/** Its place in the pack's plan: pin you down, come round your side, hang back until you're busy, or shoot. */
export type Tactic = 'press' | 'flank' | 'hang' | 'none';
export interface Foe {
  v: Variant; st: GoblinStats; root: THREE.Group; anim: FigureAnim;
  hp: number; state: State; t: number; cd: number; windup: number; alerted: boolean;
  stolen: number; caught: number; traps: number; called: boolean; dodge: number; deadT: number; tag: THREE.Sprite; speedNow: number;
  /** v0.08 sword: seconds left of the red hit flash, and the goblin's own body materials to tint. */
  /** B42: leaning out past a wall edge to shoot. */
  lean: Lean;
  hurtT: number; mats: { m: THREE.MeshBasicMaterial | THREE.MeshLambertMaterial; base: THREE.Color }[];
  /** Deeper floors: its role, which side it flanks from, a carried-off book, the drop from above, a shaman's clock, a captain's second blow. */
  role: Role; flank: number; book: string | null; dropT: number; spell: number; combo: boolean;
  /** F1 frost bolts: seconds left at half speed. */
  chillT: number;
  /** F2: a fallen hero's gear it picked up (item id), and the extra hurt it does with it. */
  gear: string | null; gearDmg: number;
  /** Round D3: where the floor's leader has it (a follower only), its hp as last agreed, and seconds a hit claim is in flight. */
  net?: { x: number; z: number; yaw: number; speed: number }; netHp?: number; claimT?: number;
  /** Smarter goblins: its route, what it heard and for how long it hunts for it, how sharp its ears are (traits),
   *  whom it's after, and its place in the pack's plan (with its side, for a flanker). */
  walk: Walker; heard: Pt | null; searchT: number; ears: number; tgt: string; tac: Tactic; slot: number;
}
interface Shot { mesh: THREE.Mesh; vel: THREE.Vector3; dmg: number; by: Foe; bomb: boolean; fuse: number; landed: boolean }
interface Snare { mesh: THREE.Mesh; die: string; by: Foe }

const SHOT_GEO = new THREE.SphereGeometry(0.05, 5, 4), SHOT_MAT = new THREE.MeshBasicMaterial({ color: 0x8A8478 });
const ARROW_GEO = new THREE.BoxGeometry(0.02, 0.02, 0.45), ARROW_MAT = new THREE.MeshBasicMaterial({ color: 0xC8B898 });
const BOMB_GEO = new THREE.SphereGeometry(0.11, 7, 5), BOMB_MAT = new THREE.MeshBasicMaterial({ color: 0x2E2A26 });
const SNARE_GEO = new THREE.TorusGeometry(0.32, 0.03, 4, 10).rotateX(Math.PI / 2), SNARE_MAT = new THREE.MeshBasicMaterial({ color: 0x5A4A36 });
const BLAST_MAT = new THREE.MeshBasicMaterial({ color: 0xFFB040, transparent: true, opacity: 0.7, depthWrite: false });

const b0 = (f: Foe) => f.st.behaviour;
/** How far it hears, as a multiple of the noise (traits drive it: lurkers and cowards listen hardest, a big brute in
 *  a pot hears least), with a little jitter so two of a kind differ. */
function earsOf(st: GoblinStats, seed: number): number {
  const b = st.behaviour, k = b === 'ambusher' ? 1.35 : b === 'coward' ? 1.25 : b === 'thief' ? 1.15 : b === 'rusher' ? 0.9 : 1;
  return k * (st.height > 1.1 ? 0.9 : 1) * (0.92 + ((seed >>> 5) % 17) / 100);
}
function nameTag(f: Foe): THREE.Sprite {
  const c = document.createElement('canvas'); c.width = 384; c.height = 64;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true }));
  s.scale.set(1.5, 0.25, 1); s.renderOrder = 5; s.name = 'foe-tag';
  s.raycast = () => {};
  return s;
}
function drawTag(f: Foe) {
  const mat = f.tag.material as THREE.SpriteMaterial, tex = mat.map as THREE.CanvasTexture, c = tex.image as HTMLCanvasElement, g = c.getContext('2d')!;
  g.clearRect(0, 0, c.width, c.height);
  g.font = 'bold 28px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const X = c.width / 2, fit = Math.min(1, (c.width - 12) / g.measureText(f.v.display).width);
  g.save(); g.translate(X, 22); g.scale(fit, 1);
  g.lineWidth = 5; g.strokeStyle = 'rgba(0,0,0,.75)'; g.strokeText(f.v.display, 0, 0);
  g.fillStyle = RARITY_COLOUR[f.v.rarity]; g.fillText(f.v.display, 0, 0);
  g.restore();
  const w = 120, x0 = X - w / 2, k = Math.max(0, f.hp) / f.st.hp;
  g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(x0 - 2, 44, w + 4, 10);
  g.fillStyle = '#C0503A'; g.fillRect(x0, 46, w * k, 6);
  tex.needsUpdate = true;
}

export class Goblins {
  readonly group = new THREE.Group();
  readonly list: Foe[] = [];
  private shots: Shot[] = [];
  private snares: Snare[] = [];
  private blasts: { mesh: THREE.Mesh; t: number }[] = [];
  private tmp = new THREE.Vector3();
  /** Mike 2026-11-05: the floor you're on (0: not a descent) and what it sets: the band of tricks, extra health and damage. */
  floor = 0; band = 0; hpMul = 1; dmgBonus = 0;
  /** Round D3: a friend on this floor leads (runs the goblins); here they only follow the leader's snapshots. */
  puppet = false;
  /** Round D4 (leader): friends on this floor. A goblin goes for whoever is nearest, you or them. */
  friends: { id: string; pos: THREE.Vector3 }[] = [];
  private target(f: Foe, P: THREE.Vector3): { pos: THREE.Vector3; id: string | null } {
    const p = f.root.position;
    let best: { pos: THREE.Vector3; id: string | null } = { pos: P, id: null }, bd = Math.hypot(P.x - p.x, P.z - p.z);
    for (const o of this.friends) { const d = Math.hypot(o.pos.x - p.x, o.pos.z - p.z); if (d < bd - 0.5) { best = o; bd = d; } }
    return best;
  }
  /** Round D3 (leader): every goblin as [x, z, yaw, hp, state, speed], in spawn order. */
  snapshot(): number[] {
    const r = (n: number, k = 100) => Math.round(n * k) / k;
    const out: number[] = [];
    for (const f of this.list) out.push(r(f.root.position.x), r(f.root.position.z), r(f.root.rotation.y), r(f.hp), STATES.indexOf(f.state), r(f.speedNow, 10));
    return out;
  }
  /** Round D3 (follower): take the leader's snapshot. False if it doesn't fit this floor's goblins. */
  applySnapshot(a: unknown): boolean {
    if (!Array.isArray(a) || a.length !== this.list.length * 6 || !a.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
    this.list.forEach((f, i) => {
      const [x, z, yaw, hp, si, speed] = (a as number[]).slice(i * 6, i * 6 + 6);
      if (f.state === 'dead') return;
      f.net = { x, z, yaw, speed: Math.max(0, Math.min(20, speed)) };
      const st = STATES[si | 0] ?? 'idle';
      if (st === 'dead') { f.hp = 0; f.netHp = 0; this.kill(f); return; }
      const was = f.hp;
      // Hits landed here but not yet claimed stay landed; a claim still on its way isn't healed back by an older snapshot.
      const unclaimed = f.netHp !== undefined ? Math.max(0, f.netHp - f.hp) : 0;
      const agreed = (f.claimT ?? 0) > 0 && f.netHp !== undefined ? Math.min(f.netHp, hp) : hp;
      f.netHp = agreed; f.hp = agreed - unclaimed;
      f.state = st; f.alerted = st !== 'idle' && st !== 'hidden' && st !== 'search';
      if (f.hp !== was) drawTag(f);
    });
    return true;
  }
  /** Round D3 (follower): hits landed here since the last snapshot, as [index, damage] pairs for the leader. */
  claims(): number[][] {
    const out: number[][] = [];
    this.list.forEach((f, i) => {
      if (f.netHp === undefined) { f.netHp = f.hp; return; }   // first look: what it has now is agreed
      const agreed = f.netHp;
      if (f.hp < agreed - 1e-3) { out.push([i, Math.round((agreed - f.hp) * 100) / 100]); f.netHp = f.hp; f.claimT = 1; }
    });
    return out;
  }
  /** Round D3 (leader): a friend's hit claim. */
  claim(i: number, dmg: number) {
    const f = this.list[i | 0];
    if (!f || !(dmg > 0)) return;
    this.wound(f, Math.min(50, dmg));
  }
  /** Round D3 (follower): glide to where the leader has it and walk the same speed. */
  private follow(f: Foe, dt: number) {
    const P = this.w.player, p = f.root.position;
    f.claimT = Math.max(0, (f.claimT ?? 0) - dt);
    const n = f.net;
    if (n) {
      const k = 1 - Math.exp(-12 * dt);
      if (Math.hypot(n.x - p.x, n.z - p.z) > 6) { p.x = n.x; p.z = n.z; }
      else { p.x += (n.x - p.x) * k; p.z += (n.z - p.z) * k; }
      let dy = n.yaw - f.root.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      f.root.rotation.y += dy * k;
    }
    f.speedNow = n?.speed ?? 0;
    f.anim.update(dt, { speed: f.speedNow, pose: f.state === 'hidden' ? 'kneel' : null });
    const d = Math.hypot(P.x - p.x, P.z - p.z);
    f.tag.visible = (f.state !== 'hidden' || this.reveal) && d < (this.reveal ? 16 : 11);
  }
  /** F1 the seeing flame: nothing hides (lurkers show, mimics can't slip your aim). */
  reveal = false;
  /** F1 quick feet's curse: thieves always go for your books. */
  booksFirst = false;
  /** F1 frost bolts: slow `f` for `s` seconds. */
  chill(f: Foe, s: number) { if (f.state !== 'dead') f.chillT = Math.max(f.chillT, s); }
  /** F1 thorns: a direct wound (no pot lid). */
  wound(f: Foe, dmg: number) {
    if (f.state === 'dead') return;
    f.hp -= dmg; f.hurtT = 0.18; drawTag(f); this.alert(f);
    if (f.hp <= 0) this.kill(f);
  }
  /** F2: hand `f` a fallen hero's gear, and it uses it: blades and maces hit harder, a crossbow or sling shoots, a
   *  shield or buckler turns blows. `label` names it on the goblin's tag ("Rot-tooth, with Ana's mace"). */
  arm(f: Foe, item: string, label: string) {
    f.gear = item;
    if (['sword', 'dagger', 'mace', 'spear'].includes(item)) { f.gearDmg = item === 'dagger' ? 1 : 2; if (item === 'spear') f.st.reach = Math.max(f.st.reach, 1.6); }
    else if (item === 'crossbow' || item === 'sling') { f.st.range = Math.max(f.st.range, item === 'crossbow' ? 11 : 8); f.st.shot = Math.max(f.st.shot, 13); f.st.cooldown = Math.min(f.st.cooldown || 3, 2.4); f.st.weapon = item === 'crossbow' ? 'bow' : 'sling'; f.gearDmg = 1; }
    else if (item === 'shield' || item === 'buckler') { f.st.block = true; if (item === 'shield') f.st.armour += 1; }
    f.v = { ...f.v, display: `${f.v.display}, with ${label}` }; f.root.name = 'goblin:' + f.v.display; drawTag(f);
  }
  /** Every chance roll the goblins make (pot lids, aim, damage dice, a doused torch). The game leaves it as
   *  Math.random; the seeded replays (test/replay) hand in a seeded one so a fight plays out the same every time. */
  rng: () => number = Math.random;
  /** Band 5: what the player has been hitting them with this run. */
  habits = { sword: 0, bolt: 0 };
  /** Seconds the player has been moving; the mimic copies a dodge. */
  constructor(scene: THREE.Scene, private w: FoeWorld) { this.group.name = 'goblins'; scene.add(this.group); }

  /** A deterministic role for a goblin on this floor (keepers are asked for by name). */
  private roleFor(v: Variant, st: GoblinStats): Role {
    if (this.band <= 0) return 'none';
    const r = ((v.seed * 2654435761) >>> 0) / 2 ** 32, B = this.band, swordy = this.habits.sword > this.habits.bolt * 2 + 4;
    const shamans = this.list.filter((f) => f.role === 'shaman' && f.state !== 'dead').length;
    if (B >= 5 && st.leader) return 'captain';
    if (B >= 4 && shamans < (B >= 5 ? 2 : 1) && r > 0.78) return 'shaman';
    if (B >= 3 && r < 0.16) return 'dropper';
    if (B >= 2 && st.range <= 0 && r < 0.36) return 'slinger';
    if (B >= 2 && r < (swordy && B >= 5 ? 0.7 : 0.52)) return 'guard';
    return 'none';
  }

  get alive() { return this.list.filter((f) => f.state !== 'dead'); }

  /** The most at once (deeper floors allow more). */
  maxFoes = MAX_FOES;
  spawn(v: Variant, at: THREE.Vector3, yaw = 0, force = false, want?: Role, name?: string): Foe | null {
    if (this.alive.length >= this.maxFoes && !force) return null;
    const root = buildGoblin(v), st = goblinStats(v);
    const role = want ?? this.roleFor(v, st);
    // Deeper floors: tougher, and each role changes the kit.
    st.hp = Math.max(2, Math.round(st.hp * this.hpMul * (role === 'captain' ? 1.6 : role === 'keeper' ? 2.2 : role === 'guardian' ? 2.4 : 1)));
    if (role === 'slinger') { st.range = 8; st.shot = 13; st.cooldown = 2.1; st.weapon = 'sling'; }
    if (role === 'guard') st.block = true;
    if (role === 'keeper') { st.armour += 1; st.block = true; st.leader = true; }
    if (role === 'captain') st.leader = true;
    if (role === 'guardian') { st.armour += 1; st.block = true; st.leader = true; st.height *= 1.35; root.scale.setScalar(1.35); }
    if (this.band >= 5 && this.habits.bolt > this.habits.sword * 2 + 4 && st.behaviour !== 'thief' && ((v.seed >>> 3) & 3) === 0) st.behaviour = 'mimic';   // they learned to dodge your bolts
    if (name) v = { ...v, display: name };
    else if (role !== 'none') v = { ...v, display: `${v.display}, ${ROLE_TITLE[role]}` };
    root.position.copy(at); root.rotation.y = yaw; root.name = 'goblin:' + v.display;
    const f: Foe = { v, st, root, anim: new FigureAnim(root.userData.rig as FigureRig), lean: new Lean(), hp: st.hp, state: st.behaviour === 'ambusher' ? 'hidden' : 'idle', t: 0, cd: 1, windup: 0,
      alerted: false, stolen: 0, caught: 0, traps: st.trap ? (this.band >= 1 ? 3 : 2) : 0, called: false, dodge: 0, deadT: 0, tag: null!, speedNow: 0, hurtT: 0, mats: [],
      role, flank: this.band >= 1 ? ((v.seed & 1) ? 0.75 : -0.75) : 0, book: null, dropT: 0, spell: 3, combo: false, chillT: 0, gear: null, gearDmg: 0,
      walk: {}, heard: null, searchT: 0, ears: earsOf(st, v.seed), tgt: 'you', tac: 'none', slot: 0 };
    if (role === 'dropper') f.state = 'hidden';
    // Its own copy of the body materials, so one goblin can flash red without the others.
    const rig = root.userData.rig as FigureRig | undefined;
    if (rig?.mesh) {
      const own = (m: THREE.Material) => { const c = m.clone() as THREE.MeshLambertMaterial; if ('color' in c && c.color) f.mats.push({ m: c, base: c.color.clone() }); return c; };
      rig.mesh.material = Array.isArray(rig.mesh.material) ? rig.mesh.material.map(own) : own(rig.mesh.material);
    }
    f.tag = nameTag(f); drawTag(f);
    f.tag.position.y = st.height * 1.18 + 0.15; root.add(f.tag);
    root.userData.foe = f;
    this.group.add(root);
    this.list.push(f);
    return f;
  }
  clear() {
    for (const f of this.list) this.group.remove(f.root);
    for (const s of this.shots) this.group.remove(s.mesh);
    for (const s of this.snares) this.group.remove(s.mesh);
    for (const b of this.blasts) this.group.remove(b.mesh);
    this.list.length = 0; this.shots = []; this.snares = []; this.blasts = [];
    this.seen.clear(); this.tacT = 0;
  }

  /** The nearest goblin a segment passes through (bolts): distance along it, or null. */
  hitTest(from: THREE.Vector3, dir: THREE.Vector3, len: number): { foe: Foe; dist: number } | null {
    let best: { foe: Foe; dist: number } | null = null;
    for (const f of this.list) {
      if (f.state === 'dead') continue;
      const p = f.root.position, r = 0.28 * f.st.width * (f.st.height / 0.95), top = f.st.height * 1.15;
      // Closest approach of the segment to the goblin's vertical axis, in the ground plane.
      const ox = from.x - p.x, oz = from.z - p.z, dl = Math.hypot(dir.x, dir.z);
      const t = dl < 1e-6 ? 0 : THREE.MathUtils.clamp(-(ox * dir.x + oz * dir.z) / (dl * dl), 0, len);
      const cx = ox + dir.x * t, cz = oz + dir.z * t, y = from.y + dir.y * t - p.y;
      if (Math.hypot(cx, cz) < r && y > 0 && y < top && (!best || t < best.dist)) best = { foe: f, dist: t };
    }
    return best;
  }

  /** A bolt hit `f` travelling along `dir`. Returns true if it went in (a pot-lid can turn it). */
  shoot(f: Foe, dmg: number, dir: THREE.Vector3): boolean {
    if (f.state === 'dead') return false;
    const fwd = this.tmp.set(Math.sin(f.root.rotation.y), 0, Math.cos(f.root.rotation.y));
    if (f.st.block && fwd.dot(dir) < -0.5 && this.rng() < 0.5) { this.w.say(`${f.v.display} turns the bolt with a pot lid.`); this.alert(f); return false; }
    f.hp -= Math.max(1, dmg * 3 - f.st.armour);
    f.caught++;
    drawTag(f);
    this.alert(f);
    if (f.st.behaviour === 'mimic') f.dodge = 0.8;   // shot at: it ducks aside
    if (f.hp <= 0) this.kill(f);
    return true;
  }

  /** v0.08 sword: a cut from `from` facing `fwd` (unit, flat). Every goblin inside the arc is hurt, staggered and
   *  knocked back. A pot lid can turn a light cut it faces; the heavy third cut goes through. Returns those hit. */
  slash(from: THREE.Vector3, fwd: THREE.Vector3, reach: number, arc: number, dmg: number, heavy: boolean): Foe[] {
    const out: Foe[] = [], cosArc = Math.cos(arc), dir = new THREE.Vector3();
    for (const f of this.list) {
      if (f.state === 'dead') continue;
      const p = f.root.position, dx = p.x - from.x, dz = p.z - from.z, d = Math.hypot(dx, dz);
      const r = 0.28 * f.st.width * (f.st.height / 0.95);
      if (d - r > reach || (d > 0.3 && (dx * fwd.x + dz * fwd.z) / d < cosArc)) continue;
      if (d > 1e-4) dir.set(dx / d, 0, dz / d); else dir.copy(fwd);
      const facing = this.tmp.set(Math.sin(f.root.rotation.y), 0, Math.cos(f.root.rotation.y));
      if (f.st.block && !heavy && facing.dot(dir) < -0.5 && this.rng() < 0.35) { this.w.say(`${f.v.display} catches the blade on a pot lid.`); this.alert(f); f.hurtT = 0.05; continue; }
      f.hp -= Math.max(1, dmg - f.st.armour);
      f.hurtT = 0.18;
      drawTag(f);
      this.alert(f);
      f.windup = 0; f.cd = Math.max(f.cd, heavy ? 0.9 : 0.55);   // staggered: no hitting back straight away
      this.step(f, dir.x, dir.z, heavy ? 0.9 : 0.4, 1);         // knocked back (walls stop it)
      if (f.hp <= 0) this.kill(f);
      out.push(f);
    }
    return out;
  }

  /** B5: a Monk's duel won (the fight mode settles it): down it goes, loot and all. */
  defeat(f: Foe) { if (f.state !== 'dead') { f.hp = 0; this.kill(f); } }

  private kill(f: Foe) {
    f.state = 'dead'; f.deadT = 0; f.tag.visible = false;
    this.w.loot(f, f.st.crowns, f.st.bolts + f.stolen + f.caught);
    if (f.book) { this.w.recover?.(f, f.book); f.book = null; }
    if (f.gear) { this.w.reclaim?.(f, f.gear); f.gear = null; }
    if (f.st.leader) this.w.say(`${f.v.display} falls, and the others lose their nerve.`);
  }

  private alert(f: Foe) {
    if (f.alerted) return;
    this.noise(f.root.position, 6, f);   // it yells: goblins that hear come looking
    if (f.role === 'dropper' && f.state === 'hidden') { f.dropT = 0.45; this.w.say(`${f.v.display} drops from the shelves!`); }
    f.alerted = true; if (f.state === 'hidden' || f.state === 'idle') f.state = 'chase';
    if (f.st.leader) {
      this.w.say(`${f.v.display} shrieks, and the goblins nearby grow bolder.`);
      for (const o of this.alive) if (o !== f && o.root.position.distanceTo(f.root.position) < ALERT_RADIUS) this.alert(o);
    }
  }

  /** The pack's shared memory: where each target (you: 'you', or a friend's id) was last seen, and when. */
  private seen = new Map<string, { x: number; z: number; t: number }>();
  private clock = 0;
  private tacT = 0;
  /** A noise at `at` that carries `radius` metres (a crossbow twang, a sword ringing, a goblin yelling). Goblins that
   *  aren't fighting yet and hear it (walls muffle it) go to look; an ambusher keeps still unless it's close. */
  noise(at: Pt, radius: number, by?: Foe) {
    if (this.puppet) return;
    for (const o of this.list) {
      if (o === by || o.alerted || o.state === 'dead') continue;
      const p = o.root.position, d = Math.hypot(at.x - p.x, at.z - p.z), far = this.los(p, at as THREE.Vector3) ? d : d * MUFFLE;
      if (far > radius * o.ears) continue;
      if (o.state === 'hidden') { if (d < 4) this.alert(o); continue; }
      o.state = 'search'; o.heard = { x: at.x, z: at.z }; o.searchT = SEARCH_S; o.walk.path = null;
    }
  }
  /** Every TACTICS_S: each target's melee pack gets a plan. Rushers, leaders and pot-lid guards pin you down; the
   *  rest come round your sides (from band 1, or with a leader alive to direct them); cowards hang back until
   *  someone else is on you. Ranged goblins, shamans and thieves keep their own ways. */
  private tactics() {
    const packs = new Map<string, Foe[]>();
    for (const f of this.alive) {
      f.tac = 'none';
      if (!f.alerted || f.state !== 'chase' || f.st.range > 0 || f.role === 'shaman' || b0(f) === 'thief') continue;
      (packs.get(f.tgt) ?? packs.set(f.tgt, []).get(f.tgt)!).push(f);
    }
    const led = this.alive.some((o) => o.st.leader && o.alerted);
    for (const [id, pack] of packs) {
      const T = id === 'you' ? this.w.player : this.friends.find((o) => o.id === id)?.pos ?? this.w.player;
      const rank = (f: Foe) => (b0(f) === 'rusher' ? 0 : f.st.leader || f.role === 'guard' ? 1 : b0(f) === 'coward' ? 4 : 2) * 100 + f.root.position.distanceTo(T);
      pack.sort((a, b) => rank(a) - rank(b));
      const pressers = pack.length >= 4 ? 2 : 1;
      let side = 0;
      pack.forEach((f, i) => {
        if (i < pressers) f.tac = 'press';
        else if (b0(f) === 'coward') f.tac = 'hang';
        else if (this.band >= 1 || led) { f.tac = 'flank'; f.slot = side++; }
        else f.tac = 'press';
      });
    }
  }
  /** Where a flanker wants to stand: round your side from the goblin pinning you. While it's still far off it swings
   *  wide (the ring shrinks as it closes), so it comes in on an arc rather than straight down the presser's line. */
  private slotPoint(f: Foe, T: THREE.Vector3): Pt | null {
    const lead = this.alive.find((o) => o.tac === 'press' && o.tgt === f.tgt);
    const from = lead ? lead.root.position : f.root.position;
    const base = Math.atan2(from.x - T.x, from.z - T.z), sgn = f.slot % 2 ? -1 : 1, near = f.st.reach + 0.9;
    const d = Math.hypot(f.root.position.x - T.x, f.root.position.z - T.z), wide = Math.max(near, Math.min(5, d * 0.6));
    for (const ring of wide > near + 0.5 ? [wide, near] : [near]) for (const a of [1.9 + 0.45 * (f.slot >> 1), 1.25]) {
      const ang = base + sgn * a, x = T.x + Math.sin(ang) * ring, z = T.z + Math.cos(ang) * ring;
      if (this.w.walkable(x, z) && (!this.w.nav?.() || this.w.nav!()!.clear(T, { x, z }))) return { x, z };
    }
    return null;
  }

  /** B42: where a goblin's eyes are when it leans (out past the edge, toward the player). */
  private leanedFrom(f: Foe, P: THREE.Vector3): THREE.Vector3 {
    const p = f.root.position, yaw = Math.atan2(P.x - p.x, P.z - p.z) + Math.PI, s = f.lean.side * LEAN.side;
    return new THREE.Vector3(p.x + Math.cos(yaw) * s, p.y, p.z - Math.sin(yaw) * s);
  }
  /** Leaning far enough out that it can see (and so shoot) the player. */
  private peeks(f: Foe, P: THREE.Vector3) { return Math.abs(f.lean.side) > 0.8 && this.los(this.leanedFrom(f, P), P); }
  private los(a: Pt, b: Pt) {
    const d = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(d / 0.5);
    for (let i = 1; i < n; i++) { const k = i / n; if (!this.w.walkable(a.x + (b.x - a.x) * k, a.z + (b.z - a.z) * k)) return false; }
    return true;
  }

  // Move toward a direction (sliding along walls). Returns the distance moved.
  private step(f: Foe, dx: number, dz: number, speed: number, dt: number) {
    const l = Math.hypot(dx, dz);
    if (l < 1e-4) return 0;
    const p = f.root.position, s = speed * dt;
    const nx = p.x + (dx / l) * s, nz = p.z + (dz / l) * s;
    if (this.w.walkable(nx, nz)) p.set(nx, 0, nz);
    else if (this.w.walkable(nx, p.z)) p.x = nx;
    else if (this.w.walkable(p.x, nz)) p.z = nz;
    else return 0;
    return s;
  }

  private leaderBonus(f: Foe) {
    return this.alive.some((o) => o !== f && o.st.leader && o.root.position.distanceTo(f.root.position) < ALERT_RADIUS) ? 1 : 0;
  }

  /** Standing still (the dev bestiary): breathe, tags always on. */
  idle(dt: number) { for (const f of this.list) { f.anim.update(dt, { speed: 0 }); f.tag.visible = true; } }

  update(dt: number) {
    const P = this.w.player;
    this.clock += dt;
    const nav = this.puppet ? null : this.w.nav?.() ?? null;
    const foot = this.w.noise?.() ?? null, sneaking = this.w.sneaking?.() ?? false;
    if (!this.puppet && (this.tacT -= dt) <= 0) { this.tacT = TACTICS_S; this.tactics(); }
    for (const f of this.list) {
      if (f.mats.length && (f.hurtT > 0 || f.mats[0].m.color.r !== f.mats[0].base.r)) {
        f.hurtT = Math.max(0, f.hurtT - dt);
        const k = Math.min(1, f.hurtT / 0.12);
        for (const { m, base } of f.mats) m.color.copy(base).lerp(HURT, k * 0.7);
      }
      if (f.state === 'dead') {
        f.deadT += dt;
        f.root.rotation.x = Math.max(-Math.PI / 2, -f.deadT * 5);   // topples backwards
        if (f.deadT > 4) { f.root.visible = false; }
        continue;
      }
      if (this.puppet) { this.follow(f, dt); continue; }
      // Round D4: whoever is nearest. Shots, thefts and hexes stay for you (they land on your screen only).
      const tg = this.target(f, P), T = tg.pos, mine = tg.id === null;
      const p = f.root.position, dx = T.x - p.x, dz = T.z - p.z, d = Math.hypot(dx, dz);
      const sees = d < SIGHT && this.los(p, T);
      const b = f.st.behaviour;
      f.tgt = tg.id ?? 'you';
      if (sees && f.alerted) this.seen.set(f.tgt, { x: T.x, z: T.z, t: this.clock });   // tells the pack
      f.cd = Math.max(0, f.cd - dt); f.t += dt; f.dodge = Math.max(0, f.dodge - dt); f.chillT = Math.max(0, f.chillT - dt);
      if (!f.alerted) {
        // Sight: sneaking keeps you hidden until closer. Hearing (only for your own steps; a friend's don't reach
        // this screen): your footsteps carry `foot` metres, less through walls; sharp ears hear further.
        const spot = (SIGHT - 2) * (mine && sneaking ? 0.6 : 1);
        const heardYou = mine && foot !== null && (sees ? d : d * MUFFLE) < foot * f.ears;
        if (f.state === 'hidden') { if (d < (foot === null ? 4 : Math.max(1.5, Math.min(4, foot * f.ears)))) this.alert(f); }
        else if (sees && d < spot) this.alert(f);
        else if (heardYou) { if (f.state !== 'search') f.walk.path = null; f.state = 'search'; f.heard = { x: T.x, z: T.z }; f.searchT = SEARCH_S; }
      }
      // Deeper floors. A lurker falls from the shelf top; a shaman mends the others and hexes you; the wounded mend.
      if (f.role === 'dropper') { if (f.state === 'hidden') p.y = 2.6; else if (f.dropT > 0) { f.dropT -= dt; p.y = Math.max(0, 2.6 * (f.dropT / 0.45) ** 2); if (f.dropT <= 0) p.y = 0; } }
      if (f.role === 'shaman' && f.alerted && (f.spell -= dt) <= 0) {
        f.spell = 5.5;
        let mended = 0;
        for (const o of this.alive) if (o !== f && o.hp < o.st.hp && o.root.position.distanceTo(p) < 7) { o.hp = Math.min(o.st.hp, o.hp + 2); drawTag(o); mended++; }
        if (mine && sees && d < 12) { const k = (f.t | 0) % 2 ? 'dark' : 'slow'; this.w.hex?.(k, f); this.w.say(k === 'dark' ? `${f.v.display} hisses, and the dark closes in.` : `${f.v.display} points at you. Your legs go heavy.`); }
        else if (mended) this.w.say(`${f.v.display} chants, and the goblins' wounds close.`);
      }
      if (this.band >= 2 && f.alerted && f.state === 'back' && d > 4 && b0(f) !== 'coward') f.hp = Math.min(f.st.hp * 0.6, f.hp + dt * 0.5);
      let leanWant = NO_LEAN;
      let mx = 0, mz = 0, sp = f.st.speed * (f.chillT > 0 ? 0.5 : 1), pose: 'kneel' | 'punch' | null = f.state === 'hidden' ? 'kneel' : null, aim = false;
      const ranged = f.st.range > 0;
      if (f.alerted) {
        // Cowards break at half health and call the others; thieves run once they have something.
        if (b === 'coward' && f.hp <= f.st.hp / 2 && f.state !== 'flee') {
          f.state = 'flee';
          if (!f.called) { f.called = true; this.w.say(`${f.v.display} squeals for help!`); for (const o of this.alive) if (o.root.position.distanceTo(p) < 12) this.alert(o); }
        }
        if (this.band >= 2 && b !== 'coward' && f.role !== 'keeper' && f.state === 'chase' && f.hp < f.st.hp * 0.35 && f.hp < f.st.hp * 0.6 - 0.5 && f.t > 2) { f.state = 'back'; f.t = 0; }   // backs off to mend
        if (f.state === 'flee') { mx = -dx; mz = -dz; sp *= 1.1; }
        else if (b === 'mimic' && !this.reveal && (this.w.aiming() || f.dodge > 0)) { mx = -dz; mz = dx; if (Math.sin(f.t * 1.3) < 0) { mx = -mx; mz = -mz; } }   // strafes while you aim
        else if (b === 'trapper' && f.traps > 0 && d < 9 && sees) {
          // Lays a snare on the way to you, then backs off to lure you over it.
          const at = new THREE.Vector3(p.x + dx * 0.45, 0, p.z + dz * 0.45);
          if (this.w.walkable(at.x, at.z)) this.lay(f, at);
          f.traps--; f.state = 'back'; f.t = 0;
        } else if (f.state === 'back') {
          mx = -dx; mz = -dz;
          if (f.t > (b === 'trapper' ? 1.6 : 1.2) || d > 6) { f.state = 'chase'; f.t = 0; }
          else if (b === 'skirmisher') { mx = -dx * 0.4 - dz; mz = -dz * 0.4 + dx; }   // circles while backing off
        } else {
          f.state = 'chase';
          const want = f.role === 'shaman' ? 6 : ranged ? (b === 'archer' ? 10 : f.st.range * 0.7) : f.st.reach * 0.8;
          if (b === 'thief' && mine && d < 1.1 && f.stolen === 0 && !f.book) {
            const book = this.band >= 3 || this.booksFirst ? this.w.stealBook?.(f) ?? null : null;
            if (book) { f.book = book; this.w.say(`${f.v.display} snatches “${book}” and runs! Get it back.`); }
            else {
              f.stolen = this.w.steal(f);
              this.w.say(f.stolen ? `${f.v.display} snatches ${f.stolen} bolt${f.stolen > 1 ? 's' : ''} and runs!` : `${f.v.display} pats your pockets, finds nothing, and runs.`);
            }
            f.state = 'flee';
          } else if (b === 'archer' && d < 8 && sees) { mx = -dx; mz = -dz; }   // backs off to keep its distance (B42: not while hidden at a corner)
          // B42: a shooter at a wall edge with you out of sight holds the corner and leans out to shoot.
          const toYaw = Math.atan2(dx, dz) + Math.PI;   // lean.ts faces along (-sin, -cos)
          const corner = ranged && !sees && d < f.st.range && b !== 'thief' && this.w.colliders
            ? leanTarget(this.w.colliders, p.x, p.z, 0, toYaw, { aiming: true, crouched: false, speed: 0, eye: f.st.height * 0.85, stand: f.st.height * 0.85 }) : NO_LEAN;
          leanWant = corner;
          if (corner.side !== 0) { /* hold the corner */ }
          else if (!sees && d > 0.75) {
            // Out of sight: go where the pack last saw you (then follow the noise), round the walls on a path.
            const last = this.seen.get(f.tgt), fresh = last && this.clock - last.t < SEEN_S && Math.hypot(last.x - p.x, last.z - p.z) > 1;
            const wp = steer(nav, f.walk, p, fresh ? last! : T, dt);
            mx = wp.x - p.x; mz = wp.z - p.z;
          } else if (f.tac === 'flank' && d > f.st.reach + 0.3) {
            // A flanker comes round your side, then steps in once it's there (or you've turned to it).
            const slot = this.slotPoint(f, T), sd = slot ? Math.hypot(slot.x - p.x, slot.z - p.z) : 0;
            if (slot && sd > 0.7 && d > 1.4) { const wp = steer(nav, f.walk, p, slot, dt); mx = wp.x - p.x; mz = wp.z - p.z; sp *= 1.1; }
            else { mx = dx; mz = dz; }
          } else if (f.tac === 'hang' && !this.alive.some((o) => o.tac === 'press' && o.tgt === f.tgt && o.root.position.distanceTo(T) < o.st.reach + 0.6)) {
            // A coward hangs back until someone else is on you, then darts in.
            if (d > 3.6) { mx = dx; mz = dz; } else if (d < 2.8) { mx = -dx; mz = -dz; sp *= 0.7; }
          } else if (d > want && d > 0.75) {
            mx = dx; mz = dz;
            if (f.flank && d > 1.8) { const a = f.flank * Math.min(1, (d - 1.5) / 3), c = Math.cos(a), sn = Math.sin(a); mx = dx * c - dz * sn; mz = dx * sn + dz * c; }   // packs come at you from the sides
          }
          if (f.role === 'shaman' && d < 4.5 && sees) { mx = -dx; mz = -dz; }
          if (ranged) aim = (sees || corner.side !== 0) && d < f.st.range;
          // Attacks.
          if (f.windup > 0) {
            f.windup -= dt; pose = 'punch'; mx = mz = 0;
            if (f.windup <= 0 && d < f.st.reach + 0.6) {
              const dmg = damageRoll(f.st.damage, this.rng) + this.leaderBonus(f) + this.dmgBonus + f.gearDmg;
              if (!mine) this.w.hurtFriend?.(tg.id!, dmg, f);
              else {
                this.w.hurt(dmg, f, f.st.slowOnHit, f.root.position);
                if (this.band >= 3 && this.rng() < 0.18) this.w.douse?.();
              }
              if (f.role === 'captain' && !f.combo) { f.combo = true; f.windup = 0.28; }   // a second blow straight after
              else f.combo = false;
              if (b === 'skirmisher') { f.state = 'back'; f.t = 0; }
            }
          } else if (f.cd <= 0 && (sees || this.peeks(f, T))) {
            if (ranged && d < f.st.range && b !== 'thief') { if (mine) { this.fire(f, d); f.cd = f.st.cooldown; } }
            else if (!ranged && d < f.st.reach + 0.3) { f.windup = 0.35; f.cd = f.st.cooldown; }
          }
        }
      }
      else if (f.state === 'search' && f.heard) {
        // Heard something: walk over to look (slower, wary), look around a while, then settle there.
        f.searchT -= dt;
        const hd = Math.hypot(f.heard.x - p.x, f.heard.z - p.z);
        if (hd > 0.8) { const wp = steer(nav, f.walk, p, f.heard, dt); mx = wp.x - p.x; mz = wp.z - p.z; sp *= 0.6; }
        else f.root.rotation.y += dt * 1.6 * ((f.v.seed & 1) ? 1 : -1);
        if (f.searchT <= 0) { f.state = 'idle'; f.heard = null; f.walk.path = null; }
      }
      // Keep apart from each other.
      for (const o of this.list) {
        if (o === f || o.state === 'dead') continue;
        const ox = p.x - o.root.position.x, oz = p.z - o.root.position.z, od = Math.hypot(ox, oz);
        if (od < SEP && od > 1e-4) { mx += (ox / od) * 2; mz += (oz / od) * 2; }
      }
      const moved = this.step(f, mx, mz, sp, dt);
      f.speedNow = moved / Math.max(dt, 1e-4);
      // Face where it's going, or the player while fighting.
      const face = f.alerted && f.state !== 'flee' && (moved < 1e-3 || f.windup > 0 || aim) ? Math.atan2(dx, dz) : moved > 1e-3 ? Math.atan2(mx, mz) : f.root.rotation.y;
      let dy = face - f.root.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      f.root.rotation.y += dy * Math.min(1, dt * 10);
      f.lean.update(dt, leanWant);
      f.anim.update(dt, { speed: f.speedNow, pose, aiming: aim, lean: f.lean.side });
      f.tag.visible = (f.state !== 'hidden' || this.reveal) && Math.hypot(P.x - p.x, P.z - p.z) < (this.reveal ? 16 : 11);   // how near you are, not its target
    }
    this.updateShots(dt);
    // Snares: step in one and it bites and holds you a moment.
    for (const s of [...this.snares]) {
      if (Math.hypot(P.x - s.mesh.position.x, P.z - s.mesh.position.z) < 0.45) {
        this.w.hurt(damageRoll(s.die, this.rng), s.by, 2, null); this.w.say('A snare snaps shut on your ankle!');
        this.group.remove(s.mesh); this.snares.splice(this.snares.indexOf(s), 1);
      }
    }
    for (const b of [...this.blasts]) { b.t += dt; b.mesh.scale.setScalar(1 + b.t * 4); (b.mesh.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - b.t / 0.35); if (b.t > 0.35) { this.group.remove(b.mesh); this.blasts.splice(this.blasts.indexOf(b), 1); } }
  }

  private lay(f: Foe, at: THREE.Vector3) {
    const m = new THREE.Mesh(SNARE_GEO, SNARE_MAT); m.position.copy(at).setY(0.03); m.name = 'snare'; m.raycast = () => {};
    this.group.add(m); this.snares.push({ mesh: m, die: f.st.trap ?? '1d6', by: f });
  }

  private fire(f: Foe, d: number) {
    const p = f.root.position, P = this.w.player, bomb = f.st.weapon === 'bomb';
    const q = Math.abs(f.lean.side) > 0.05 ? this.leanedFrom(f, P) : p;   // B42: from where it leans
    const from = new THREE.Vector3(q.x, f.st.height * 0.75, q.z);
    const to = new THREE.Vector3(P.x, bomb ? 0 : 1.2, P.z);
    let vel: THREE.Vector3;
    if (bomb) {
      // Lobbed: lands at your feet after ~0.8 s.
      const T = 0.8; vel = new THREE.Vector3((to.x - from.x) / T, (to.y - from.y) / T + 0.5 * 9.8 * T, (to.z - from.z) / T);
    } else {
      const err = 0.05 + Math.max(0, -f.st.aim);   // an eyepatch costs aim
      vel = to.sub(from).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), (this.rng() - 0.5) * 2 * err).multiplyScalar(f.st.shot);
    }
    const mesh = new THREE.Mesh(bomb ? BOMB_GEO : f.st.weapon === 'bow' ? ARROW_GEO : SHOT_GEO, bomb ? BOMB_MAT : f.st.weapon === 'bow' ? ARROW_MAT : SHOT_MAT);
    mesh.position.copy(from); mesh.raycast = () => {}; mesh.name = bomb ? 'bomb' : 'shot';
    this.group.add(mesh);
    this.shots.push({ mesh, vel, dmg: damageRoll(f.st.damage, this.rng) + this.leaderBonus(f) + this.dmgBonus + f.gearDmg, by: f, bomb, fuse: f.st.fuse || 2, landed: false });
    void d;
  }

  private updateShots(dt: number) {
    const P = this.w.player;
    for (const s of [...this.shots]) {
      const m = s.mesh, gone = () => { this.group.remove(m); this.shots.splice(this.shots.indexOf(s), 1); };
      s.fuse -= dt;
      if (s.bomb) {
        if (!s.landed) {
          s.vel.y -= 9.8 * dt; m.position.addScaledVector(s.vel, dt);
          if (m.position.y <= 0.11 || !this.w.walkable(m.position.x, m.position.z)) { m.position.y = 0.11; s.landed = true; s.vel.set(0, 0, 0); }
        }
        if (s.fuse <= 0) {
          const r = s.by.st.blast || 2;
          if (Math.hypot(P.x - m.position.x, P.z - m.position.z) < r) this.w.hurt(s.dmg, s.by, 0, m.position);
          const b = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), BLAST_MAT.clone()); b.position.copy(m.position); b.raycast = () => {};
          this.group.add(b); this.blasts.push({ mesh: b, t: 0 });
          gone();
        }
        continue;
      }
      // Swept: on a slow frame a sling stone moves over a metre a step and would pass straight through you.
      const ox = m.position.x, oz = m.position.z;
      m.position.addScaledVector(s.vel, dt);
      m.lookAt(this.tmp.copy(m.position).add(s.vel));
      const sx = m.position.x - ox, sz = m.position.z - oz, sl = sx * sx + sz * sz;
      const k = sl > 0 ? Math.min(1, Math.max(0, ((P.x - ox) * sx + (P.z - oz) * sz) / sl)) : 1;
      if (Math.hypot(P.x - (ox + sx * k), P.z - (oz + sz * k)) < 0.4 && m.position.y > 0 && m.position.y < 1.8) { this.w.hurt(s.dmg, s.by, 0, m.position.clone().sub(s.vel)); gone(); continue; }
      if (!this.w.walkable(m.position.x, m.position.z) || s.fuse < -2) gone();
    }
  }
}
