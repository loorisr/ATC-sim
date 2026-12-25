// Construit src/data/<OACI>.json (aéroport), .map.json (fond de carte) et .minimums.json (altitudes minimales)
// à partir de sources ouvertes. Usage : npm run data [-- LFMN LFBO]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { contours } from 'd3-contour';
import { PNG } from 'pngjs';
import { greatCircle, project, unproject } from '../src/core/geo.ts';
import { AIRAC, AIRPORTS, MAP_HALF_NM } from './airports.mjs';
import { EAIP, get, ROOT, simplify } from './lib.mjs';

const round = (v, d) => Number(v.toFixed(d));

function dms(text) {
  const m = /(\d+)°(\d+)'([\d.]+)"([NSEW])/.exec(text.replaceAll("''", '"').replaceAll(' ', ''));
  if (!m) throw new Error(`Coordonnée illisible : ${text}`);
  const v = Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600;
  return round(m[4] === 'S' || m[4] === 'W' ? -v : v, 6);
}

/** Tous les points (5 lettres) et moyens radio publiés par le SIA. */
async function loadFixes() {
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

function pairRunways(ends) {
  const flip = { L: 'R', R: 'L', C: 'C' };
  const out = [];
  for (const a of ends.values()) {
    const num = parseInt(a.id, 10);
    if (num > 18) continue;
    const other = String(num + 18).padStart(2, '0') + (flip[a.id.slice(2)] ?? '');
    const b = ends.get(other);
    if (!b) throw new Error(`Piste ${a.id} sans extrémité ${other}`);
    out.push([a, b]);
  }
  return out;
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

/* ---------- Fond de carte ---------- */

async function loadElevation(arp, zoom, h) {
  const n = 2 ** zoom;
  const tileXY = ({ lat, lon }) => {
    const s = Math.sin((lat * Math.PI) / 180);
    return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
  };
  const corners = [[-h, -h], [-h, h], [h, -h], [h, h], [0, h], [0, -h]].map(([x, y]) => tileXY(unproject({ x, y }, arp)));
  const [x0, x1] = [Math.min(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[0]))].map(Math.floor);
  const [y0, y1] = [Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[1]))].map(Math.floor);
  const jobs = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) jobs.push([x, y]);
  const tiles = new Map();
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      for (let job; (job = jobs.pop()); ) {
        const [x, y] = job;
        const png = PNG.sync.read(await get(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${x}/${y}.png`));
        tiles.set(`${x}/${y}`, png.data);
      }
    }),
  );
  return (p) => {
    const [tx, ty] = tileXY(p);
    const data = tiles.get(`${Math.floor(tx)}/${Math.floor(ty)}`);
    if (!data) return 0;
    const i = 4 * (Math.floor((ty % 1) * 256) * 256 + Math.floor((tx % 1) * 256));
    return data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768;
  };
}

function sampleGrid(elevation, arp, step, half) {
  const size = Math.round((2 * half) / step);
  const values = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const p = { x: -half + (i + 0.5) * step, y: half - (j + 0.5) * step };
      values[j * size + i] = elevation(unproject(p, arp));
    }
  }
  return { size, step, half, values };
}

function smooth({ size, step, half, values }, passes) {
  let src = values;
  for (let pass = 0; pass < passes; pass++) {
    const out = new Float32Array(src.length);
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        let sum = 0;
        for (let dj = -1; dj <= 1; dj++) {
          for (let di = -1; di <= 1; di++) {
            sum += src[Math.min(size - 1, Math.max(0, j + dj)) * size + Math.min(size - 1, Math.max(0, i + di))];
          }
        }
        out[j * size + i] = sum / 9;
      }
    }
    src = out;
  }
  return { size, step, half, values: src };
}

/** Centièmes de NM, à plat : [x0, y0, x1, y1, …]. */
const pack = (points) => points.flatMap(([x, y]) => [Math.round(x * 100), Math.round(y * 100)]);

function area(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return Math.abs(sum / 2);
}

function contourRings({ size, step, half, values }, threshold, tolerance, minArea) {
  const shape = contours().size([size, size]).contour(values, threshold);
  return shape.coordinates
    .flat()
    .map((ring) => ring.map(([gx, gy]) => [gx * step - half, half - gy * step]))
    .filter((ring) => area(ring) >= minArea)
    .map((ring) => pack(simplify(ring, tolerance)));
}

async function loadRivers(names, arp, half) {
  const sw = unproject({ x: -half, y: -half }, arp);
  const ne = unproject({ x: half, y: half }, arp);
  const list = names.map((n) => `'${n.replaceAll("'", "''")}'`).join(',');
  const url = `https://data.geopf.fr/wfs/ows?${new URLSearchParams({
    SERVICE: 'WFS',
    VERSION: '2.0.0',
    REQUEST: 'GetFeature',
    TYPENAMES: 'BDCARTO_V5:cours_d_eau',
    OUTPUTFORMAT: 'application/json',
    SRSNAME: 'EPSG:4326',
    CQL_FILTER: `toponyme IN (${list})`,
  })}`;
  const { features } = JSON.parse((await get(url)).toString('utf8'));
  const inside = ([lon, lat]) => lon > sw.lon && lon < ne.lon && lat > sw.lat && lat < ne.lat;
  const lines = [];
  for (const { geometry } of features) {
    for (const line of geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates) {
      let run = [];
      const flush = () => {
        const s = simplify(run, 0.06);
        if (s.length > 1) lines.push(pack(s));
        run = [];
      };
      for (const c of line) {
        if (!inside(c)) { flush(); continue; }
        const p = project({ lon: c[0], lat: c[1] }, arp);
        run.push([p.x, p.y]);
      }
      flush();
    }
  }
  return lines;
}

async function buildMap(spec, arp, elevation) {
  const half = MAP_HALF_NM;
  const map = { land: null, relief: [], rivers: await loadRivers(spec.rivers, arp, half) };
  if (spec.sea) map.land = contourRings(sampleGrid(elevation, arp, 0.07, half), 0.5, 0.035, 0.04);
  const coarse = smooth(sampleGrid(elevation, arp, 0.25, half), 3);
  for (const ft of [2000, 5000, 8000]) {
    const rings = contourRings(coarse, ft / 3.28084, 0.12, 2);
    if (rings.length) map.relief.push({ ft, rings });
  }
  return map;
}

/* ---------- Altitudes minimales ---------- */

const FALLBACK_STEP = 5;

/**
 * Secteurs publiés par le SIA, du plus petit au plus grand (les petits sont imbriqués dans les grands).
 * Ailleurs, valeur calculée : point le plus haut à 3 NM à la ronde, plus 1000 ft (2000 ft en montagne).
 */
async function buildMinimums(spec, arp, elevation) {
  const { source, sectors } = JSON.parse(await readFile(`${ROOT}tools/mva/${spec.icao}.json`, 'utf8'));
  const size = (2 * MAP_HALF_NM) / FALLBACK_STEP;
  const values = [];
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let top = 0;
      for (let dy = -3; dy <= FALLBACK_STEP + 3; dy += 0.25) {
        for (let dx = -3; dx <= FALLBACK_STEP + 3; dx += 0.25) {
          const p = { x: -MAP_HALF_NM + i * FALLBACK_STEP + dx, y: MAP_HALF_NM - j * FALLBACK_STEP - dy };
          top = Math.max(top, elevation(unproject(p, arp)) * 3.28084);
        }
      }
      values.push(Math.max(15, Math.ceil((top + (top > 5000 ? 2000 : 1000)) / 500) * 5));
    }
  }
  const at = ([lat, lon]) => { const p = project({ lat, lon }, arp); return [p.x, p.y]; };
  return {
    source,
    sectors: sectors
      .map((s) => ({ altitude: s.altitude, label: pack([at(s.label)]), ring: s.ring.map(at) }))
      .toSorted((a, b) => area(a.ring) - area(b.ring))
      .map((s) => ({ ...s, ring: pack(s.ring) })),
    // Centaines de pieds, ligne par ligne depuis le nord-ouest.
    fallback: { half: MAP_HALF_NM, step: FALLBACK_STEP, values },
  };
}

