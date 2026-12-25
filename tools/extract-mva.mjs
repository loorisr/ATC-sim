// Relève les secteurs d'altitude minimale de guidage sur les cartes AMG / MVA de l'AIP (PDF vectoriels).
// À relancer seulement quand ces cartes changent. Demande pdftocairo et pdftotext (poppler-utils).
// Usage : node tools/extract-mva.mjs  →  tools/mva/<OACI>.json
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { contours } from 'd3-contour';
import { project, unproject } from '../src/core/geo.ts';
import { AIRAC } from './airports.mjs';
import { CACHE, EAIP, get, simplify } from './lib.mjs';

// Quadrillage visible sur chaque carte, du nord au sud et d'ouest en est.
// `null` : méridien ignoré, car mal dessiné en bord de carte.
// `seeds` : secteurs dont l'étiquette est déportée hors de la zone (altitude, lat, lon).
const CHARTS = {
  LFMN: { file: 'AD_2_LFMN_AMG_01', parallels: [44, 43], meridians: [6, 7, 8], checks: ['LONSU', 'OZMIC', 'MIKRU'], seeds: [[1300, 43.62, 7.2]] },
  LFBO: { file: 'AD_2_LFBO_MVA_01', parallels: [44, 43], meridians: [1, 2], checks: ['ADIMO', 'NARAK'], seeds: [[4300, 43.99, 2.5]] },
  LFPG: { file: 'AD_2_LFPG_AMG_01', parallels: [49.5, 49, 48.5, 48], meridians: [null, 1.5, 2, 2.5, 3, 3.5, null], checks: [], seeds: [[1500, 48.99, 2.55]] },
};
const HALF = 80;
const STEP = 0.05;
const SIZE = (2 * HALF) / STEP;

function readPaths(svg) {
  const out = [];
  for (const [tag] of svg.matchAll(/<path[^>]*?\/>/g)) {
    const attr = (k) => new RegExp(` ${k}="([^"]*)"`).exec(tag)?.[1] ?? '';
    if (attr('fill') !== 'none' || !attr('stroke').startsWith('rgb')) continue;
    const rgb = [...attr('stroke').matchAll(/([\d.]+)%/g)].map((m) => Number(m[1]));
    const m = /matrix\(([^)]+)\)/.exec(attr('transform'))?.[1].split(',').map(Number) ?? [1, 0, 0, 1, 0, 0];
    const at = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const lines = [];
    let line = [];
    for (const [, cmd, args] of attr('d').matchAll(/([MLCZ])([^MLCZ]*)/g)) {
      const n = args.trim().split(/\s+/).filter(Boolean).map(Number);
      if (cmd === 'M') { line = [at(n[0], n[1])]; lines.push(line); }
      if (cmd === 'L') line.push(at(n[0], n[1]));
      if (cmd === 'Z' && line.length) line.push(line[0]);
      if (cmd === 'C') {
        const [p0, p1, p2, p3] = [line.at(-1), at(n[0], n[1]), at(n[2], n[3]), at(n[4], n[5])];
        for (let i = 1; i <= 8; i++) {
          const t = i / 8;
          const u = 1 - t;
          line.push([0, 1].map((k) => u ** 3 * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t ** 3 * p3[k]));
        }
      }
    }
    const flat = lines.flat();
    const span = (k) => Math.max(...flat.map((p) => p[k])) - Math.min(...flat.map((p) => p[k]));
    if (flat.length) out.push({ rgb, width: Number(attr('stroke-width')), lines, w: span(0), h: span(1) });
  }
  return out;
}

/** Droite x = a·y + b (axis = 1) ou y = a·x + b (axis = 0), en écartant les graduations dessinées en travers. */
function fitLine(points, axis) {
  let kept = points;
  let line = [0, 0];
  for (let pass = 0; pass < 8; pass++) {
    const n = kept.length;
    const [mu, mv] = [axis, 1 - axis].map((k) => kept.reduce((s, p) => s + p[k], 0) / n);
    const a = kept.reduce((s, p) => s + (p[axis] - mu) * (p[1 - axis] - mv), 0) / kept.reduce((s, p) => s + (p[axis] - mu) ** 2, 0);
    line = [a, mv - a * mu];
    const error = (p) => Math.abs(p[1 - axis] - line[0] * p[axis] - line[1]);
    const limit = Math.max(0.3, kept.map(error).toSorted((x, y) => x - y)[Math.floor(n * 0.8)]);
    kept = kept.filter((p) => error(p) <= limit);
  }
  return line;
}

