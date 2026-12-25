import { expect, test } from 'vitest';
import { angleDiff, bearing, distance, formatHeading, project, unproject } from '../src/core/geo.ts';

test("l'écart d'angle prend le plus court chemin", () => {
  expect(angleDiff(350, 10)).toBe(20);
  expect(angleDiff(10, 350)).toBe(-20);
  expect(angleDiff(0, 180)).toBe(180);
});

test('un cap nord s’écrit 360', () => {
  expect(formatHeading(0)).toBe('360');
  expect(formatHeading(359.7)).toBe('360');
  expect(formatHeading(5)).toBe('005');
});

test('la projection est réversible', () => {
  const nice = { lat: 43.665, lon: 7.215 };
  const p = { lat: 44.4953, lon: 5.0714 };
  const back = unproject(project(p, nice), nice);
  expect(back.lat).toBeCloseTo(p.lat, 6);
  expect(back.lon).toBeCloseTo(p.lon, 6);
});

test('une minute de latitude vaut un mille, plein nord', () => {
  const p = project({ lat: 44, lon: 7 }, { lat: 43, lon: 7 });
  expect(distance({ x: 0, y: 0 }, p)).toBeCloseTo(60, 0);
  expect(bearing({ x: 0, y: 0 }, p)).toBeCloseTo(0, 6);
});