/* ---------- Assemblage ---------- */

const only = process.argv.slice(2);
const allFixes = await loadFixes();
await mkdir(`${ROOT}src/data`, { recursive: true });

await Promise.all(
  AIRPORTS.filter((a) => only.length === 0 || only.includes(a.icao)).map(async (spec) => {
    const html = (await get(`${EAIP}FR-AD-2.${spec.icao}-fr-FR.html`)).toString('utf8');
    const { arp, magVar, runways } = parseAerodrome(html, spec.icao);
    const routes = JSON.parse(await readFile(`${ROOT}tools/routes/${spec.icao}.json`, 'utf8'));
    const fixes = resolveFixes(routes, spec, arp, allFixes);
    const airport = {
      icao: spec.icao,
      name: spec.name,
      shortName: spec.shortName,
      callsign: spec.callsign,
      frequency: spec.frequency,
      airac: AIRAC,
      arp,
      magVar,
      transitionAltitude: 5000,
      range: spec.range,
      runways,
      neighbours: await loadNeighbours(spec.neighbours),
      fixes,
      cities: spec.cities.map(([name, lat, lon]) => ({ name, lat, lon })),
      ils: Object.entries(spec.missed).map(([runway, missed]) => ({ runway, glide: 3, missed })),
      configs: spec.configs.map((c) => ({
        ...c,
        stars: Object.entries(routes[c.id]).map(([id, legs]) => ({ id, legs })),
      })),
    };
    const elevation = await loadElevation(arp, spec.terrainZoom, MAP_HALF_NM + 6);
    const map = await buildMap(spec, arp, elevation);
    const minimums = await buildMinimums(spec, arp, elevation);
    const json = JSON.stringify(airport, null, 1);
    const mapJson = JSON.stringify(map);
    await writeFile(`${ROOT}src/data/${spec.icao}.json`, `${json}\n`);
    await writeFile(`${ROOT}src/data/${spec.icao}.map.json`, `${mapJson}\n`);
    await writeFile(`${ROOT}src/data/${spec.icao}.minimums.json`, `${JSON.stringify(minimums)}\n`);
    console.log(`${spec.icao} : ${runways.length} pistes, ${Object.keys(fixes).length} points, carte ${Math.round(mapJson.length / 1024)} Ko`);
  }),
);
