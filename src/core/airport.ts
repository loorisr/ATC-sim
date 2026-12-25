import { bearing, project, type LatLon, type Point } from './geo.ts';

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

/** Forme des fichiers src/data/<OACI>.json, produits par tools/build-data.mjs. */
export interface AirportData {
  icao: string;
  name: string;
  shortName: string;
  callsign: string;
  frequency: string | null;
  airac: string;
  arp: LatLon;
  magVar: number;
  transitionAltitude: number;
  /** Distances de prise en compte et de sortie du secteur, en NM. */
  range: { handover: number; exit: number };
  runways: RunwayEndData[][];
  neighbours: { airport: string; line: number[] }[];
  fixes: Record<string, LatLon & { kind: string }>;
  cities: ({ name: string } & LatLon)[];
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
}

export function loadAirport(data: AirportData): Airport {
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
  };
}
