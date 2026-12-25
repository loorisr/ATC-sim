/** Géométrie : tout le moteur travaille en milles nautiques, dans un plan centré sur l'aéroport. */

const EARTH_RADIUS_NM = 3440.065;
const RAD = Math.PI / 180;

export interface LatLon {
  lat: number;
  lon: number;
}

/** x vers l'est, y vers le nord, en NM. */
export interface Point {
  x: number;
  y: number;
}

export const toRad = (deg: number): number => deg * RAD;
export const toDeg = (rad: number): number => rad / RAD;

/** Ramène un angle dans [0, 360[. */
export const norm360 = (deg: number): number => ((deg % 360) + 360) % 360;

/** Écart signé le plus court de `from` vers `to`, dans ]-180, 180]. Positif = à droite. */
export function angleDiff(from: number, to: number): number {
  const d = norm360(to - from);
  return d > 180 ? d - 360 : d;
}

/** Cap affiché à la française : 001 à 360, jamais 000. */
export function formatHeading(deg: number): string {
  const h = Math.round(norm360(deg)) % 360;
  return String(h === 0 ? 360 : h).padStart(3, '0');
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Route de a vers b, en degrés depuis le nord de la carte. */
export function bearing(a: Point, b: Point): number {
  return norm360(toDeg(Math.atan2(b.x - a.x, b.y - a.y)));
}

export function offset(p: Point, track: number, dist: number): Point {
  return { x: p.x + Math.sin(toRad(track)) * dist, y: p.y + Math.cos(toRad(track)) * dist };
}

/** Distance (NM) et route initiale (degrés vrais) sur la sphère. */
export function greatCircle(a: LatLon, b: LatLon): { dist: number; track: number } {
  const la = toRad(a.lat);
  const lb = toRad(b.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin((lb - la) / 2) ** 2 + Math.cos(la) * Math.cos(lb) * Math.sin(dLon / 2) ** 2;
  const dist = 2 * EARTH_RADIUS_NM * Math.asin(Math.min(1, Math.sqrt(h)));
  const track = Math.atan2(
    Math.sin(dLon) * Math.cos(lb),
    Math.cos(la) * Math.sin(lb) - Math.sin(la) * Math.cos(lb) * Math.cos(dLon),
  );
  return { dist, track: norm360(toDeg(track)) };
}

/** Projection azimutale équidistante : distances et caps exacts vus de l'aéroport. */
export function project(p: LatLon, origin: LatLon): Point {
  const { dist, track } = greatCircle(origin, p);
  return offset({ x: 0, y: 0 }, track, dist);
}

export function unproject(p: Point, origin: LatLon): LatLon {
  const c = Math.hypot(p.x, p.y) / EARTH_RADIUS_NM;
  if (c === 0) return { ...origin };
  const az = Math.atan2(p.x, p.y);
  const la = toRad(origin.lat);
  const lat = Math.asin(Math.sin(la) * Math.cos(c) + Math.cos(la) * Math.sin(c) * Math.cos(az));
  const lon = Math.atan2(
    Math.sin(az) * Math.sin(c) * Math.cos(la),
    Math.cos(c) - Math.sin(la) * Math.sin(lat),
  );
  return { lat: toDeg(lat), lon: origin.lon + toDeg(lon) };
}
