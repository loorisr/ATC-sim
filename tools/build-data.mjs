// Construit src/data/<OACI>.json (aéroport), .map.json (fond de carte) et .minimums.json (altitudes minimales)
// à partir de sources ouvertes. Usage : npm run data [-- LFMN LFBO]
import { mkdir, writeFile } from 'node:fs/promises';
import { contours } from 'd3-contour';
import { PNG } from 'pngjs';
import { project, unproject } from '../src/core/geo.ts';
import { AIRAC, AIRPORTS, MAP_HALF_NM } from './airports.mjs';
import { get, ROOT, simplify } from './lib.mjs';
import { loadFaa } from './sources/faa.mjs';
import { loadOpen, nameBeacons } from './sources/open.mjs';
import { loadSia } from './sources/sia.mjs';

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

const quote = (n) => `'${n.replaceAll("'", "''")}'`;

async function ign(layer, filter) {
  const url = `https://data.geopf.fr/wfs/ows?${new URLSearchParams({
    SERVICE: 'WFS',
    VERSION: '2.0.0',
    REQUEST: 'GetFeature',
    TYPENAMES: `BDCARTO_V5:${layer}`,
    OUTPUTFORMAT: 'application/json',
    SRSNAME: 'EPSG:4326',
    CQL_FILTER: filter,
  })}`;
  return JSON.parse((await get(url)).toString('utf8')).features;
}