/** Moindres carrés : z ≈ a·x + b·y + c. */
function fitPlane(rows, z) {
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const B = [0, 0, 0];
  rows.forEach(([x, y], i) => {
    const v = [x, y, 1];
    for (let r = 0; r < 3; r++) {
      B[r] += v[r] * z[i];
      for (let c = 0; c < 3; c++) A[r][c] += v[r] * v[c];
    }
  });
  for (let i = 0; i < 3; i++) {
    for (let r = 0; r < 3; r++) {
      if (r === i) continue;
      const f = A[r][i] / A[i][i];
      for (let c = 0; c < 3; c++) A[r][c] -= f * A[i][c];
      B[r] -= f * B[i];
    }
  }
  return B.map((v, i) => v / A[i][i]);
}

const clusterLines = (paths, axis) => {
  const at = (p) => p.lines.flat().reduce((s, q) => s + q[1 - axis], 0) / p.lines.flat().length;
  const out = [];
  for (const p of paths.toSorted((a, b) => at(a) - at(b))) if (!out.length || at(p) - at(out.at(-1)) > 20) out.push(p);
  return out.map((p) => p.lines.flat().toSorted((a, b) => a[axis] - b[axis]));
};

async function extract(icao, chart) {
  const pdf = `${CACHE}${chart.file}-${AIRAC}.pdf`;
  await writeFile(pdf, await get(`${EAIP}Cartes/${icao}/${chart.file}.pdf`));
  execFileSync('pdftocairo', ['-svg', pdf, `${pdf}.svg`]);
  const words = execFileSync('pdftotext', ['-bbox', pdf, '-'], { encoding: 'utf8' });
  const paths = readPaths(await readFile(`${pdf}.svg`, 'utf8'));
  const airport = JSON.parse(await readFile(new URL(`../src/data/${icao}.json`, import.meta.url), 'utf8'));
  const origin = airport.arp;

  const grey = paths.filter((p) => p.rgb[0] > 50 && p.rgb[0] < 62 && p.width < 0.6);
  const parallels = clusterLines(grey.filter((p) => p.w > 450 && p.h < 20), 0);
  const meridians = clusterLines(grey.filter((p) => p.h > 450 && p.w < 20), 1);
  if (parallels.length !== chart.parallels.length || meridians.length !== chart.meridians.length) {
    throw new Error(`${icao} : quadrillage inattendu (${parallels.length} parallèles, ${meridians.length} méridiens)`);
  }
  const page = [];
  const world = [];
  meridians.forEach((m, j) => {
    if (chart.meridians[j] === null) return;
    const [ma, mb] = fitLine(m, 1);
    parallels.forEach((p, i) => {
      // Le parallèle est un arc très tendu : on l'approche par une droite autour du méridien.
      const x0 = ma * p[Math.floor(p.length / 2)][1] + mb;
      const right = Math.max(1, p.findIndex((q) => q[0] >= x0));
      const [u, v] = [p[right - 1], p[right]];
      const slope = v[0] - u[0] < 1 ? 0 : (v[1] - u[1]) / (v[0] - u[0]);
      const y = u[1] + slope * (x0 - u[0]);
      page.push([ma * y + mb, y]);
      world.push(project({ lat: chart.parallels[i], lon: chart.meridians[j] }, origin));
    });
  });
  const fx = fitPlane(page, world.map((p) => p.x));
  const fy = fitPlane(page, world.map((p) => p.y));
  const toWorld = ([x, y]) => ({ x: fx[0] * x + fx[1] * y + fx[2], y: fy[0] * x + fy[1] * y + fy[2] });
  if (process.env.DEBUG) page.forEach((p, i) => console.log('   ', p.map((v) => v.toFixed(1)).join(' '), (toWorld(p).x - world[i].x).toFixed(2), (toWorld(p).y - world[i].y).toFixed(2)));
  const residual = Math.max(...page.map((p, i) => Math.hypot(toWorld(p).x - world[i].x, toWorld(p).y - world[i].y)));

  const borders = paths.filter((p) => p.rgb[0] < 20 && p.width > 0.9 && Math.max(p.w, p.h) > 14).flatMap((p) => p.lines.map((l) => l.map(toWorld)));
  for (const name of chart.checks) {
    const f = airport.fixes[name];
    if (!f) continue;
    const q = project(f, origin);
    const toSegment = (a, b) => {
      const t = Math.max(0, Math.min(1, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1)));
      return Math.hypot(a.x + t * (b.x - a.x) - q.x, a.y + t * (b.y - a.y) - q.y);
    };
    const d = Math.min(...borders.flatMap((l) => l.slice(1).map((p, i) => toSegment(l[i], p))));
    console.log(`  ${name} : limite de secteur à ${d.toFixed(2)} NM`);
  }

  // Tracé sur une grille, puis remplissage depuis chaque étiquette.
  const cell = (p) => [Math.floor((p.x + HALF) / STEP), Math.floor((HALF - p.y) / STEP)];
  const grid = new Int16Array(SIZE * SIZE);
  for (const line of borders) {
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (STEP / 2)));
      for (let k = 0; k <= n; k++) {
        const [cx, cy] = cell({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (cx + dx >= 0 && cy + dy >= 0 && cx + dx < SIZE && cy + dy < SIZE) grid[(cy + dy) * SIZE + cx + dx] = -1;
        }
      }
    }
  }
  const labels = [...words.matchAll(/xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(FL)?(\d{3,5})</g)]
    .filter((m) => m[4] - m[2] > 12.8 && (m[5] || Number(m[6]) >= 1000))
    .map((m) => ({ altitude: Number(m[6]) * (m[5] ? 100 : 1), pos: toWorld([(Number(m[1]) + Number(m[3])) / 2, (Number(m[2]) + Number(m[4])) / 2]) }));
  const seeds = [...chart.seeds.map(([altitude, lat, lon]) => ({ altitude, pos: project({ lat, lon }, origin) })), ...labels];
  const sectors = [];
  for (const { altitude, pos } of seeds) {
    let [cx, cy] = cell(pos);
    if (!(cx >= 0 && cy >= 0 && cx < SIZE && cy < SIZE)) continue;
    // L'étiquette peut recouvrir une limite : on part de la case libre la plus proche.
    for (let r = 0; grid[cy * SIZE + cx] === -1 && r < 20; r++) cx++;
    if (grid[cy * SIZE + cx] !== 0) continue;
    const id = sectors.length + 1;
    const stack = [cy * SIZE + cx];
    let count = 0;
    let leaks = false;
    while (stack.length) {
      const i = stack.pop();
      if (grid[i] !== 0) continue;
      grid[i] = id;
      count++;
      const x = i % SIZE;
      if (x === 0 || x === SIZE - 1 || i < SIZE || i >= SIZE * (SIZE - 1)) { leaks = true; continue; }
      stack.push(i - 1, i + 1, i - SIZE, i + SIZE);
    }
    sectors.push({ id, altitude, count, leaks, pos });
  }
  // Les traits eux-mêmes sont rattachés au secteur voisin.
  for (let pass = 0; pass < 4; pass++) {
    const copy = grid.slice();
    for (let i = SIZE; i < SIZE * (SIZE - 1); i++) {
      if (copy[i] !== -1) continue;
      const n = [copy[i - 1], copy[i + 1], copy[i - SIZE], copy[i + SIZE]].find((v) => v > 0);
      if (n) grid[i] = n;
    }
  }
  const out = [];
  for (const s of sectors) {
    const area = s.count * STEP * STEP;
    const { lat, lon } = unproject(s.pos, origin);
    console.log(`  ${String(s.altitude).padStart(5)} ft : ${area.toFixed(0).padStart(5)} NM²  étiquette ${lat.toFixed(2)} ${lon.toFixed(2)}${s.leaks ? '  OUVERT, ignoré' : ''}`);
    if (s.leaks || area < 1) continue;
    const mask = Float32Array.from(grid, (v) => (v === s.id ? 1 : 0));
    const [outer] = contours().size([SIZE, SIZE]).contour(mask, 0.5).coordinates.toSorted((a, b) => b[0].length - a[0].length);
    const ring = simplify(outer[0].map(([x, y]) => [x * STEP - HALF, HALF - y * STEP]), 0.12)
      .map(([x, y]) => unproject({ x, y }, origin))
      .map((p) => [Number(p.lat.toFixed(4)), Number(p.lon.toFixed(4))]);
    out.push({ altitude: s.altitude, label: [Number(lat.toFixed(4)), Number(lon.toFixed(4))], ring });
  }
  if (process.env.DEBUG) {
    const { PNG } = await import('pngjs');
    const png = new PNG({ width: SIZE / 4, height: SIZE / 4 });
    for (let y = 0; y < SIZE / 4; y++) for (let x = 0; x < SIZE / 4; x++) {
      let v = 0;
      for (let k = 0; k < 16; k++) { const g = grid[(y * 4 + (k >> 2)) * SIZE + x * 4 + (k & 3)]; if (g === -1) v = -1; else if (v !== -1) v = g; }
      const c = v === -1 ? [0, 0, 0] : v === 0 ? [255, 255, 255] : [(v * 67) % 200 + 40, (v * 131) % 200 + 40, (v * 29) % 200 + 40];
      png.data.set([...c, 255], (y * SIZE / 4 + x) * 4);
    }
    await writeFile(`${process.env.DEBUG}/${icao}-mva.png`, PNG.sync.write(png));
  }
  await mkdir(new URL('./mva', import.meta.url), { recursive: true });
  await writeFile(
    new URL(`./mva/${icao}.json`, import.meta.url),
    `{\n "source": "AIP France, ${chart.file.replaceAll('_', ' ')}, cycle ${AIRAC}",\n "sectors": [\n${out.map((s) => `  ${JSON.stringify(s)}`).join(',\n')}\n ]\n}\n`,
  );
  console.log(`${icao} : ${out.length} secteurs, calage du quadrillage à ${residual.toFixed(2)} NM près`);
}

for (const [icao, chart] of Object.entries(CHARTS)) await extract(icao, chart);
