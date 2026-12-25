import { describe, expect, test } from 'vitest';
import { englishAltitude, frenchFlightNumber, frenchNumber, groupedFlightNumber, readNumbers, spell, stripAccents } from '../src/core/numbers.ts';

test.each([
  [0, 'zéro'], [21, 'vingt et un'], [71, 'soixante et onze'], [77, 'soixante-dix-sept'], [80, 'quatre-vingts'], [81, 'quatre-vingt-un'], [91, 'quatre-vingt-onze'],
  [100, 'cent'], [180, 'cent quatre-vingts'], [200, 'deux cents'], [210, 'deux cent dix'], [1007, 'mille sept'], [1013, 'mille treize'], [3500, 'trois mille cinq cents'],
])('%i se dit « %s »', (n, words) => expect(frenchNumber(n)).toBe(words));

test('numéros de vol', () => {
  expect(frenchFlightNumber('3245')).toBe('trente-deux quarante-cinq');
  expect(frenchFlightNumber('7604')).toBe('soixante-seize zéro quatre');
  expect(frenchFlightNumber('858')).toBe('huit cent cinquante-huit');
  expect(groupedFlightNumber('1234')).toBe('twelve thirty four');
  expect(groupedFlightNumber('123')).toBe('one twenty three');
  expect(groupedFlightNumber('1200')).toBe('twelve hundred');
  expect(groupedFlightNumber('504')).toBe('five zero four');
});

test('altitudes en anglais', () => {
  expect(englishAltitude(12_000)).toBe('one two thousand');
  expect(englishAltitude(3500)).toBe('three thousand five hundred');
});

describe('lecture des nombres dictés', () => {
  const plain = (s: string): string => stripAccents(s).replaceAll('-', ' ');

  test('tout nombre français de 1 à 9999 se relit', () => {
    const wrong = [];
    for (let n = 1; n < 10_000; n++) if (readNumbers(plain(frenchNumber(n)), 'fr') !== String(n)) wrong.push([n, readNumbers(plain(frenchNumber(n)), 'fr')]);
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  test('tout vol de quatre chiffres se relit, en français comme en anglais', () => {
    const wrong = [];
    for (let n = 1000; n < 10_000; n++) {
      const digits = String(n);
      for (const [words, language] of [[frenchFlightNumber(digits), 'fr'], [groupedFlightNumber(digits), 'en'], [spell(digits, 'en'), 'en'], [spell(digits, 'fr'), 'fr']] as const) {
        // Se prononcent pareil : 3085 et 3425 (« trente quatre vingt cinq »), 6012 et 72 (« soixante douze »).
        if (/(vingts?|e) quatre-vingt|^(soixante|quatre-vingts) (dix|onze|[a-z]+ze$)/.test(words)) continue;
        const read = readNumbers(plain(words), language);
        if (read !== digits) wrong.push([words, read]);
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  test.each([
    ['cap zero sept zero', 'fr', 'cap 070'], ['cap deux cent dix', 'fr', 'cap 210'], ['quatre mille pieds', 'fr', '4000 pieds'], ['mille cinq cents', 'fr', '1500'],
    ['one two thousand', 'en', '12000'], ['three thousand five hundred', 'en', '3500'], ['heading two seven zero', 'en', 'heading 270'], ['heading three hundred', 'en', 'heading 300'],
    ['4 mille pieds', 'fr', '4000 pieds'], ['one 1 thousand', 'en', '11000'], ['niveau huit zero', 'fr', 'niveau 80'],
  ] as const)('« %s »', (words, language, expected) => expect(readNumbers(words, language)).toBe(expected));
});
