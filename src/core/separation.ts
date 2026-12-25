import { distance, type Point } from './geo.ts';
import { ilsPosition, independent } from './ils.ts';
import { stepAircraft, type Aircraft, type Navigation } from './aircraft.ts';
import type { Minimums } from './minimums.ts';

export const SEPARATION_NM = 3;
export const SEPARATION_FT = 1000;
/** Entre deux avions établis sur la même finale, à moins de 10 NM du seuil. */
export const FINAL_SEPARATION_NM = 2.5;
const FINAL_RANGE_NM = 10;
/** Un avion en palier ne tient pas son altitude au pied près. */
const LEVEL_TOLERANCE_FT = 50;

export interface State {
  pos: Point;
  altitude: number;
  nav: Navigation;
}

export function separated(a: State, b: State): boolean {
  if (Math.abs(a.altitude - b.altitude) >= SEPARATION_FT - LEVEL_TOLERANCE_FT) return true;
  const d = distance(a.pos, b.pos);
  if (d >= SEPARATION_NM) return true;
  if (a.nav.mode !== 'localizer' || b.nav.mode !== 'localizer') return false;
  if (independent(a.nav.ils, b.nav.ils)) return true;
  const furthest = Math.max(ilsPosition(a.nav.ils, a.pos).along, ilsPosition(b.nav.ils, b.pos).along);
  return furthest <= FINAL_RANGE_NM && d >= FINAL_SEPARATION_NM;
}

/** Altitude minimale enfreinte, ou null. L'ILS et la remise de gaz publiée protègent du relief par eux-mêmes. */
export function brokenMinimum(s: State, minimums: Minimums): number | null {
  if (s.nav.mode === 'localizer' || s.nav.mode === 'missed') return null;
  const minimum = minimums.at(s.pos);
  return s.altitude < minimum - LEVEL_TOLERANCE_FT ? minimum : null;
}

/** Secondes entre deux points d'une trajectoire prévue. */
export const TRACK_STEP = 4;

/** Où sera l'avion s'il suit ses instructions actuelles : on le fait voler en avance. */
export function predictTrack(ac: Aircraft, seconds: number): State[] {
  const ghost = copyAircraft(ac);
  const track: State[] = [];
  for (let t = 0; t <= seconds; t++) {
    if (t % TRACK_STEP === 0) {
      if (ghost.nav.mode === 'localizer' && ilsPosition(ghost.nav.ils, ghost.pos).along <= 0) break;
      track.push({ pos: ghost.pos, altitude: ghost.altitude, nav: { ...ghost.nav } });
    }
    stepAircraft(ghost, 1);
  }
  return track;
}

export function copyAircraft(ac: Aircraft): Aircraft {
  return { ...ac, pos: { ...ac.pos }, nav: { ...ac.nav }, route: [...ac.route] };
}

/** Premier instant où deux trajectoires se rapprochent trop, et distance la plus faible ensuite. */
export function trackConflict(a: State[], b: State[]): { seconds: number; distance: number } | null {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (separated(a[i]!, b[i]!)) continue;
    let closest = Infinity;
    for (let k = i; k < n && !separated(a[k]!, b[k]!); k++) closest = Math.min(closest, distance(a[k]!.pos, b[k]!.pos));
    return { seconds: i * TRACK_STEP, distance: closest };
  }
  return null;
}
