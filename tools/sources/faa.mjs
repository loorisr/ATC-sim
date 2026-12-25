// Données officielles des États-Unis, dans le domaine public :
// CIFP (procédures codées, format ARINC 424-18) et altitudes minimales de guidage (AIXM 5.1).
import { mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AIRAC } from '../airports.mjs';
import { CACHE, cachePath, get, pairRunways, round } from '../lib.mjs';

const CYCLE = AIRAC.slice(2).replaceAll('-', '');
const CIFP = `https://aeronav.faa.gov/Upload_313-d/cifp/CIFP_${CYCLE}.zip`;
const MVA = 'https://aeronav.faa.gov/MVA_Charts/aixm/';
const FT_PER_DEGREE = 364_567;

/** Champ ARINC 424, colonnes comptées à partir de 1 comme dans la norme. */
const col = (line, from, to = from) => line.slice(from - 1, to).trim();

function coordinates(line, from = 0) {
  const m = /([NS])(\d{2})(\d{2})(\d{4})([EW])(\d{3})(\d{2})(\d{4})/.exec(line.slice(from));
  if (!m) return null;
  const angle = (sign, d, min, s) => round((Number(d) + Number(min) / 60 + Number(s) / 360_000) * (sign === 'S' || sign === 'W' ? -1 : 1), 6);
  return { lat: angle(m[1], m[2], m[3], m[4]), lon: angle(m[5], m[6], m[7], m[8]) };
}

/** « 05000 », « FL240 » : en pieds. */
const altitude = (text) => (text ? Number(text.startsWith('FL') ? `${text.slice(2)}00` : text) : undefined);

let cifp;
async function records() {
  cifp ??= (async () => {
    await get(CIFP);
    const dir = `${CACHE}cifp-${CYCLE}/`;
    if (!existsSync(`${dir}FAACIFP18`)) {
      await mkdir(dir, { recursive: true });
      await promisify(execFile)('unzip', ['-oq', cachePath(CIFP), 'FAACIFP18', '-d', dir]);
    }
    const byAirport = new Map();
    const points = new Map();
    for (const line of (await readFile(`${dir}FAACIFP18`, 'latin1')).split('\n')) {
      if (line[0] !== 'S') continue;
      const section = line[4];
      const airport = col(line, 7, 10);
      if (section === 'P') {
        if (!byAirport.has(airport)) byAirport.set(airport, []);
        byAirport.get(airport).push(line);
      }
      const isPoint = section === 'D' || line.slice(4, 6) === 'EA' || (section === 'P' && line[12] === 'C');
      const pos = isPoint && coordinates(line, 30);
      if (!pos) continue;
      const kind = section === 'D' ? 'navaid' : 'fix';
      // Clé : nom, région et section ; les points terminaux sont propres à leur aéroport.
      const key = [col(line, 14, 18), col(line, 20, 21), section === 'P' ? airport : section].join('/');
      if (!points.has(key)) points.set(key, { ...pos, kind });
    }
    return { byAirport, points };
  })();
  return cifp;
}

function runwaysOf(lines) {
  const ends = new Map();
  // Hydravions (04W…) exclus : ces plans d'eau n'ont pas toujours deux extrémités décrites.
  for (const line of lines.filter((l) => l[12] === 'G' && l[17] !== 'W')) {
    const tail = /[EW]\d{9}\s+(?:[+-]\d{4,5})?\s*[+-]\d{5}(\d{5}|-\d{4})(\d{4})/.exec(line);
    ends.set(col(line, 16, 18), {
      id: col(line, 16, 18), ...coordinates(line), elevation: Number(tail?.[1] ?? 0), displaced: Number(tail?.[2] ?? 0),
    });
  }
  const pairs = pairRunways(ends);
  // La norme donne le seuil d'atterrissage : on recule de la longueur décalée pour retrouver le bout de piste.
  return pairs.map(([a, b]) => [[a, b], [b, a]].map(([end, other]) => {
    const { id, elevation, displaced } = end;
    const landing = { lat: end.lat, lon: end.lon };
    if (!displaced) return { id, ...landing, elevation };
    const k = Math.cos((end.lat * Math.PI) / 180);
    const [dy, dx] = [end.lat - other.lat, (end.lon - other.lon) * k];
    const f = displaced / FT_PER_DEGREE / Math.hypot(dx, dy);
    return { id, lat: round(end.lat + dy * f, 6), lon: round(end.lon + (dx / k) * f, 6), elevation, landing };
  }));
}

