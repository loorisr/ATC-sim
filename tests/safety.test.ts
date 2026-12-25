import { describe, expect, test } from 'vitest';
import { angleDiff, project } from '../src/core/geo.ts';
import type { Aircraft } from '../src/core/aircraft.ts';
import { glideAltitude, ilsPoint } from '../src/core/ils.ts';
import { buildReport, POINTS, type Incident } from '../src/core/score.ts';
import { brokenMinimum, predictTrack, separated, trackConflict } from '../src/core/separation.ts';
import { LEVELS, Simulation, type Aids } from '../src/core/simulation.ts';
import { airportOf, makeAircraft, TERRAINS } from './helpers.ts';

const roissy = airportOf('LFPG');
const toulouse = airportOf('LFBO');

describe('séparation', () => {
  const a = makeAircraft();
  const at = (x: number, altitude: number): Aircraft => makeAircraft({ pos: { x, y: 0 }, altitude });

  test('3 NM ou 1000 ft', () => {
    expect(separated(a, at(3.01, 8000))).toBe(true);
    expect(separated(a, at(2.99, 8000))).toBe(false);
    expect(separated(a, at(0, 9000))).toBe(true);
    expect(separated(a, at(0, 8900))).toBe(false);
  });

  test('en finale : 2,5 NM sur le même axe, libre entre axes indépendants', () => {
    const on = (airport: typeof roissy, runway: string, along: number): Aircraft => {
      const ils = airport.ils.get(runway)!;
      return makeAircraft({ pos: ilsPoint(ils, along), altitude: 3000, nav: { mode: 'localizer', ils, glide: true } });
    };
    expect(separated(on(roissy, '26L', 5), on(roissy, '26L', 7.6))).toBe(true);
    expect(separated(on(roissy, '26L', 5), on(roissy, '26L', 7.4))).toBe(false);
    expect(separated(on(roissy, '26L', 12), on(roissy, '26L', 14.6))).toBe(false);
    expect(separated(on(roissy, '26L', 8), on(roissy, '27R', 8))).toBe(true);
    expect(separated(on(toulouse, '32L', 8), on(toulouse, '32R', 8))).toBe(false);
  });

  test('deux avions face à face : conflit prévu au bon moment', () => {
    // 220 kt indiqués au niveau 80, soit environ 248 kt chacun : 20 NM à combler jusqu'à 3 NM.
    const west = makeAircraft({ pos: { x: -10, y: 0 }, heading: 90 });
    const east = makeAircraft({ callsign: 'EZY1', pos: { x: 10, y: 0 }, heading: 270, nav: { mode: 'heading', heading: 270, turn: null } });
    const found = trackConflict(predictTrack(west, 180), predictTrack(east, 180))!;
    expect(found.seconds).toBeGreaterThan(110);
    expect(found.seconds).toBeLessThan(135);
    expect(found.distance).toBeLessThan(0.3);
    expect(west.pos.x).toBe(-10); // La prévision ne touche pas à l'avion.
  });
});

/** Deux avions en rapprochement au-dessus de Toulouse. */
function headOn(aids: Partial<Aids> = {}) {
  const sim = new Simulation({ airport: toulouse, configId: '32', level: { ...LEVELS[0]!, initial: 2, arrivalsPerHour: 0.001 }, seed: 5 });
  Object.assign(sim.aids, aids);
  const [a, b] = sim.aircraft as [Aircraft, Aircraft];
  const common = { altitude: 8000, clearedAltitude: 8000, ias: 220, clearedIas: 220, route: [] };
  Object.assign(a, common, { pos: { x: -8, y: 5 }, heading: 90, nav: { mode: 'heading', heading: 90, turn: null } });
  Object.assign(b, common, { pos: { x: 8, y: 5 }, heading: 270, nav: { mode: 'heading', heading: 270, turn: null } });
  return { sim, a, b };
}

describe('surveillance', () => {
  test('conflit annoncé, puis perte comptée une seule fois et classée grave', () => {
    const { sim } = headOn();
    sim.advance(5);
    expect(sim.conflicts).toHaveLength(1);
    expect(sim.incidents).toEqual([]);
    sim.advance(200);
    expect(sim.incidents).toMatchObject([{ kind: 'separation', serious: true }]);
    const [loss] = sim.incidents;
    expect(loss!.kind === 'separation' && loss!.distance).toBeLessThan(0.3);
    expect(sim.losses).toEqual([]);
  });

  test('suivre le conseil évite la perte', () => {
    const { sim } = headOn();
    sim.advance(5);
    const { advice } = sim.conflicts[0]!;
    expect(advice).not.toBeNull();
    expect(sim.execute(`${advice!.callsign} ${advice!.command}`).ok).toBe(true);
    sim.advance(170);
    expect(sim.incidents).toEqual([]);
  });

  test('chaque aide se coupe séparément, sans rien changer aux fautes comptées', () => {
    const { sim } = headOn({ prediction: false, minimums: false });
    sim.advance(5);
    expect(sim.conflicts).toEqual([]);
    sim.advance(200);
    expect(sim.incidents).toHaveLength(1);
    const { sim: noAdvice } = headOn({ advice: false });
    noAdvice.advance(5);
    expect(noAdvice.conflicts).toMatchObject([{ advice: null }]);
  });

  test('descendre trop bas près des Pyrénées : prévenu, puis compté une fois', () => {
    const { sim, a, b } = headOn();
    sim.aircraft = [a];
    Object.assign(a, { pos: { x: 0, y: -22 }, heading: 180, nav: { mode: 'heading', heading: 180, turn: null } });
    Object.assign(b, { pos: { x: 0, y: 60 } });
    let warned = false;
    while (sim.incidents.length === 0 && sim.time < 600) {
      sim.advance(1);
      if (sim.incidents.length === 0) warned ||= sim.low.some((l) => l.seconds > 0);
    }
    expect(warned).toBe(true);
    sim.advance(60);
    expect(sim.incidents).toMatchObject([{ kind: 'minimum', callsign: a.callsign }]);
  });

  test('sortir du secteur sans se poser est une faute', () => {
    const { sim, a } = headOn();
    sim.aircraft = [a];
    sim.advance(3600);
    expect(sim.aircraft).toEqual([]);
    expect(sim.incidents).toMatchObject([{ kind: 'exit', callsign: a.callsign }]);
  });
});

