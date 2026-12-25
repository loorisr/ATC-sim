// Données officielles françaises : AIP électronique du SIA, sous Licence ouverte 2.0.
import { readFile } from 'node:fs/promises';
import { greatCircle } from '../../src/core/geo.ts';
import { EAIP, get, pairRunways, ROOT, round } from '../lib.mjs';

export function dms(text) {
  const m = /(\d+)°(\d+)'([\d.]+)"([NSEW])/.exec(text.replaceAll("''", '"').replaceAll(' ', ''));
  if (!m) throw new Error(`Coordonnée illisible : ${text}`);
  const v = Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600;
  return round(m[4] === 'S' || m[4] === 'W' ? -v : v, 6);
}

let known;
/** Points et moyens radio publiés par le SIA, lus une seule fois. */
export const loadFixes = () => (known ??= readFixes());

/** Tous les points (5 lettres) et moyens radio publiés par le SIA. */
async function readFixes() {
  const [points, navaids] = await Promise.all(
    ['FR-ENR-4.4-fr-FR.html', 'FR-ENR-4.1-fr-FR.html'].map(async (f) => (await get(EAIP + f)).toString('utf8')),
  );
  const fixes = new Map();
  const scan = (html, idField, kindOf) => {
    const re = new RegExp(`\\.${idField}"[^>]*>([A-Z0-9]+)</span>`, 'g');
    for (const m of html.matchAll(re)) {
      const rest = html.slice(m.index, m.index + 2500);
      const lat = /GEO_LAT"[^>]*>([^<]+)</.exec(rest);
      const lon = /GEO_LONG"[^>]*>([^<]+)</.exec(rest);
      if (!lat || !lon) continue;
      const list = fixes.get(m[1]) ?? [];
      list.push({ lat: dms(lat[1]), lon: dms(lon[1]), kind: kindOf(html, m.index) });
      fixes.set(m[1], list);
    }
  };
  scan(points, 'CODE_IDENT', () => 'fix');
  scan(navaids, '(?:CODE_ID|CODE_NAV_ID)', () => 'navaid');
  return fixes;
}

function parseAerodrome(html, icao) {
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, '')
    .replace(/<[^>]+>/g, '|')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replace(/(\|\s*)+/g, '|')
    .replace(/\s+/g, ' ');
  const arp = /Position GEO ARP\|([^|]+)\|([^|]+)\|/.exec(text);
  const magVar = /Magnetic variation\|([\d.]+)°([EW])/.exec(text);
  if (!arp || !magVar) throw new Error(`${icao} : données générales introuvables`);
  const ends = new Map();
  const re = /\|(\d\d[LRC]?)\|(\d{3}\.\d+)\|\(\d+\)\|(\d+)\|x \|\d+\|.{0,120}?(\d+°\d+'[\d.]+"[NS])\|(\d+°\d+'[\d.]+"[EW])\|(?:\( ?\|(\d+°\d+'[\d.]+"[NS])\|(\d+°\d+'[\d.]+"[EW])\|)?.{0,60}?THR : \|([\d.]+)/g;
  for (const m of text.matchAll(re)) {
    const end = { id: m[1], lat: dms(m[4]), lon: dms(m[5]), elevation: Math.round(Number(m[8])) };
    // Seuil décalé : c'est lui que visent les atterrissages.
    if (m[6]) end.landing = { lat: dms(m[6]), lon: dms(m[7]) };
    ends.set(m[1], end);
  }
  return {
    arp: { lat: dms(arp[1]), lon: dms(arp[2]) },
    magVar: round(Number(magVar[1]) * (magVar[2] === 'W' ? -1 : 1), 2),
    runways: pairRunways(ends),
  };
}

async function loadNeighbours(ids) {
  const out = [];
  for (const id of ids) {
    const { runways } = parseAerodrome((await get(`${EAIP}FR-AD-2.${id}-fr-FR.html`)).toString('utf8'), id);
    for (const [a, b] of runways) out.push({ airport: id, line: [a.lat, a.lon, b.lat, b.lon] });
  }
  return out;
}

/** Rattache chaque point d'une route à ses coordonnées ; l'homonyme le plus proche de l'aéroport l'emporte. */
function resolveFixes(routes, spec, arp, all) {
  const fixes = {};
  for (const stars of Object.values(routes)) {
    for (const leg of Object.values(stars).flat()) {
      const extra = spec.extraFixes[leg.fix];
      if (extra) {
        fixes[leg.fix] = { lat: dms(extra[0]), lon: dms(extra[1]), kind: 'fix' };
        continue;
      }
      const near = (all.get(leg.fix) ?? []).toSorted((p, q) => greatCircle(arp, p).dist - greatCircle(arp, q).dist)[0];
      if (!near) throw new Error(`${spec.icao} : point ${leg.fix} introuvable dans l'AIP`);
      fixes[leg.fix] = near;
    }
  }
  return fixes;
}

export async function loadSia(spec) {
  const html = (await get(`${EAIP}FR-AD-2.${spec.icao}-fr-FR.html`)).toString('utf8');
  const { arp, magVar, runways } = parseAerodrome(html, spec.icao);
  const routes = JSON.parse(await readFile(`${ROOT}tools/routes/${spec.icao}.json`, 'utf8'));
  return {
    arp,
    magVar,
    transitionAltitude: 5000,
    runways,
    neighbours: await loadNeighbours(spec.neighbours),
    fixes: resolveFixes(routes, spec, arp, await loadFixes()),
    routes,
    glide: () => 3,
    sectors: JSON.parse(await readFile(`${ROOT}tools/mva/${spec.icao}.json`, 'utf8')),
  };
}
