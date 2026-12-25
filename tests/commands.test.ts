import { describe, expect, test } from 'vitest';
import { applyInstructions, parseCommand } from '../src/core/commands.ts';
import { airportOf, makeAircraft } from './helpers.ts';

const CALLSIGNS = ['AFR1234', 'AFR87', 'EJU5521'];
const parse = (text: string) => parseCommand(text, CALLSIGNS);
const nice = airportOf('LFMN');

const send = (ac: ReturnType<typeof makeAircraft>, text: string) => {
  const parsed = parse(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return applyInstructions(ac, parsed.instructions, nice, ['04L']);
};

describe('lecture des commandes', () => {
  test('plusieurs instructions à la fois', () => {
    expect(parse('afr1234 c180 d4000 v210')).toEqual({
      ok: true,
      callsign: 'AFR1234',
      instructions: [
        { kind: 'heading', heading: 180, turn: null },
        { kind: 'altitude', altitude: 4000, sense: 'descend' },
        { kind: 'speed', ias: 210 },
      ],
    });
  });

  test('indicatif partiel, s’il est sans ambiguïté', () => {
    expect(parse('5521 F80')).toMatchObject({ ok: true, callsign: 'EJU5521', instructions: [{ altitude: 8000 }] });
    expect(parse('AFR C90')).toMatchObject({ ok: false });
  });

  test('sans indicatif, la commande vise l’avion sélectionné', () => {
    expect(parse('CG090 VL')).toMatchObject({ ok: true, callsign: null, instructions: [{ turn: 'left' }, { ias: null }] });
  });

  test.each(['C000', 'C361', 'A500', 'A5500', 'F300', 'DCT', 'XYZ', 'C90 C100', 'C90 DCT MUS', ''])('refuse « %s »', (text) => {
    expect(parse(text).ok).toBe(false);
  });
});

describe('application', () => {
  test('le cap donné est magnétique', () => {
    const ac = makeAircraft();
    expect(send(ac, 'C180')).toMatchObject({ ok: true, order: 'Air France 1234, tournez à droite cap 180.' });
    expect(ac.nav).toMatchObject({ mode: 'heading', heading: 180 + nice.magVar });
  });

  test('phraséologie selon l’altitude de transition', () => {
    expect(send(makeAircraft(), 'F60')).toMatchObject({ readback: 'Descendons niveau 60, Air France 1234.' });
    expect(send(makeAircraft(), 'D4000')).toMatchObject({ readback: 'Descendons 4000 pieds, Air France 1234.' });
  });

  test('un refus annule toute la commande', () => {
    const ac = makeAircraft();
    const outcome = send(ac, 'C180 V80');
    expect(outcome).toMatchObject({ ok: false, refusal: 'Impossible, vitesse minimale 150 nœuds, Air France 1234.' });
    expect(ac.nav).toMatchObject({ heading: 90 });
    expect(ac.clearedIas).toBe(220);
  });

  test('« descendez » vers un niveau supérieur fait réagir le pilote', () => {
    expect(send(makeAircraft(), 'D9000')).toMatchObject({ ok: false, refusal: expect.stringContaining('Confirmez niveau 90') });
  });

  test('un direct vers un point de l’arrivée garde la suite', () => {
    const route = ['AMFOU', 'TIPIK', 'MUS'].map((fix) => ({ fix, pos: nice.fixes.get(fix)!.pos }));
    const ac = makeAircraft({ route });
    send(ac, 'DCT TIPIK');
    expect(ac.route.map((l) => l.fix)).toEqual(['TIPIK', 'MUS']);
    send(ac, 'DCT NERAS');
    expect(ac.route.map((l) => l.fix)).toEqual(['NERAS']);
  });

  test('point inconnu', () => {
    expect(send(makeAircraft(), 'DCT ZZZZZ')).toMatchObject({ ok: false, error: expect.stringContaining('ZZZZZ') });
  });
});
