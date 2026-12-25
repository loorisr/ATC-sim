import type { AirportData, MapData } from '../core/airport.ts';
import type { MinimumsData } from '../core/minimums.ts';

/** Ordre du menu. */
const ORDER = ['LFMN', 'LFBO', 'LFPG', 'LSGG', 'EGLL', 'KJFK', 'KATL', 'KLAX', 'KSFO', 'PHNL'];

const icaoOf = (path: string): string => path.slice(2, 6);
const main = import.meta.glob<AirportData>('./????.json', { eager: true, import: 'default' });
// Cartes et altitudes minimales pèsent lourd : on ne télécharge que celles du terrain choisi.
const maps = import.meta.glob<MapData>('./*.map.json', { import: 'default' });
const minimums = import.meta.glob<MinimumsData>('./*.minimums.json', { import: 'default' });

export const AIRPORTS: readonly AirportData[] = Object.values(main).toSorted((a, b) => ORDER.indexOf(a.icao) - ORDER.indexOf(b.icao));

function pick<T>(files: Record<string, () => Promise<T>>, icao: string): Promise<T> {
  const path = Object.keys(files).find((p) => icaoOf(p) === icao);
  if (!path) throw new Error(`Données de ${icao} introuvables`);
  return files[path]!();
}

export async function loadGround(icao: string): Promise<{ map: MapData; minimums: MinimumsData }> {
  const [map, min] = await Promise.all([pick(maps, icao), pick(minimums, icao)]);
  return { map, minimums: min };
}
