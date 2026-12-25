import { describe, expect, test } from 'vitest';
import { angleDiff, bearing, distance, norm360, type Point } from '../src/core/geo.ts';
import { finalIas, type Aircraft } from '../src/core/aircraft.ts';
import { glideAltitude, ilsPoint, ilsPosition, independent, type Ils } from '../src/core/ils.ts';
import { AIRCRAFT_TYPES, type AircraftType } from '../src/core/performance.ts';
import { LEVELS, Simulation } from '../src/core/simulation.ts';
import { altitudeStep } from '../src/core/commands.ts';
import { AIRPORTS } from '../src/data/index.ts';
import { airportOf } from './helpers.ts';

const QUIET = { ...LEVELS[0]!, initial: 1, arrivalsPerHour: 0.001 };

/** Place un seul avion en interception du 26L à Roissy, puis l'autorise à l'approche. */
function onIntercept(over: { along: number; cross: number; angle: number; altitude: number; ias?: number; type?: AircraftType; command?: string; autoTransfer?: boolean }) {
  const sim = new Simulation({ airport: airportOf('LFPG'), configId: 'west', level: QUIET, seed: 5, radioLanguage: 'fr' });
  sim.aids.autoTransfer = over.autoTransfer ?? true;
  const ils = sim.airport.ils.get('26L')!;
  const ac = sim.aircraft[0]!;
  const heading = norm360(ils.course - over.angle);
  const type = over.type ?? AIRCRAFT_TYPES.A320;
  Object.assign(ac, {
    type, heading, pos: ilsPoint(ils, over.along, over.cross), altitude: over.altitude, clearedAltitude: over.altitude,
    ias: Math.min(over.ias ?? 220, type.descentIas), nav: { mode: 'heading', heading, turn: null }, route: [],
  });
  expect(sim.execute(`${ac.callsign} ILS 26L${over.command ?? ''}`)).toMatchObject({ ok: true });
  return { sim, ac, ils };
}

const settle = (sim: Simulation, ac: Aircraft, seconds = 900): void => {
  for (let t = 0; t < seconds && sim.find(ac.callsign) && (ac.armed || ac.nav.mode === 'localizer'); t++) sim.advance(1);
};
const lastRadio = (sim: Simulation): string => sim.radio.at(-1)!.text;

