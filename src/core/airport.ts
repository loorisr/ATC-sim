import { bearing, norm360, project, type LatLon, type Point } from './geo.ts';
import type { Ils, Turn } from './ils.ts';
import { loadMinimums, type Minimums, type MinimumsData } from './minimums.ts';

export interface StarLeg {
  fix: string;
  /** Route vraie et distance publiées depuis le point précédent. */
  track?: number;
  dist?: number;
  /** Contraintes publiées, en pieds. */
  min?: number;
  max?: number;
  /** Vitesse indiquée maximale, en nœuds. */
  ias?: number;
}

export interface Star {
  id: string;
  legs: StarLeg[];
}

interface RunwayEndData extends LatLon {
  id: string;
  elevation: number;
  landing?: LatLon;
}

/** « fr » : français et anglais selon l'équipage ; « icao » : anglais britannique ; « faa » : anglais des États-Unis. */
export type Dialect = 'fr' | 'icao' | 'faa';

interface Unit {
  fr?: string;
  en: string;
  frequency: string;
}

/** Forme des fichiers src/data/<OACI>.json, produits par tools/build-data.mjs. */
export interface AirportData {
  icao: string;
  name: string;
  shortName: string;
  country: string;
  /** Points et pistes réels, mais arrivées tracées pour le jeu. */
  simplified?: boolean;
  phraseology: Dialect;
  /** Indicatifs radio ; `fr` seulement là où le contrôle parle aussi français. */
  facility: Unit;
  tower: Unit;
  airac: string;
  arp: LatLon;
  magVar: number;
  transitionAltitude: number;
  /** Distances de prise en compte et de sortie du secteur, en NM. */
  range: { handover: number; exit: number };
  runways: RunwayEndData[][];
  neighbours: { airport: string; line: number[] }[];
  /** `name` : nom en clair d'une balise, celui qu'on prononce. */
  fixes: Record<string, LatLon & { kind: string; name?: string }>;
  cities: ({ name: string } & LatLon)[];
  /** Cap de remise de gaz magnétique, absent si elle se fait dans l'axe. */
  ils: { runway: string; glide: number; missed: { altitude: number; heading?: number; turn?: Turn } }[];
  configs: { id: string; label: string; landing: string[]; stars: Star[] }[];
}

/** Fond de carte : polygones et lignes à plat [x0, y0, x1, y1, …], en centièmes de NM. */
export interface MapData {
  land: number[][] | null;
  relief: { ft: number; rings: number[][] }[];
  rivers: number[][];
}

export interface RunwayEnd {
  id: string;
  /** Seuil utilisable à l'atterrissage (décalé s'il y a lieu). */
  threshold: Point;
  /** Extrémité physique de la piste. */
  end: Point;
  /** Route vraie d'atterrissage. */
  course: number;
  elevation: number;
}

export interface Fix {
  name: string;
  kind: string;
  pos: Point;
}

export interface Airport {
  data: AirportData;
  magVar: number;
  runways: Map<string, RunwayEnd>;
  strips: [Point, Point][];
  neighbours: [Point, Point][];
  fixes: Map<string, Fix>;
  cities: { name: string; pos: Point }[];
  ils: Map<string, Ils>;
  minimums: Minimums;
}

export function loadAirport(data: AirportData, minimums: MinimumsData): Airport {
  const at = (p: LatLon): Point => project(p, data.arp);
  const runways = new Map<string, RunwayEnd>();
  const strips: [Point, Point][] = [];
  for (const [a, b] of data.runways as [RunwayEndData, RunwayEndData][]) {
    const pa = at(a);
    const pb = at(b);
    strips.push([pa, pb]);
    const add = (e: RunwayEndData, from: Point, to: Point): void => {
      const threshold = e.landing ? at(e.landing) : from;
      runways.set(e.id, { id: e.id, threshold, end: from, course: bearing(from, to), elevation: e.elevation });
    };
    add(a, pa, pb);
    add(b, pb, pa);
  }
  return {
    data,
    magVar: data.magVar,
    runways,
    strips,
    neighbours: data.neighbours.map(({ line: [la, lo, lb, lp] }) => [
      at({ lat: la!, lon: lo! }),
      at({ lat: lb!, lon: lp! }),
    ]),
    fixes: new Map(Object.entries(data.fixes).map(([name, f]) => [name, { name, kind: f.kind, pos: at(f) }])),
    cities: data.cities.map((c) => ({ name: c.name, pos: at(c) })),
    ils: new Map(data.ils.map(({ runway, glide, missed }) => {
      const { threshold, course, elevation } = runways.get(runway)!;
      const heading = missed.heading === undefined ? null : norm360(missed.heading + data.magVar);
      return [runway, { runway, course, threshold, elevation, glide, missed: { altitude: missed.altitude, heading, turn: missed.turn ?? null } }];
    })),
    minimums: loadMinimums(minimums),
  };
}
