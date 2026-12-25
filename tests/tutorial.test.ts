import { describe, expect, test } from 'vitest';
import { distance } from '../src/core/geo.ts';
import { Rng } from '../src/core/rng.ts';
import { Simulation } from '../src/core/simulation.ts';
import { STEPS, TUTORIAL, TUTORIAL_LEVEL, tutorialStep } from '../src/core/tutorial.ts';
import { airportOf } from './helpers.ts';

const start = (): Simulation => new Simulation({ airport: airportOf(TUTORIAL.icao), configId: TUTORIAL.configId, level: TUTORIAL_LEVEL, seed: TUTORIAL.seed });

/** Joueur docile : donne l'ordre proposé à chaque étape. Renvoie les étapes traversées. */
function follow(sim: Simulation, limit = 3600): string[] {
  const steps: string[] = [];
  const until = sim.time + limit;
  while (sim.time < until) {
    const callsign = sim.aircraft[0]?.callsign ?? null;
    const step = tutorialStep(sim, callsign);
    if (steps.at(-1) !== step.id) steps.push(step.id);
    if (step.id === 'landed' || step.id === 'lost') break;
    if (step.command) expect(sim.execute(step.command, callsign), step.command).toMatchObject({ ok: true });
    sim.advance(4);
  }
  return steps;
}

test('un avion d’Air France, à l’ouest de Nice, qui parle français', () => {
  const sim = start();
  const [ac] = sim.aircraft;
  expect(sim.aircraft).toHaveLength(1);
  expect(ac).toMatchObject({ telephony: 'Air France', french: true, starEnd: TUTORIAL.fix });
  expect(distance(ac!.pos, sim.airport.fixes.get(TUTORIAL.fix)!.pos)).toBeGreaterThan(15);
});

test('on commence par choisir l’avion', () => {
  const sim = start();
  const { callsign } = sim.aircraft[0]!;
  expect(tutorialStep(sim, null)).toMatchObject({ id: 'choose', rank: 1, waits: true, tasks: [{ value: callsign }] });
  expect(tutorialStep(sim, callsign)).toMatchObject({ id: 'direct', rank: 2, waits: true });
});

test('suivre les étapes pose l’avion sans faute', () => {
  const sim = start();
  expect(follow(sim)).toEqual(['direct', 'fly', 'intercept', 'capture', 'tower', 'final', 'landed']);
  expect(sim.incidents).toEqual([]);
  expect(sim.report().total).toBe(100);
});

test('les tâches se cochent une à une', () => {
  const sim = start();
  const { callsign } = sim.aircraft[0]!;
  const done = (): boolean[] => tutorialStep(sim, callsign).tasks.map((t) => t.done);
  expect(done()).toEqual([false, false]);
  sim.execute('A4000', callsign);
  expect(done()).toEqual([false, true]);
  sim.execute('DCT MUS', callsign);
  expect(tutorialStep(sim, callsign).id).toBe('fly');
  while (tutorialStep(sim, callsign).id === 'fly') sim.advance(4);
  expect(done()).toEqual([false, false, false]);
  sim.execute('C070', callsign);
  expect(done()).toEqual([true, false, false]);
  sim.execute('A3000', callsign);
  expect(done()).toEqual([true, true, false]);
  sim.execute('ILS', callsign);
  expect(tutorialStep(sim, callsign).id).toBe('capture');
});

test('sans la tour, il remet les gaz, puis on le rattrape', () => {
  const sim = start();
  const { callsign } = sim.aircraft[0]!;
  while (tutorialStep(sim, callsign).id !== 'tower') {
    const { command } = tutorialStep(sim, callsign);
    if (command) sim.execute(command, callsign);
    sim.advance(4);
  }
  sim.advance(300);
  expect(sim.incidents).toMatchObject([{ kind: 'goAround' }]);
  expect(tutorialStep(sim, callsign)).toMatchObject({ id: 'direct', title: 'On reprend depuis le début', text: expect.stringContaining('remis les gaz') });
  expect(follow(sim).at(-1)).toBe('landed');
});

describe('un débutant qui fait n’importe quoi, puis suit le guide, finit par se poser', () => {
  test.each(Array.from({ length: 200 }, (_, i) => i + 1))('essai %i', (seed) => {
    const rng = new Rng(seed);
    const sim = start();
    const { callsign } = sim.aircraft[0]!;
    // Il suit le début du guide plus ou moins longtemps, puis improvise.
    follow(sim, rng.int(0, 450));
    for (let i = rng.int(1, 5); i > 0 && sim.aircraft.length > 0; i--) {
      const heading = String(rng.int(1, 36) * 10).padStart(3, '0');
      sim.execute(rng.pick([`C${heading}`, `C${heading} ILS`, 'ILS', 'ATT MUS', 'R', 'M9000', `CG${heading} D3000`, 'D2000', 'DCT MUS', 'V180']), callsign);
      sim.advance(rng.int(5, 200));
      const step = tutorialStep(sim, sim.aircraft[0]?.callsign ?? null);
      expect(step.rank).toBeLessThanOrEqual(STEPS);
    }
    const steps = follow(sim, 7200);
    expect(steps.at(-1), steps.join(' ')).toBe('landed');
  });
});
