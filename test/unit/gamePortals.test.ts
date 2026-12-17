import { describe, expect, it } from 'vitest';
import { GAME_PORTALS, arrivedFrom, portalAt, portalUrl, registryProblems, type GamePortal } from '../../src/world/gamePortals';

const sparrow = GAME_PORTALS.find((p) => p.id === 'iron-sparrow')!;

describe('game portal registry', () => {
  it('is valid: unique ids, https addresses, sane radii, no overlaps', () => {
    expect(registryProblems(GAME_PORTALS)).toEqual([]);
  });
  it('has Iron Sparrow in Aralon, pointing at its live site', () => {
    expect(sparrow.region).toBe('town');
    expect(sparrow.url).toBe('https://greiye.github.io/IronSparrow-DroneGame/');
  });
  it('flags bad entries', () => {
    const bad: GamePortal[] = [
      { ...sparrow, id: 'Bad Id', url: 'http://example.com/' },
      { ...sparrow, id: 'twin', radius: 10 },
      { ...sparrow, id: 'twin' },
    ];
    const out = registryProblems(bad).join('\n');
    expect(out).toMatch(/Bad Id: id must be/);
    expect(out).toMatch(/must be https/);
    expect(out).toMatch(/twin: radius/);
    expect(out).toMatch(/twin: duplicate id/);
    expect(out).toMatch(/overlap/);
  });
});

describe('portalAt', () => {
  const [x, z] = sparrow.at;
  it('finds the portal inside its circle, only on its own map', () => {
    expect(portalAt(GAME_PORTALS, 'town', x, z)?.id).toBe('iron-sparrow');
    expect(portalAt(GAME_PORTALS, 'town', x + sparrow.radius * 0.9, z)?.id).toBe('iron-sparrow');
    expect(portalAt(GAME_PORTALS, 'town', x + sparrow.radius + 0.1, z)).toBeNull();
    expect(portalAt(GAME_PORTALS, 'beach', x, z)).toBeNull();
  });
  it('the spawn point is not inside any portal', () => {
    expect(portalAt(GAME_PORTALS, 'town', 0, 8.5)).toBeNull();
  });
});

describe('portalUrl and arrivedFrom', () => {
  it('sends the hub address back with ?arrive=<id>, keeping other query keys', () => {
    const url = new URL(portalUrl(sparrow, 'https://greiye.github.io/Artheria.ES.3D.Lore.Game/?dm=1&arrive=old#x'));
    expect(url.origin + url.pathname).toBe('https://greiye.github.io/IronSparrow-DroneGame/');
    expect(url.searchParams.get('from')).toBe('artheria');
    const back = new URL(url.searchParams.get('return')!);
    expect(back.pathname).toBe('/Artheria.ES.3D.Lore.Game/');
    expect(back.searchParams.get('dm')).toBe('1');
    expect(back.searchParams.getAll('arrive')).toEqual(['iron-sparrow']);
    expect(back.hash).toBe('');
    expect(arrivedFrom(GAME_PORTALS, back.search)?.id).toBe('iron-sparrow');
  });
  it('ignores unknown or missing arrivals', () => {
    expect(arrivedFrom(GAME_PORTALS, '?arrive=nope')).toBeNull();
    expect(arrivedFrom(GAME_PORTALS, '')).toBeNull();
  });
});
