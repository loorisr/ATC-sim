import { describe, expect, test } from 'vitest';
import { angleDiff, distance, greatCircle, norm360 } from '../src/core/geo.ts';
import { TERRAINS } from './helpers.ts';

describe.each(TERRAINS.map(({ data, map, airport }) => [data.icao, data, map, airport] as const))('%s', (_, data, map, airport) => {

  test('les arrivées correspondent aux routes et distances publiées, quand elles le sont', () => {
    const errors: string[] = [];
    for (const star of data.configs.flatMap((c) => c.stars)) {
      for (let i = 1; i < star.legs.length; i++) {
        const [from, to] = [star.legs[i - 1]!, star.legs[i]!];
        const { dist, track } = greatCircle(data.fixes[from.fix]!, data.fixes[to.fix]!);
        if (to.track === undefined) {
          // Sans valeur publiée, une étape démesurée trahirait un homonyme.
          if (dist > 200) errors.push(`${star.id} ${from.fix}-${to.fix} : ${dist.toFixed(0)} NM`);
          continue;
        }
        const off = Math.abs(angleDiff(track, to.track));
        // Quelques distances sont publiées arrondies au mille.
        const tolerance = Number.isInteger(to.dist) ? 0.5 : 0.2;
        if (off > 1 || Math.abs(dist - to.dist!) > tolerance) {
          errors.push(`${star.id} ${from.fix}-${to.fix} : ${track.toFixed(1)}°/${dist.toFixed(1)} au lieu de ${to.track}°/${to.dist}`);
        }
      }
    }
    expect(errors).toEqual([]);
  });

  test('les pistes ont une orientation conforme à leur numéro', () => {
    for (const end of airport.runways.values()) {
      const magnetic = norm360(end.course - airport.magVar);
      // Trois pistes parallèles ou plus se partagent des numéros voisins : à Roissy, Atlanta ou Los Angeles, l'écart grandit.
      const parallel = [...airport.runways.values()].filter((o) => Math.abs(angleDiff(o.course, end.course)) < 3).length;
      expect(Math.abs(angleDiff(magnetic, parseInt(end.id, 10) * 10))).toBeLessThan(parallel > 2 ? 15.5 : 7.5);
      expect(distance(end.end, end.threshold)).toBeLessThan(0.7);
    }
  });

  test('chaque configuration a ses pistes et ses arrivées', () => {
    for (const c of data.configs) {
      expect(c.landing.every((id) => airport.runways.has(id))).toBe(true);
      expect(c.stars.length).toBeGreaterThan(3);
    }
  });

  test('le fond de carte ne contient que des coordonnées valides', () => {
    const rings = [...(map.land ?? []), ...map.rivers, ...map.relief.flatMap((r) => r.rings)];
    expect(rings.length).toBeGreaterThan(0);
    for (const ring of rings) {
      expect(ring.length % 2).toBe(0);
      expect(ring.every((v) => Number.isFinite(v) && Math.abs(v) <= 13000)).toBe(true);
    }
  });
});
