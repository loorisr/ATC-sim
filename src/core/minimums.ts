import type { Point } from './geo.ts';

/** Forme des fichiers src/data/<OACI>.minimums.json. Coordonnées en centièmes de NM. */
export interface MinimumsData {
  source: string;
  /** Du plus petit au plus grand : le premier qui contient le point s'applique. */
  sectors: { altitude: number; label: number[]; ring: number[] }[];
  /** Hors secteurs publiés : valeurs déduites du relief, en centaines de pieds. */
  fallback: { half: number; step: number; values: number[] };
}

export interface Minimums {
  data: MinimumsData;
  /** Altitude minimale de guidage au radar, en pieds. */
  at(pos: Point): number;
}

export function loadMinimums(data: MinimumsData): Minimums {
  const sectors = data.sectors.map(({ altitude, ring }) => {
    const xs = ring.filter((_, i) => i % 2 === 0);
    const ys = ring.filter((_, i) => i % 2 === 1);
    return { altitude, xs, ys, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const };
  });
  const { half, step, values } = data.fallback;
  const size = Math.round((2 * half) / step);
  const cell = (v: number): number => Math.max(0, Math.min(size - 1, Math.floor(v / step)));
  return {
    data,
    at(pos) {
      const x = pos.x * 100;
      const y = pos.y * 100;
      for (const { altitude, xs, ys, box } of sectors) {
        if (x < box[0] || y < box[1] || x > box[2] || y > box[3]) continue;
        let inside = false;
        for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
          if (ys[i]! > y !== ys[j]! > y && x < ((xs[j]! - xs[i]!) * (y - ys[i]!)) / (ys[j]! - ys[i]!) + xs[i]!) inside = !inside;
        }
        if (inside) return altitude;
      }
      return values[cell(half - pos.y) * size + cell(pos.x + half)]! * 100;
    },
  };
}
