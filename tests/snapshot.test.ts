import { describe, expect, test } from 'vitest';
import { LEVELS, Simulation } from '../src/core/simulation.ts';
import type { Snapshot } from '../src/core/snapshot.ts';
import { TUTORIAL_LEVEL } from '../src/core/tutorial.ts';
import { AIRPORTS } from '../src/data/index.ts';
import { airportOf } from './helpers.ts';

const reload = (s: Snapshot): Snapshot => JSON.parse(JSON.stringify(s)) as Snapshot;

/** Ordres variés mais reproductibles : assez pour établir, remettre les gaz, attendre et se tromper. */
function play(sim: Simulation, seconds: number): void {
  for (let t = 0; t < seconds; t += 20) {
    const ac = sim.aircraft[(sim.time / 20) % Math.max(1, sim.aircraft.length) | 0];
    if (ac) {
      const orders = ['D4000', `DCT ${ac.starEnd}`, `ATT ${ac.starEnd}`, `C${String(((sim.time * 7) % 36 | 0) * 10 || 360).padStart(3, '0')} ILS`, 'V220', 'D3000 ILS', 'R'];
      sim.execute(`${ac.callsign} ${orders[(sim.time / 20 | 0) % orders.length]}`);
    }
    sim.advance(20);
  }
}
const state = (sim: Simulation): unknown => ({ ...sim.snapshot(), radio: sim.radio.slice(-20).map((m) => m.text) });

describe('une partie reprise continue exactement comme si on ne l’avait pas quittée', () => {
  test.each(AIRPORTS.map((data, i) => [data.icao, data.configs[0]!.id, LEVELS[1 + (i % 3)]!] as const))('%s', (icao, configId, level) => {
    const options = { airport: airportOf(icao), configId, level, seed: 11 };
    const original = new Simulation(options);
    for (const pause of [370, 610, 840]) {
      play(original, pause);
      const copy = new Simulation({ ...options, seed: 999, from: reload(original.snapshot()) });
      expect(state(copy)).toEqual(state(original));
      const twin = new Simulation({ ...options, seed: 999, from: reload(original.snapshot()) });
      play(copy, 400);
      play(twin, 400);
      expect(state(copy)).toEqual(state(twin));
      play(original, 400);
      expect(state(copy)).toEqual(state(original));
    }
    expect(original.radio.length).toBeGreaterThan(20);
  });
});

test('un avion établi, un avion en remise de gaz et une faute en cours survivent à l’enregistrement', () => {
  const options = { airport: airportOf('LFPG'), configId: 'west', level: LEVELS[3]!, seed: 4 };
  const sim = new Simulation(options);
  const [a, b, c, d] = sim.aircraft;
  const ils = sim.airport.ils.get('26L')!;
  Object.assign(a!, { nav: { mode: 'localizer', ils, glide: true }, armed: null });
  Object.assign(b!, { nav: { mode: 'missed', ils } });
  Object.assign(d!, { pos: { ...c!.pos }, altitude: c!.altitude, armed: ils });
  sim.advance(1);
  const count = sim.incidents.filter((i) => i.kind === 'separation').length;
  expect(count).toBeGreaterThan(0);
  const copy = new Simulation({ ...options, from: reload(sim.snapshot()) });
  expect(copy.aircraft.map((x) => x.nav.mode)).toEqual(sim.aircraft.map((x) => x.nav.mode));
  expect(copy.find(d!.callsign)!.armed).toBe(ils);
  expect(copy.losses.length).toBe(sim.losses.length);
  // La même faute, toujours en cours, n'est pas comptée une deuxième fois.
  copy.advance(2);
  expect(copy.incidents.filter((i) => i.kind === 'separation')).toHaveLength(count);
});

test('une sauvegarde est indépendante de la partie qui continue', () => {
  const sim = new Simulation({ airport: airportOf('LFMN'), configId: '04', level: LEVELS[0]!, seed: 2 });
  const before = sim.snapshot();
  const text = JSON.stringify(before);
  sim.advance(300);
  expect(JSON.stringify(before)).toBe(text);
  expect(text.length).toBeLessThan(60_000);
});

test('une piste disparue se signale par une erreur, pas par une partie bancale', () => {
  const options = { airport: airportOf('LFMN'), configId: '04', level: TUTORIAL_LEVEL, seed: 219 };
  const saved = reload(new Simulation(options).snapshot());
  saved.aircraft[0]!.armed = '99';
  expect(() => new Simulation({ ...options, from: saved })).toThrow(/99/);
});
