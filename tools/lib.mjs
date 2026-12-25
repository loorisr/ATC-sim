// Outils communs aux scripts de données.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { AIRAC } from './airports.mjs';

export const ROOT = new URL('..', import.meta.url).pathname;
export const CACHE = `${ROOT}.cache/`;
const [Y, M, D] = AIRAC.split('-');
const MONTH = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][M - 1];
export const EAIP = `https://www.sia.aviation-civile.gouv.fr/media/dvd/eAIP_${D}_${MONTH}_${Y}/FRANCE/AIRAC-${AIRAC}/html/eAIP/`;

export const cachePath = (url) => CACHE + createHash('sha1').update(url).digest('hex');
export const round = (v, d) => Number(v.toFixed(d));

/** Associe les deux extrémités de chaque piste : 04L avec 22R, etc. */
export function pairRunways(ends) {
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

/** Télécharge une fois, puis relit depuis .cache/. */
export async function get(url) {
  await mkdir(CACHE, { recursive: true });
  const file = cachePath(url);
  if (existsSync(file)) return readFile(file);
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      await writeFile(file, body);
      return body;
    } catch (err) {
      if (attempt === 3) throw new Error(`${url} : ${err.message}`);
    }
  }
}

/** Douglas-Peucker. */
export function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const len = Math.hypot(bx - ax, by - ay);
    let worst = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      const d = len === 0 ? Math.hypot(px - ax, py - ay) : Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
      if (d > worst) [worst, at] = [d, i];
    }
    if (at >= 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}