/** Hors de France : Natural Earth, au 1:10 000 000 (domaine public). */
async function naturalEarth(names) {
  const out = [];
  for (const layer of ['rivers_lake_centerlines', 'lakes']) {
    const url = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_${layer}.geojson`;
    out.push(...JSON.parse((await get(url)).toString('utf8')).features.filter((f) => names.includes(f.properties.name)));
  }
  return out;
}

/** Cours d'eau et rives des lacs, sous forme de lignes. */
async function loadWater({ rivers, lakes, naturalEarth: world }, arp, half) {
  const sw = unproject({ x: -half, y: -half }, arp);
  const ne = unproject({ x: half, y: half }, arp);
  const features = [
    ...(rivers.length ? await ign('cours_d_eau', `toponyme IN (${rivers.map(quote).join(',')})`) : []),
    ...(lakes ? await ign('plan_d_eau', lakes.map((n) => `toponyme ILIKE ${quote(n)}`).join(' OR ')) : []),
    ...(world ? await naturalEarth(world) : []),
  ];
  const onMap = ([lon, lat]) => lon > sw.lon && lon < ne.lon && lat > sw.lat && lat < ne.lat;
  const lines = [];
  for (const { geometry } of features) {
    const { type, coordinates } = geometry;
    for (const line of type === 'LineString' ? [coordinates] : type === 'MultiPolygon' ? coordinates.flat() : coordinates) {
      let run = [];
      const flush = () => {
        const s = simplify(run, 0.06);
        if (s.length > 1) lines.push(pack(s));
        run = [];
      };
      for (const c of line) {
        if (!onMap(c)) { flush(); continue; }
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
  const map = { land: null, relief: [], rivers: await loadWater(spec, arp, half) };
  if (spec.sea) map.land = contourRings(sampleGrid(elevation, arp, 0.07, half), 0.5, spec.coast ?? 0.035, spec.coast ? 0.15 : 0.04);
  const coarse = smooth(sampleGrid(elevation, arp, 0.25, half), 3);
  for (const ft of [2000, 5000, 8000]) {
    const rings = contourRings(coarse, ft / 3.28084, 0.12, 2);
    if (rings.length) map.relief.push({ ft, rings });
  }
  return map;
}

/* ---------- Altitudes minimales ---------- */

const FALLBACK_STEP = 5;

function inside([x, y], ring) {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [[ax, ay], [bx, by]] = [ring[i], ring[j]];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) odd = !odd;
  }
  return odd;
}

/** Endroit le plus dégagé d'un secteur : loin de ses bords et hors des secteurs plus petits qu'il contient. */
function labelPoint(ring, smaller) {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const nested = smaller.map((s) => s.ring).filter((r) => r.some(([x, y]) => x > x0 && x < x1 && y > y0 && y < y1));
  const edges = [ring, ...nested].flatMap((r) => r.map((p, i) => [p, r[(i + 1) % r.length]]));
  const clearance = ([x, y]) => Math.min(...edges.map(([[ax, ay], [bx, by]]) => {
    const [dx, dy] = [bx - ax, by - ay];
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy);
  }));
  let best = { at: ring[0], room: -1 };
  for (let i = 0.5; i < 24; i++) {
    for (let j = 0.5; j < 24; j++) {
      const p = [x0 + ((x1 - x0) * i) / 24, y0 + ((y1 - y0) * j) / 24];
      if (!inside(p, ring) || nested.some((r) => inside(p, r))) continue;
      const room = clearance(p);
      if (room > best.room) best = { at: p, room };
    }
  }
  return best.at;
}

const TERRAIN_LEVELS = [1500, 2000, 2500, 3000, 3500, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000, 14000, 16000, 18000];

/**
 * Sans secteurs publiés réutilisables, on en trace d'après le relief, avec la règle habituelle :
 * 1000 ft au-dessus du point le plus haut à 3 NM à la ronde, 2000 ft en montagne.
 */
function terrainSectors(elevation, arp) {
  const half = 80;
  const fine = 4; // points par mille
  const pad = 3;
  const n = 2 * (half + pad) * fine;
  const ground = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      ground[j * n + i] = elevation(unproject({ x: i / fine - half - pad, y: half + pad - j / fine }, arp)) * 3.28084;
    }
  }
  const size = 2 * half;
  const index = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let top = 0;
      const [ci, cj] = [(i + 0.5 + pad) * fine, (j + 0.5 + pad) * fine];
      for (let dj = -pad * fine; dj <= pad * fine; dj++) {
        for (let di = -pad * fine; di <= pad * fine; di++) {
          if (di * di + dj * dj <= (pad * fine) ** 2) top = Math.max(top, ground[(cj + dj) * n + ci + di] ?? 0);
        }
      }
      index[j * size + i] = TERRAIN_LEVELS.findIndex((level) => level >= top + (top > 5000 ? 2000 : 1000));
    }
  }
  const place = ([gx, gy]) => [gx - half, half - gy];
  // Falaises : plusieurs seuils y tracent presque la même limite. Une seule suffit, du côté le plus prudent.
  const peaks = [];
  const valleys = [];
  const merge = (list, ring, altitude, keepInner) => {
    const size = area(ring);
    const twin = list.find((s) => Math.abs(area(s.ring) - size) < 0.12 * area(s.ring) && inside(ring[0], s.ring) !== inside(s.ring[0], ring));
    if (!twin) list.push({ altitude, ring });
    else if (keepInner) Object.assign(twin, size < area(twin.ring) ? { ring, altitude } : {});
    else twin.altitude = Math.max(twin.altitude, altitude);
  };
  const lowest = index.reduce((a, b) => Math.min(a, b));
  for (let k = lowest + 1; k < TERRAIN_LEVELS.length; k++) {
    for (const [outer, ...holes] of contours().size([size, size]).contour(index, k - 0.5).coordinates) {
      merge(peaks, simplify(outer.map(place), 0.6), TERRAIN_LEVELS[k], false);
      for (const hole of holes) if (area(hole) > 4) merge(valleys, simplify(hole.map(place), 0.6), TERRAIN_LEVELS[k - 1], true);
    }
  }
  const base = [[-half, half], [half, half], [half, -half], [-half, -half], [-half, half]];
  return [{ altitude: TERRAIN_LEVELS[lowest], ring: base }, ...[...peaks, ...valleys].filter((s) => area(s.ring) > 5)];
}

/**
 * Secteurs publiés, du plus petit au plus grand (les petits sont imbriqués dans les grands).
 * Ailleurs, valeur calculée : point le plus haut à 3 NM à la ronde, plus 1000 ft (2000 ft en montagne).
 */
async function buildMinimums({ source, sectors: published }, arp, elevation) {
  const at = ([lat, lon]) => { const p = project({ lat, lon }, arp); return [p.x, p.y]; };
  const sectors = published
    ? published.map((s) => ({ altitude: s.altitude, label: s.label && at(s.label), ring: s.ring.map(at) }))
    : terrainSectors(elevation, arp);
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
  return {
    source,
    sectors: sectors
      // Certains fichiers couvrent toute une région : on ne garde que ce qui touche la carte.
      .filter(({ ring }) => ring.some(([x, y]) => Math.max(Math.abs(x), Math.abs(y)) < MAP_HALF_NM - 10))
      .toSorted((a, b) => area(a.ring) - area(b.ring))
      .map((s, i, all) => ({
        altitude: s.altitude,
        label: pack([s.label ?? labelPoint(s.ring, all.slice(0, i))]),
        ring: pack(simplify(s.ring, 0.03)),
      })),
    // Centaines de pieds, ligne par ligne depuis le nord-ouest.
    fallback: { half: MAP_HALF_NM, step: FALLBACK_STEP, values },
  };
}

/* ---------- Assemblage ---------- */

const SOURCES = { sia: loadSia, faa: loadFaa, open: loadOpen };
const only = process.argv.slice(2);
await mkdir(`${ROOT}src/data`, { recursive: true });

for (const spec of AIRPORTS.filter((a) => only.length === 0 || only.includes(a.icao))) {
  const { arp, magVar, transitionAltitude, runways, neighbours, fixes, routes, glide, sectors } = await SOURCES[spec.source](spec);
  const airport = {
    icao: spec.icao,
    name: spec.name,
    shortName: spec.shortName,
    country: spec.country,
    // Arrivées tracées pour le jeu entre des points réels, faute de données officielles réutilisables.
    ...(spec.source === 'open' && { simplified: true }),
    phraseology: spec.phraseology,
    facility: spec.facility,
    tower: spec.tower,
    airac: AIRAC,
    arp,
    magVar,
    transitionAltitude,
    range: spec.range,
    runways,
    neighbours,
    fixes: await nameBeacons(fixes),
    cities: spec.cities.map(([name, lat, lon]) => ({ name, lat, lon })),
    ils: Object.entries(spec.missed).map(([runway, missed]) => ({ runway, glide: glide(runway), missed })),
    configs: spec.configs.map(({ id, label, landing }) => ({
      id, label, landing, stars: Object.entries(routes[id]).map(([star, legs]) => ({ id: star, legs })),
    })),
  };
  const elevation = await loadElevation(arp, spec.terrainZoom, MAP_HALF_NM + 6);
  const map = await buildMap(spec, arp, elevation);
  const minimums = await buildMinimums(sectors, arp, elevation);
  const mapJson = JSON.stringify(map);
  await writeFile(`${ROOT}src/data/${spec.icao}.json`, `${JSON.stringify(airport, null, 1)}\n`);
  await writeFile(`${ROOT}src/data/${spec.icao}.map.json`, `${mapJson}\n`);
  await writeFile(`${ROOT}src/data/${spec.icao}.minimums.json`, `${JSON.stringify(minimums)}\n`);
  console.log(`${spec.icao} : ${runways.length} pistes, ${Object.keys(fixes).length} points, ${minimums.sectors.length} secteurs, carte ${Math.round(mapJson.length / 1024)} Ko`);
}