/** Toutes les arrivées d'un terrain : { nom: { transitions, common, runways } }, chaque branche étant une liste d'étapes. */
export async function arrivals(icao) {
  const { byAirport, points } = await records();
  const stars = {};
  for (const line of byAirport.get(icao).filter((l) => l[12] === 'E')) {
    const fix = col(line, 30, 34);
    const [region, section] = [col(line, 35, 36), line.slice(36, 38)];
    const point = points.get([fix, region, section[0] === 'P' ? icao : section[0]].join('/'));
    const star = (stars[col(line, 14, 19)] ??= { transitions: {}, common: [], runways: {} });
    const branch = col(line, 21, 25);
    const list = '14'.includes(line[19]) ? (star.transitions[branch] ??= [])
      : '25'.includes(line[19]) && !branch.startsWith('RW') ? star.common
        : (star.runways[branch] ??= []);
    // Sans point rejoint en ligne directe (TF, IF, CF, DF), la suite se fait au radar.
    if (!point || !['IF', 'TF', 'CF', 'DF'].includes(col(line, 48, 49))) continue;
    const [first, second, code] = [altitude(col(line, 85, 89)), altitude(col(line, 90, 94)), line[82]];
    const ias = Number(col(line, 100, 102)) || undefined;
    const leg = { fix, pos: point };
    if (code === 'B') Object.assign(leg, { min: second, max: first });
    else if (code === '+') leg.min = first;
    else if (code === '-') leg.max = first;
    else if (first) Object.assign(leg, { min: first, max: first });
    if (ias) leg.ias = ias;
    list.push(leg);
  }
  return stars;
}

function routeOf(stars, [id, transition, runway], landing) {
  const key = Object.keys(stars).find((k) => k.replace(/\d$/, '') === id);
  if (!key) throw new Error(`Arrivée ${id} introuvable dans le CIFP`);
  const star = stars[key];
  const branch = Object.keys(star.runways).find((r) => {
    const served = r.slice(2);
    return (runway ? [runway] : landing).some((l) => l === served || (served.endsWith('B') && l.slice(0, 2) === served.slice(0, 2)));
  });
  if (transition && !star.transitions[transition]) throw new Error(`${key} : transition ${transition} inconnue (${Object.keys(star.transitions)})`);
  const legs = [];
  for (const leg of [...(star.transitions[transition] ?? []), ...star.common, ...(star.runways[branch] ?? [])]) {
    const last = legs.at(-1);
    if (last?.fix === leg.fix) Object.assign(last, leg);
    else legs.push({ ...leg });
  }
  return [key, legs];
}

export async function loadFaa(spec) {
  const { byAirport } = await records();
  const lines = byAirport.get(spec.icao);
  const main = lines.find((l) => l[12] === 'A');
  const stars = await arrivals(spec.icao);
  const fixes = {};
  const routes = {};
  for (const config of spec.configs) {
    routes[config.id] = Object.fromEntries(config.arrivals.map((choice) => {
      const [name, legs] = routeOf(stars, choice, config.landing);
      // Deux transitions d'une même arrivée : on les distingue par le point d'entrée.
      const twice = config.arrivals.filter(([id]) => id === choice[0]).length > 1;
      return [twice ? `${choice[1]} ${name}` : name, legs.map(({ pos, ...leg }) => {
        fixes[leg.fix] = pos;
        return leg;
      })];
    }));
  }
  const glides = new Map(lines.filter((l) => l[12] === 'I').map((l) => {
    const glide = /[NS]\d{8}[EW]\d{9}\d{4}.\d{8}(\d{3})[EW]\d{4}/.exec(l);
    return [col(l, 28, 32).replace('RW', ''), glide ? Number(glide[1]) / 100 : null];
  }));
  return {
    arp: coordinates(main),
    magVar: round(Number(/[EW]\d{9}([EW])(\d{4})/.exec(main)[2]) / 10 * (/[EW]\d{9}W/.test(main) ? -1 : 1), 1),
    transitionAltitude: 18_000,
    runways: runwaysOf(lines),
    neighbours: spec.neighbours.flatMap((id) => runwaysOf(byAirport.get(id)).map(([a, b]) => ({ airport: id, line: [a.lat, a.lon, b.lat, b.lon] }))),
    fixes,
    routes,
    glide: (runway) => {
      if (!glides.get(runway)) throw new Error(`${spec.icao} : pas d'ILS complet en ${runway}`);
      return glides.get(runway);
    },
    sectors: await loadMva(spec.mva),
  };
}

/** Secteurs d'altitude minimale de guidage. Les trous sont comblés par les secteurs voisins, plus petits. */
async function loadMva(file) {
  const xml = (await get(`${MVA}${file}.xml`)).toString('utf8');
  const sectors = [];
  for (const [, airspace] of xml.matchAll(/<ns3:Airspace [\s\S]*?>([\s\S]*?)<\/ns3:Airspace>/g)) {
    const limit = /minimumLimit uom="FT">(\d+)</.exec(airspace);
    const outline = /<ns1:exterior>[\s\S]*?<ns1:posList>([^<]+)</.exec(airspace);
    if (!limit || !outline) continue;
    const values = outline[1].trim().split(/\s+/).map(Number);
    const ring = [];
    for (let i = 0; i < values.length; i += 2) ring.push([values[i + 1], values[i]]);
    sectors.push({ altitude: Number(limit[1]), ring });
  }
  if (sectors.length === 0) throw new Error(`${file} : aucun secteur lu`);
  return { source: `FAA, Minimum Vectoring Altitudes, ${file.split('_')[0]}`, sectors };
}
