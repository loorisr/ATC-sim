import { describe, expect, test } from 'vitest';
import { applyInstructions, parseCommand } from '../src/core/commands.ts';
import { Radio } from '../src/core/phraseology.ts';
import { interpretSpeech, type SpeechContext } from '../src/core/speech.ts';
import { LEVELS, Simulation } from '../src/core/simulation.ts';
import { makeAircraft, TERRAINS } from './helpers.ts';

const aircraft = [
  { callsign: 'AFR1234', telephony: 'Air France', number: '1234' }, { callsign: 'AFR47', telephony: 'Air France', number: '47' },
  { callsign: 'BAW208', telephony: 'Speedbird', number: '208' }, { callsign: 'EZY12', telephony: 'Easy', number: '12' }, { callsign: 'DAL1210', telephony: 'Delta', number: '1210' },
];
const fixes = [{ name: 'MUS', spoken: "Nice Côte d'Azur" }, { name: 'LAM', spoken: 'Lambourne' }, { name: 'CAMRN', spoken: 'Cameron' }, { name: 'NISAR', spoken: 'Nisar' }];
const hear = (language: 'fr' | 'en', text: string, landing = ['04L']) => interpretSpeech(text, { aircraft, fixes, landing, language } as SpeechContext);

describe('ordres en français', () => {
  test.each([
    ['Air France 1234 tournez à gauche cap 210', 'AFR1234 CG210'],
    ['air france douze trente-quatre, tournez à droite, cap zéro sept zéro', 'AFR1234 CD070'],
    ['Air France 12 34 descendez 4000 pieds', 'AFR1234 D4000'],
    ['Air France 47 descendez niveau 80 réduisez vitesse 220 nœuds', 'AFR47 D80 V220'],
    ['Speedbird 208 montez au niveau 120', 'BAW208 M120'],
    ['Air France 1234, tournez à gauche cap 010, descendez 3000 pieds, QNH 1007, autorisé approche ILS piste 04 gauche', 'AFR1234 CG010 D3000 ILS 04L'],
    ['Air France 1234 direct Lambourne', 'AFR1234 DCT LAM'],
    ['Air France 1234 attendez sur Nisar', 'AFR1234 ATT NISAR'],
    ['Air France 1234 reprenez votre navigation direct Nisar', 'AFR1234 DCT NISAR'],
    ['Air France 1234 reprenez votre navigation arrivée BIRGO 8 Roméo', 'AFR1234 R'],
    ['Air France 1234 vitesse libre', 'AFR1234 VL'],
    ['Air France 1234 contactez Nice Tour 118,705 au revoir', 'AFR1234 TWR'],
    ['Air France 1234 tournez à gauche cap de 70', 'AFR1234 CG270'],
    // Sans indicatif : l'avion déjà choisi.
    ['cap 180', 'C180'],
    ['descendez deux mille cinq cents pieds', 'D2500'],
    ['tournez à gauche, je répète à gauche, cap 180', 'CG180'],
    ['maintenez 5000 pieds', 'A5000'],
    ['maintenez vitesse 200 nœuds', 'V200'],
    ['maintenez niveau 90 réduisez vitesse 200', 'F90 V200'],
  ])('« %s »', (text, command) => expect(hear('fr', text)).toEqual({ ok: true, command }));
});

describe('ordres en anglais', () => {
  test.each([
    ['Speedbird 208 turn left heading 210', 'BAW208 CG210'],
    ['Speedbird two zero eight heavy turn right heading zero seven zero descend and maintain four thousand', 'BAW208 CD070 D4000'],
    ['Delta 12:10 descend and maintain 11,000', 'DAL1210 D11000'],
    ['Delta twelve ten fly heading 090', 'DAL1210 C090'],
    ['Delta 1210, 8 miles from the runway, turn left heading 010, maintain 3000 until established on the localizer, cleared ILS runway 4 left approach', 'DAL1210 CG010 A3000 ILS 04L'],
    ['Speedbird 208 descend flight level 80 reduce speed to 220 knots', 'BAW208 D80 V220'],
    ['Speedbird 208 descend to altitude 4000 feet QNH 1007', 'BAW208 D4000'],
    ['Speedbird 208 cleared ILS approach runway 04 left report established', 'BAW208 ILS 04L'],
    ['proceed direct Cameron', 'DCT CAMRN'],
    ['resume normal speed', 'VL'],
    ['Speedbird 208 contact tower 118.5', 'BAW208 TWR'],
    ['Speedbird 208 turn left heading to 70', 'BAW208 CG270'],
    ['speed bird 208 heading 300', 'BAW208 C300'],
  ])('« %s »', (text, command) => expect(hear('en', text)).toEqual({ ok: true, command }));
});

