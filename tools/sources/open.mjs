// Terrains dont l'AIP n'est pas réutilisable librement : pistes et balises d'OurAirports (domaine public),
// points voisins publiés par le SIA. Les coordonnées sont réelles ; les arrivées sont simplifiées.
import { greatCircle } from '../../src/core/geo.ts';
import { get, pairRunways } from '../lib.mjs';
import { loadFixes } from './sia.mjs';

const BASE = 'https://davidmegginson.github.io/ourairports-data/';
const FT_PER_DEGREE = 364_567;

async function table(name) {
  const [head, ...rows] = (await get(`${BASE}${name}.csv`)).toString('utf8').trim().split('\n').map((line) =>
    [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => m[1] ?? m[2]));
  return rows.map((r) => Object.fromEntries(head.map((k, i) => [k, r[i] ?? ''])));
}

function runwaysOf(rows, icao) {
  const ends = new Map();
  for (const r of rows.filter((x) => x.airport_ident === icao && x.closed === '0' && x.surface !== 'GRS')) {
    const read = (s) => ({ id: r[`${s}_ident`], lat: Number(r[`${s}_latitude_deg`]), lon: Number(r[`${s}_longitude_deg`]),
      elevation: Number(r[`${s}_elevation_ft`]), displaced: Number(r[`${s}_displaced_threshold_ft`]) });
    const [a, b] = [read('le'), read('he')];
    for (const [end, other] of [[a, b], [b, a]]) {
      const { displaced, ...data } = end;
      if (displaced) {
        const k = Math.cos((end.lat * Math.PI) / 180);
        const [dy, dx] = [other.lat - end.lat, (other.lon - end.lon) * k];
        const f = displaced / FT_PER_DEGREE / Math.hypot(dx, dy);
        data.landing = { lat: Number((end.lat + dy * f).toFixed(6)), lon: Number((end.lon + (dx / k) * f).toFixed(6)) };
      }
      ends.set(end.id, data);
    }
  }
  return pairRunways(ends);
}

/** Noms absents d'OurAirports, ou qui y ont perdu leurs accents. */
const BEACON_NAMES = { MUS: "Nice Côte d'Azur", LMB: 'Lembeye', EPL: 'Épinal', SPR: 'Saint-Prex' };

/** Ajoute aux balises leur nom en clair, celui qu'on prononce à la radio. */
export async function nameBeacons(fixes) {
  const navaids = await table('navaids');
  return Object.fromEntries(Object.entries(fixes).map(([id, fix]) => {
    if (fix.kind !== 'navaid') return [id, fix];
    const beacon = navaids.find((n) => n.ident === id
      && greatCircle(fix, { lat: Number(n.latitude_deg), lon: Number(n.longitude_deg) }).dist < 10);
    const name = BEACON_NAMES[id] ?? beacon?.name;
    return [id, name ? { ...fix, name } : fix];
  }));
}

export async function loadOpen(spec) {
  const [airports, runways, navaids, published] = await Promise.all([table('airports'), table('runways'), table('navaids'), loadFixes()]);
  const main = airports.find((a) => a.ident === spec.icao);
  const arp = { lat: Number(main.latitude_deg), lon: Number(main.longitude_deg) };
  const find = (name) => {
    const beacons = navaids.filter((n) => n.ident === name && n.type.startsWith('VOR'))
      .map((n) => ({ lat: Number(n.latitude_deg), lon: Number(n.longitude_deg), kind: 'navaid' }));
    const near = [...beacons, ...(published.get(name) ?? [])]
      .map((p) => ({ p, dist: greatCircle(arp, p).dist })).toSorted((a, b) => a.dist - b.dist)[0];
    if (!near || near.dist > 130) throw new Error(`${spec.icao} : point ${name} introuvable`);
    return near.p;
  };
  const fixes = {};
  const routes = {};
  for (const { id, arrivals } of spec.configs) {
    routes[id] = Object.fromEntries(arrivals.map((names) => {
      const legs = names.map((n) => (typeof n === 'string' ? { fix: n } : n));
      for (const { fix } of legs) fixes[fix] = find(fix);
      return [`${legs[0].fix}-${legs.at(-1).fix}`, legs];
    }));
  }
  return {
    arp,
    magVar: spec.magVar,
    transitionAltitude: spec.transitionAltitude,
    runways: runwaysOf(runways, spec.icao),
    neighbours: spec.neighbours.flatMap((id) => runwaysOf(runways, id).map(([a, b]) => ({ airport: id, line: [a.lat, a.lon, b.lat, b.lon] }))),
    fixes,
    routes,
    glide: () => 3,
    sectors: { source: 'Calculées d’après le relief' },
  };
}