describe('ILS', () => {
  test('le plan de descente passe aux altitudes publiées', () => {
    const check = (icao: string, runway: string, along: number, altitude: number): void =>
      expect(Math.abs(glideAltitude(airportOf(icao).ils.get(runway)!, along) - altitude)).toBeLessThan(110);
    check('LFMN', '04L', 9.2, 3000);
    check('LFBO', '32L', 7.7, 3000);
    check('LFBO', '14L', 7.7, 3000);
    check('LFPG', '26L', 11.4, 4000);
    check('LFPG', '27R', 14.3, 5000);
    check('LFPG', '08R', 8.2, 3000);
    check('LFPG', '09L', 11.2, 4000);
  });

  test('position par rapport à l’axe', () => {
    const ils = airportOf('LFMN').ils.get('04L')!;
    const { along, cross } = ilsPosition(ils, ilsPoint(ils, 12, -2));
    expect(along).toBeCloseTo(12, 6);
    expect(cross).toBeCloseTo(-2, 6);
  });

  test('approches parallèles : indépendantes à Roissy, pas à Toulouse', () => {
    const pair = (icao: string, a: string, b: string): boolean => independent(airportOf(icao).ils.get(a)!, airportOf(icao).ils.get(b)!);
    expect(pair('LFPG', '26L', '27R')).toBe(true);
    expect(pair('LFPG', '08R', '09L')).toBe(true);
    expect(pair('LFBO', '32L', '32R')).toBe(false);
  });

  test.each(Object.values(AIRCRAFT_TYPES))('$id se pose après une interception normale', (type) => {
    for (const command of ['', ' V170', ' V250']) {
      const max = type.descentIas + 20;
      const { sim, ac, ils } = onIntercept({ along: 16, cross: 3, angle: 30, altitude: 4000, type, command: command === ' V250' ? ` V${Math.min(250, max)}` : command });
      let overshoot = 0;
      while (sim.find(ac.callsign) && sim.time < 900) {
        sim.advance(0.5);
        overshoot = Math.max(overshoot, -ilsPosition(ils, ac.pos).cross);
      }
      expect(sim.incidents).toEqual([]);
      expect(sim.landings).toMatchObject([{ callsign: ac.callsign, runway: '26L' }]);
      expect(overshoot).toBeLessThan(0.05);
      expect(Math.abs(ac.altitude - ils.elevation - 50)).toBeLessThan(40);
      expect(ac.ias).toBeCloseTo(finalIas(type), 0);
    }
  });

  test('la vitesse demandée est tenue jusqu’à 5 NM', () => {
    const { sim, ac, ils } = onIntercept({ along: 14, cross: 2, angle: 30, altitude: 3000, command: ' V160' });
    while (ilsPosition(ils, ac.pos).along > 5) sim.advance(1);
    expect(ac.ias).toBeCloseTo(160, 0);
  });

  test('à 45°, l’avion traverse l’axe et demande un cap', () => {
    const { sim, ac } = onIntercept({ along: 16, cross: 3, angle: 45, altitude: 4000 });
    settle(sim, ac);
    expect(ac.nav.mode).toBe('heading');
    expect(lastRadio(sim)).toContain("traversé l'axe piste 26 gauche");
  });

  test.each([
    ['trop haut', { along: 9, cross: 1.5, angle: 30, altitude: 6000 }, 'trop haut'],
    ['trop rapide', { along: 5.5, cross: 0.7, angle: 30, altitude: 2000, ias: 250 }, 'trop rapide'],
    ['jamais transféré', { along: 14, cross: 2, angle: 30, altitude: 3000, autoTransfer: false }, "sans autorisation"],
  ])('remise de gaz : %s', (_, over, reason) => {
    const { sim, ac, ils } = onIntercept(over);
    settle(sim, ac);
    expect(sim.landings).toEqual([]);
    expect(sim.incidents).toMatchObject([{ kind: 'goAround', avoidable: true }]);
    expect(lastRadio(sim)).toContain(reason);
    expect(ac.tower).toBe(false);
    sim.advance(240);
    expect(ac.altitude).toBe(ils.missed.altitude);
    expect(Math.abs(angleDiff(ac.heading, ils.course))).toBeLessThan(1);
    // On peut le reprendre et le poser.
    expect(sim.execute(`${ac.callsign} C360`).ok).toBe(true);
  });

  test('à Nice, la remise de gaz vire à droite vers la mer', () => {
    const sim = new Simulation({ airport: airportOf('LFMN'), configId: '04', level: QUIET, seed: 5 });
    const ils = sim.airport.ils.get('04L')!;
    const ac = sim.aircraft[0]!;
    Object.assign(ac, { pos: ilsPoint(ils, 1), altitude: 800, heading: ils.course, nav: { mode: 'missed', ils }, clearedAltitude: 3000 });
    sim.advance(150);
    expect(Math.abs(angleDiff(ac.heading, 140 + sim.airport.magVar))).toBeLessThan(1);
    expect(sim.incidents).toEqual([]);
  });

  test('piste occupée : le suivant remet les gaz', () => {
    const { sim, ac, ils } = onIntercept({ along: 12, cross: 0, angle: 0, altitude: 3000 });
    const second: Aircraft = { ...ac, callsign: 'EZY99', pos: ilsPoint(ils, 13.4), nav: { ...ac.nav }, route: [] };
    sim.aircraft.push(second);
    // Le second avion n'est pas né dans le secteur : on lui prête le suivi du premier.
    const flights = (sim as unknown as { flights: Map<string, object> }).flights;
    flights.set('EZY99', { ...flights.get(ac.callsign)! });
    sim.execute('EZY99 ILS');
    sim.advance(420);
    expect(sim.landings.map((l) => l.callsign)).toEqual([ac.callsign]);
    expect(sim.incidents.some((i) => i.kind === 'goAround' && i.callsign === 'EZY99' && i.reason === 'piste occupée')).toBe(true);
  });
});

describe('ordres pendant l’approche', () => {
  test('un avion établi écoute encore, un avion transféré non', () => {
    const { sim, ac } = onIntercept({ along: 14, cross: 2, angle: 30, altitude: 3000, autoTransfer: false });
    expect(sim.execute(`${ac.callsign} TWR`)).toMatchObject({ ok: false, error: expect.stringContaining('pas établis') });
    sim.advance(90);
    expect(ac.nav.mode).toBe('localizer');
    expect(sim.execute(`${ac.callsign} V160 TWR`).ok).toBe(true);
    expect(sim.execute(`${ac.callsign} C090`)).toMatchObject({ ok: false, error: expect.stringContaining('avec la tour') });
  });

  test('un cap ou une altitude annule l’approche', () => {
    for (const command of ['C360', 'M4000']) {
      const { sim, ac } = onIntercept({ along: 12, cross: 0, angle: 0, altitude: 3000, autoTransfer: false });
      sim.advance(150);
      expect(ac.nav).toMatchObject({ mode: 'localizer', glide: true });
      sim.execute(`${ac.callsign} ${command}`);
      expect(ac.nav.mode).toBe('heading');
      expect(sim.radio.at(-1)!.text).toContain('Approche annulée');
    }
  });

  test('piste choisie : la plus proche, ou celle demandée si elle est en service', () => {
    const { sim, ac } = onIntercept({ along: 14, cross: 3, angle: 0, altitude: 3000 });
    sim.execute(`${ac.callsign} ILS`);
    const north = ilsPosition(sim.airport.ils.get('27R')!, ac.pos).cross;
    const south = ilsPosition(sim.airport.ils.get('26L')!, ac.pos).cross;
    expect(ac.armed!.runway).toBe(Math.abs(north) < Math.abs(south) ? '27R' : '26L');
    sim.execute(`${ac.callsign} ILS 27`);
    expect(ac.armed!.runway).toBe('27R');
    expect(sim.execute(`${ac.callsign} ILS 08R`)).toMatchObject({ ok: false, error: expect.stringContaining('pas en service') });
  });
});