describe.each(TERRAINS.map(({ data, minimums }) => [data.icao, data, minimums] as const))('altitudes minimales à %s', (icao, data, minimums) => {
  const airport = airportOf(icao);

  test('chaque étiquette de la carte tombe dans son secteur', () => {
    expect(minimums.sectors.length).toBeGreaterThan(8);
    for (const { altitude, label } of minimums.sectors) {
      // Une étiquette peut être posée à cheval sur une limite : on cherche dans un rayon d'un demi-mille.
      const around = [0, 0.5].flatMap((r) => [0, 1, 2, 3].map((k) => ({ x: label[0]! / 100 + r * Math.cos(k * 1.57), y: label[1]! / 100 + r * Math.sin(k * 1.57) })));
      expect(around.map((p) => airport.minimums.at(p))).toContain(altitude);
    }
  });

  test('les arrivées publiées et les axes ILS restent au-dessus', () => {
    for (const { id } of data.configs) {
      for (let seed = 1; seed <= 30; seed++) {
        const sim = new Simulation({ airport, configId: id, level: LEVELS[3]!, seed });
        for (const ac of sim.aircraft) expect(brokenMinimum(ac, airport.minimums), `${ac.star} ${ac.altitude}`).toBeNull();
      }
    }
    // Quelque part entre 8 et 20 NM du seuil, on doit pouvoir passer sous le plan de descente.
    for (const ils of airport.ils.values()) {
      const joins = [8, 10, 12, 14, 16, 18, 20].filter((d) => airport.minimums.at(ilsPoint(ils, d)) < glideAltitude(ils, d));
      expect(joins.length, ils.runway).toBeGreaterThan(0);
    }
  });
});

test('altitudes minimales de lieux connus', () => {
  const at = (icao: string, lat: number, lon: number): number => {
    const airport = airportOf(icao);
    return airport.minimums.at(project({ lat, lon }, airport.data.arp));
  };
  expect(at('LFMN', 43.4, 7.6)).toBe(1500); // au large de Nice
  expect(at('LFMN', 44.1, 7.2)).toBe(13000); // Mercantour
  expect(at('LFBO', 42.65, 2.0)).toBe(13500); // Pyrénées
  expect(at('LFBO', 43.62, 1.36)).toBe(2500); // Blagnac
  expect(at('LFPG', 49.0, 2.55)).toBe(1500); // Roissy
});

describe('score', () => {
  const landing = (delay: number) => ({ time: 0, callsign: 'A', runway: '26L', delay });
  const loss = (serious: boolean): Incident => ({ kind: 'separation', time: 0, callsigns: ['A', 'B'], distance: 2, vertical: 0, serious });

  test('le total est la somme des lignes affichées', () => {
    const report = buildReport([landing(0), landing(200), landing(4000)], [
      loss(false), loss(true), { kind: 'goAround', time: 0, callsign: 'A', reason: '', avoidable: true },
      { kind: 'goAround', time: 0, callsign: 'A', reason: '', avoidable: false }, { kind: 'exit', time: 0, callsign: 'A' },
    ]);
    expect(report.total).toBe(300 - 15 - 50 - 300 - 600 - 50 - 150);
    expect(report.total).toBe(report.lines.reduce((s, l) => s + l.points, 0));
    expect(report.averageDelay).toBe(1400);
  });

  test('la sécurité prime : une perte de séparation coûte plus que les pires retards', () => {
    expect(-POINTS.loss).toBeGreaterThanOrEqual(2 * (POINTS.landing - POINTS.delayFloor));
    expect(POINTS.landing + POINTS.delayFloor).toBeGreaterThan(0);
  });
});

test('les remises de gaz imprévues suivent la fréquence du niveau', () => {
  let surprises = 0;
  let landings = 0;
  const ils = roissy.ils.get('26L')!;
  for (let seed = 1; seed <= 300; seed++) {
    const sim = new Simulation({ airport: roissy, configId: 'west', level: { ...LEVELS[3]!, initial: 1, arrivalsPerHour: 0.001 }, seed });
    const ac = sim.aircraft[0]!;
    Object.assign(ac, { pos: ilsPoint(ils, 9), altitude: 3000, clearedAltitude: 3000, ias: 180, heading: ils.course, nav: { mode: 'heading', heading: ils.course, turn: null }, route: [] });
    sim.aids.autoTransfer = true;
    sim.execute(`${ac.callsign} ILS 26L`);
    sim.advance(300);
    landings += sim.landings.length;
    surprises += sim.incidents.filter((i) => i.kind === 'goAround' && !i.avoidable).length;
    if (surprises && ac.nav.mode === 'missed') expect(Math.abs(angleDiff(ac.heading, ils.course))).toBeLessThan(1);
  }
  expect(landings + surprises).toBe(300);
  expect(surprises).toBeGreaterThan(8);
  expect(surprises).toBeLessThan(40);
});
