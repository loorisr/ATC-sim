import { describe, expect, test } from 'vitest';
import { AIRCRAFT_TYPES } from '../src/core/performance.ts';
import { Radio, type Station } from '../src/core/phraseology.ts';
import { airportOf } from './helpers.ts';

const radio = (icao: string, language: 'real' | 'fr' = 'real'): Radio => new Radio(airportOf(icao).data, { atis: 'K', qnh: 1007, language });
const airFrance: Station = { telephony: 'Air France', number: '3245', french: true, type: AIRCRAFT_TYPES.A320 };
const speedbird: Station = { telephony: 'Speedbird', number: '208', french: false, type: AIRCRAFT_TYPES.B77W };

describe('langue de la fréquence', () => {
  test('français pour les équipages francophones en France et à Genève seulement', () => {
    expect(['LFMN', 'LFPG', 'LSGG', 'EGLL', 'KJFK'].map((icao) => radio(icao).languageOf(airFrance))).toEqual(['fr', 'fr', 'fr', 'en', 'en']);
    expect(radio('LFMN').languageOf(speedbird)).toBe('en');
  });

  test('le réglage « tout en français » vaut partout', () => {
    expect(radio('KJFK', 'fr').languageOf(speedbird)).toBe('fr');
    expect(radio('KJFK', 'fr').callsign(speedbird).speech).toBe('Speedbird deux cent huit');
  });
});

describe('premier appel', () => {
  test.each([
    ['LFMN', airFrance, 11_000, 'BIRGO 8R', 'Nice Approche, bonjour, Air France 3245, niveau 110, arrivée BIRGO 8R, information Kilo.',
      'Nice Approche, bonjour, Air France trente-deux quarante-cinq, niveau cent dix, arrivée Birgo huit Romeo, information Kilo.'],
    ['EGLL', speedbird, 12_000, 'CLN-LAM', 'Heathrow Director, good morning, Speedbird 208 Heavy, flight level 120, inbound LAM, information Kilo.',
      'Heathrow Director, good morning, Speedbird two zero eight Heavy, flight level one two zero, inbound Lambourne, information Kilo.'],
    ['KJFK', speedbird, 12_000, 'CAMRN5', 'New York Approach, Speedbird 208 Heavy, 12,000, CAMRN 5 arrival, information Kilo.',
      'New York Approach, Speedbird two zero eight Heavy, one two thousand, Cameron five arrival, information Kilo.'],
  ])('%s', (icao, station, altitude, star, text, speech) => {
    expect(radio(icao).firstCall(station, altitude, star, 'LAM')).toEqual({ text, speech });
  });
});

test('le contrôleur nomme l’avion d’abord, le pilote en dernier', () => {
  const r = radio('LFPG');
  const { order, readback } = r.turn(airFrance, 180, 'right');
  expect(r.order(airFrance, [order], true).text).toBe('Air France 3245, bonjour, identifié radar, tournez à droite cap 180.');
  expect(r.readback(airFrance, [readback]).text).toBe('Tournons à droite cap 180, Air France 3245.');
});

test('altitudes : une expression par pays', () => {
  const say = (icao: string, s: Station, altitude: number): string => radio(icao).altitude(s, altitude, 'descend', altitude <= 5000).order.text;
  expect(say('LFPG', airFrance, 4000)).toBe('descendez 4000 pieds, QNH 1007');
  expect(say('LFPG', speedbird, 8000)).toBe('descend level 80');
  expect(say('EGLL', speedbird, 4000)).toBe('descend to altitude 4000 feet, QNH 1007');
  expect(say('EGLL', speedbird, 8000)).toBe('descend flight level 80');
  expect(say('KJFK', speedbird, 8000)).toBe('descend and maintain 8,000');
});

test('autorisation d’approche', () => {
  expect(radio('LFMN').approach(airFrance, '04L', 3000, 'descend').order).toEqual({
    text: 'autorisé approche ILS piste 04 gauche, rappelez établi', speech: 'autorisé approche ILS piste zéro quatre gauche, rappelez établi',
  });
  expect(radio('EGLL').approach(speedbird, '27R', 3000, 'descend').order.speech).toBe('cleared ILS approach runway two seven right, report established');
  // JO 7110.65, 5-9-4 : l'altitude à tenir fait partie de l'autorisation, et la piste 04 se dit « four ».
  expect(radio('KJFK').approach(speedbird, '04R', 2000, 'maintain').order.speech).toBe('maintain two thousand until established on the localizer, cleared ILS runway four right approach');
});

test('fréquences', () => {
  expect(radio('LFMN').transfer(airFrance).order.speech).toMatch(/^contactez Nice Tour cent dix-huit décimale /);
  expect(radio('EGLL').transfer(speedbird).order.speech).toMatch(/decimal/);
  expect(radio('KJFK').transfer(speedbird).order.speech).toMatch(/^contact Kennedy Tower one one niner point one, /);
});

test('un cap rond se dit « three hundred » en Europe, « three zero zero » aux États-Unis', () => {
  expect(radio('LFPG').turn(speedbird, 300, 'left').readback.speech).toBe('turning left heading three hundred');
  expect(radio('EGLL').turn(speedbird, 300, 'left').readback.speech).toBe('turning left heading three hundred degrees');
  expect(radio('KJFK').turn(speedbird, 300, 'left').readback.speech).toBe('left heading three zero zero');
});
