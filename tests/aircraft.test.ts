import { describe, expect, test } from 'vitest';
import { angleDiff, distance } from '../src/core/geo.ts';
import { targetIas } from '../src/core/aircraft.ts';
import { trueAirspeed } from '../src/core/performance.ts';
import { fly, makeAircraft } from './helpers.ts';

describe('virages', () => {
  test('rejoint le cap demandé sans le dépasser', () => {
    const ac = makeAircraft({ nav: { mode: 'heading', heading: 180, turn: null } });
    let overshoot = 0;
    const t = fly(ac, 120, (a) => {
      overshoot = Math.max(overshoot, angleDiff(180, a.heading));
      return a.heading === 180 && a.turnRate === 0;
    });
    expect(overshoot).toBeLessThan(1);
    // 90° à un peu moins de 3°/s, avec la mise en virage.
    expect(t).toBeGreaterThan(30);
    expect(t).toBeLessThan(55);
  });

  test('respecte un sens de virage imposé, même par le plus long chemin', () => {
    const ac = makeAircraft({ heading: 90, nav: { mode: 'heading', heading: 120, turn: 'left' } });
    fly(ac, 20);
    expect(angleDiff(90, ac.heading)).toBeLessThan(-20);
    fly(ac, 200);
    expect(ac.heading).toBeCloseTo(120, 5);
  });
});

describe('plan vertical et vitesse', () => {
  test('descend et se stabilise exactement au niveau autorisé', () => {
    const ac = makeAircraft({ clearedAltitude: 4000 });
    let lowest = Infinity;
    const t = fly(ac, 600, (a) => {
      lowest = Math.min(lowest, a.altitude);
      return a.altitude === 4000 && a.verticalSpeed === 0;
    });
    expect(lowest).toBeGreaterThan(3980);
    expect(t).toBeGreaterThan(120);
    expect(t).toBeLessThan(240);
  });

  test('monte et se stabilise', () => {
    const ac = makeAircraft({ clearedAltitude: 12000 });
    fly(ac, 400);
    expect(ac.altitude).toBe(12000);
    expect(ac.verticalSpeed).toBe(0);
  });

  test('ralentit moins vite en descente qu’en palier', () => {
    const level = makeAircraft({ ias: 250, clearedIas: 200 });
    const descending = makeAircraft({ ias: 250, clearedIas: 200, clearedAltitude: 3000 });
    const done = (a: typeof level) => a.ias <= 200;
    expect(fly(descending, 600, done)).toBeGreaterThan(1.3 * fly(level, 600, done));
  });

  test('250 kt au plus sous le niveau 100', () => {
    const ac = makeAircraft({ altitude: 14000, clearedAltitude: 7000, ias: 290, clearedIas: null });
    fly(ac, 600, (a) => a.altitude < 9000);
    expect(ac.ias).toBeLessThanOrEqual(255);
    expect(targetIas(ac)).toBe(250);
  });

  test('la vitesse vraie augmente avec l’altitude', () => {
    expect(trueAirspeed(250, 0)).toBeCloseTo(250, 5);
    expect(trueAirspeed(250, 10000)).toBeGreaterThan(285);
    expect(trueAirspeed(250, 10000)).toBeLessThan(295);
  });
});

describe('navigation', () => {
  test('suit les points dans l’ordre puis attend sur le dernier', () => {
    const route = [
      { fix: 'AAA', pos: { x: 10, y: 0 } },
      { fix: 'BBB', pos: { x: 10, y: -10 } },
    ];
    const ac = makeAircraft({ nav: { mode: 'route' }, route: [...route] });
    let nearA = Infinity;
    fly(ac, 900, (a) => {
      nearA = Math.min(nearA, distance(a.pos, route[0]!.pos));
      return a.nav.mode === 'hold';
    });
    expect(nearA).toBeLessThan(1.5);
    expect(ac.nav).toMatchObject({ mode: 'hold', fix: 'BBB' });
    expect(distance(ac.pos, route[1]!.pos)).toBeLessThan(0.5);
  });

  test('l’attente reste autour du point et y repasse', () => {
    const fix = { x: 5, y: 0 };
    const ac = makeAircraft({ nav: { mode: 'hold', fix: 'AAA', pos: fix, inbound: 90, phase: 'entry', timer: 0 } });
    let farthest = 0;
    let passes = 0;
    let inside = false;
    fly(ac, 3600, (a) => {
      const d = distance(a.pos, fix);
      farthest = Math.max(farthest, d);
      if (d < 0.5 && !inside) passes++;
      inside = d < 0.5;
      return false;
    });
    expect(farthest).toBeLessThan(9);
    // Un tour dure environ quatre minutes : quinze passages par heure.
    expect(passes).toBeGreaterThanOrEqual(12);
    expect(passes).toBeLessThanOrEqual(17);
  });

  test.each([0, 45, 90, 135, 180, 225, 270, 315])('atteint un point très proche, cap initial %i°', (heading) => {
    const target = { x: 0.8, y: 0.6 };
    const ac = makeAircraft({ heading, ias: 250, clearedIas: 250, nav: { mode: 'route' }, route: [{ fix: 'AAA', pos: target }] });
    expect(fly(ac, 600, (a) => a.nav.mode === 'hold')).toBeLessThan(300);
  });
});