/** Contrôleur élémentaire pour un seul avion : base, interception à 30°, ILS. */
function vector(sim: Simulation, ac: Aircraft): void {
  if (ac.armed || ac.nav.mode === 'localizer') return;
  const offset = (ils: Ils): number => Math.abs(ilsPosition(ils, ac.pos).cross);
  const ils = sim.landing.map((r) => sim.airport.ils.get(r)!).reduce((a, b) => (offset(b) < offset(a) ? b : a));
  const { cross, along } = ilsPosition(ils, ac.pos);
  const side = cross >= 0 ? 1 : -1;
  const toMagnetic = (h: number): string => String(norm360(Math.round((h - sim.airport.magVar) / 5) * 5) || 360).padStart(3, '0');
  // Le plus bas niveau qui dégage le relief d'ici au point visé.
  const lowest = (to: Point): number => {
    let m = 3000;
    const d = distance(ac.pos, to);
    // Un couloir d'un mille et demi de part et d'autre : l'avion ne vire pas sur place.
    const [dx, dy] = [(to.x - ac.pos.x) / d, (to.y - ac.pos.y) / d];
    for (let s = 0; s <= d + 3; s += 0.5) {
      for (const w of [-1.5, 0, 1.5]) m = Math.max(m, sim.airport.minimums.at({ x: ac.pos.x + dx * s - dy * w, y: ac.pos.y + dy * s + dx * w }));
    }
    return m;
  };
  // Rejoindre l'axe à 12 NM, ou plus loin si le relief oblige à arriver plus haut que le plan de descente.
  const clear = (d: number): boolean => [d - 5, d - 3, d].every((x) => sim.airport.minimums.at(ilsPoint(ils, x)) <= glideAltitude(ils, d - 5));
  const join = [17, 19, 21, 23].find(clear) ?? 25;
  const top = Math.ceil(glideAltitude(ils, join - 5) / 1000) * 1000;
  // Trop haut pour la descente (300 ft par mille) : on rallonge en éloignement.
  const high = ac.altitude > top + 300 * Math.max(0, distance(ac.pos, ilsPoint(ils, join, side * 3.5)) + 3);
  const target = ilsPoint(ils, high ? join + 9 : join, side * 3.5);
  if (Math.abs(cross) < 4.5 && along > join - 5 && along < join + 7 && ac.altitude < top + 2000) {
    const low = lowest(ilsPoint(ils, along - 5));
    const altitude = Math.max(3000, Math.min(top, Math.ceil(low / altitudeStep(low)) * altitudeStep(low)));
    sim.execute(`${ac.callsign} C${toMagnetic(ils.course - side * 30)} A${altitude} ILS ${ils.runway}`);
    return;
  }
  const level = Math.ceil(lowest(target) / 1000) * 1000;
  const altitude = Math.min(level, ac.clearedAltitude);
  sim.execute(`${ac.callsign} C${toMagnetic(bearing(ac.pos, target))}${altitude !== ac.clearedAltitude ? ` A${altitude > 5000 ? altitude / 100 : altitude}` : ''}`);
}

describe('chaque arrivée publiée peut être menée jusqu’à la piste', () => {
  const cases = AIRPORTS.flatMap((data) => data.configs.map((c) => [data.icao, c.id] as const));
  test.each(cases)('%s face %s', (icao, configId) => {
    const airport = airportOf(icao);
    const seen = new Set<string>();
    const delays: number[] = [];
    for (let seed = 1; seed <= 400 && seen.size < airport.data.configs.find((c) => c.id === configId)!.stars.length; seed++) {
      const sim = new Simulation({ airport, configId, level: QUIET, seed });
      const ac = sim.aircraft[0]!;
      if (seen.has(ac.star)) continue;
      seen.add(ac.star);
      while (sim.landings.length === 0 && sim.incidents.length === 0 && sim.time < 3600) {
        vector(sim, ac);
        sim.advance(10);
      }
      expect(sim.incidents, `${ac.star} graine ${seed}`).toEqual([]);
      expect(sim.landings, ac.star).toHaveLength(1);
      delays.push(sim.landings[0]!.delay);
    }
    expect(delays.length).toBeGreaterThan(3);
    // Sans autre trafic, un guidage quelconque ne doit presque pas créer de retard.
    if (process.env.SHOW) console.log(icao, configId, delays.map((d) => Math.round(d)).join(' '));
    expect(Math.max(...delays)).toBeLessThan(300);
  });
});