describe('ce qui n’est pas compris est dit, jamais deviné', () => {
  test.each([
    ['Air France 9999 cap 180', /aucun avion Air France 9999/],
    ['Air France cap 180', /quel vol Air France/],
    ['bonjour tout le monde', /aucune instruction/],
    ['Air France 1234 direct Tombouctou', /point non reconnu/],
  ])('« %s »', (text, error) => expect(hear('fr', text)).toMatchObject({ ok: false, error: expect.stringMatching(error) }));
});

test('tout ordre prononcé par le jeu est recompris à l’identique, sur chaque terrain', () => {
  const wrong: unknown[] = [];
  let tried = 0;
  for (const { data, airport } of TERRAINS) {
    const landing = data.configs[0]!.landing;
    const star = data.configs[0]!.stars[0]!;
    const traffic = new Simulation({ airport, configId: data.configs[0]!.id, level: LEVELS[2]!, seed: 3 }).aircraft;
    for (const language of ['real', 'fr'] as const) {
      const radio = new Radio(data, { language, qnh: 1007 });
      const high = data.phraseology === 'faa' ? 'D11000' : 'D90';
      const orders = ['CG210', 'CD045', 'C360', 'CD300', 'D4000', 'D3500', high, 'V180', 'V200', `CG020 D3000 ILS ${landing[0]}`, ...star.legs.map((l) => `DCT ${l.fix}`)];
      for (const { callsign, telephony, number, french, type } of traffic) {
        for (const order of orders) {
          const ac = makeAircraft({ callsign, telephony, number, french, type, heading: 90, altitude: 15_000, clearedAltitude: 15_000, clearedIas: 220 });
          const parsed = parseCommand(`${callsign} ${order}`, [callsign]);
          if (!parsed.ok) throw new Error(order);
          const outcome = applyInstructions(ac, parsed.instructions, { airport, landing, radio });
          if (!outcome.ok) continue; // refus légitime du pilote : vitesse trop basse…
          tried++;
          const spoken = radio.languageOf(ac);
          const context: SpeechContext = {
            aircraft: traffic, landing, language: spoken, fixes: [...airport.fixes.keys()].map((name) => ({ name, spoken: radio.fixName(name).speech })),
          };
          for (const heard of [outcome.order.speech, outcome.order.text]) {
            const result = interpretSpeech(heard, context);
            const back = result.ok ? parseCommand(result.command, [callsign]) : null;
            // On compare l'effet, pas l'écriture : « A4000 » et « D4000 » mènent au même endroit.
            const again = makeAircraft({ callsign, telephony, number, french, type: ac.type, heading: 90, altitude: 15_000, clearedAltitude: 15_000, clearedIas: 220 });
            const replay = back?.ok ? applyInstructions(again, back.instructions, { airport, landing, radio }) : null;
            const state = (a: typeof ac): string => JSON.stringify([a.nav.mode, a.nav.mode === 'heading' && a.nav.heading, a.route[0], a.clearedAltitude, a.clearedIas, a.armed?.runway]);
            if (!replay?.ok || state(again) !== state(ac)) wrong.push([data.icao, order, heard, result]);
          }
        }
      }
    }
  }
  expect(tried).toBeGreaterThan(1000);
  expect(wrong.slice(0, 12)).toEqual([]);
});
