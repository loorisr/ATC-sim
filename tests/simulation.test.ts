import { describe, expect, test } from 'vitest';
import { distance } from '../src/core/geo.ts';
import { LEVELS, Simulation } from '../src/core/simulation.ts';
import { AIRPORTS } from '../src/data/index.ts';
import { airportOf } from './helpers.ts';

const CASES = AIRPORTS.flatMap(({ data }) => data.configs.map((c) => [data.icao, c.id] as const));
const make = (icao: string, configId: string, level = LEVELS[3]!, seed = 7) =>
  new Simulation({ airport: airportOf(icao), configId, level, seed });

test('même graine, même partie', () => {
  const run = (chunk: number) => {
    const sim = make('LFMN', '04');
    for (let t = 0; t < 1200; t += chunk) sim.advance(chunk);
    return sim.aircraft.map((a) => [a.callsign, a.pos, a.altitude]);
  };
  expect(run(1)).toEqual(run(8));
});

describe.each(CASES)('%s face %s', (icao, config) => {
  test('les avions apparaissent séparés, à des niveaux plausibles', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const sim = make(icao, config, LEVELS[3], seed);
      const { aircraft } = sim;
      expect(aircraft.length).toBeGreaterThanOrEqual(6);
      for (const [i, a] of aircraft.entries()) {
        expect(a.altitude).toBeGreaterThanOrEqual(4000);
        expect(a.altitude).toBeLessThanOrEqual(24000);
        expect(a.altitude % 1000).toBe(0);
        expect(Math.hypot(a.pos.x, a.pos.y)).toBeLessThan(sim.airport.data.range.handover + 1);
        for (const b of aircraft.slice(i + 1)) {
          expect(distance(a.pos, b.pos) > 3 || Math.abs(a.altitude - b.altitude) >= 1000).toBe(true);
        }
      }
    }
  });

  test('le trafic est livré sans conflit : aucune faute pendant les deux premières minutes', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const sim = make(icao, config, LEVELS[3], seed);
      sim.advance(120);
      expect(sim.incidents).toEqual([]);
    }
  });

  test('toutes les arrivées publiées reçoivent du trafic', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 150; seed++) for (const a of make(icao, config, LEVELS[3], seed).aircraft) seen.add(a.star);
    expect([...seen].sort()).toEqual(make(icao, config).stars.map((s) => s.id).sort());
  });

  test('deux heures sans instruction : le trafic s’accumule en attente sans dépasser le plafond', () => {
    const sim = make(icao, config);
    for (let t = 0; t < 7200; t += 60) {
      sim.advance(60);
      expect(sim.aircraft.length).toBeLessThanOrEqual(sim.level.max);
      for (const a of sim.aircraft) {
        expect(Number.isFinite(a.pos.x + a.pos.y + a.altitude + a.ias + a.heading)).toBe(true);
      }
    }
    // Des attentes jamais vidées peuvent boucher une entrée : on n'atteint pas toujours le maximum.
    expect(sim.aircraft.length).toBeGreaterThan(sim.level.max * 0.6);
    expect(sim.radio.some((m) => m.from === 'system')).toBe(false);
    expect(new Set(sim.aircraft.map((a) => a.callsign)).size).toBe(sim.aircraft.length);
  });
});

test('une commande complète fait changer de cap, de niveau et de vitesse', () => {
  const sim = make('LFBO', '32');
  const ac = sim.aircraft[0]!;
  expect(sim.execute(`${ac.callsign} C360 F70 V220`)).toEqual({ ok: true, callsign: ac.callsign });
  sim.advance(600);
  expect(ac.altitude).toBe(7000);
  expect(ac.ias).toBeCloseTo(220, 1);
  expect(ac.heading).toBeCloseTo(sim.airport.magVar, 1);
  expect(sim.radio.filter((m) => m.callsign === ac.callsign).map((m) => m.from)).toEqual(['pilot', 'atc', 'pilot']);
});

test('un avion qui sort du secteur est retiré', () => {
  const sim = make('LFBO', '32', LEVELS[0]);
  const ac = sim.aircraft[0]!;
  sim.execute(`${ac.callsign} C090`);
  sim.advance(3600);
  expect(sim.find(ac.callsign)).toBeUndefined();
  expect(sim.radio.some((m) => m.from === 'system' && m.callsign === ac.callsign)).toBe(true);
});
