import { norm360 } from './geo.ts';
import type { Aircraft } from './aircraft.ts';
import type { Airport } from './airport.ts';
import { brokenMinimum, copyAircraft, predictTrack, trackConflict, type State } from './separation.ts';

export interface Advice {
  callsign: string;
  /** Instruction prête à transmettre, sans l'indicatif. */
  command: string;
}

const TURNS = [10, 15, 20, 30, 40, 50, 60];
const LEVEL_CHANGES = [1000, 2000, 3000];

/** Le plus petit changement de cap, à défaut de niveau, qui écarte le conflit sans en créer d'autre. */
export function advise(pair: readonly [Aircraft, Aircraft], tracks: Map<string, State[]>, airport: Airport, seconds: number): Advice | null {
  const candidates: { ac: Aircraft; command: string; cost: number; apply(ghost: Aircraft): void }[] = [];
  for (const ac of pair) {
    if (ac.tower || ac.nav.mode === 'localizer' || ac.nav.mode === 'missed') continue;
    // Dévier un avion déjà autorisé à l'approche lui ferait manquer l'axe.
    const base = ac.armed ? 45 : 0;
    for (const turn of TURNS) {
      for (const side of [-1, 1]) {
        const magnetic = norm360(Math.round((ac.heading - airport.magVar + side * turn) / 5) * 5) || 360;
        const heading = norm360(magnetic + airport.magVar);
        candidates.push({
          ac,
          command: `C${String(magnetic).padStart(3, '0')}`,
          cost: base + turn,
          apply: (ghost) => (ghost.nav = { mode: 'heading', heading, turn: null }),
        });
      }
    }
    for (const change of LEVEL_CHANGES) {
      for (const altitude of [ac.altitude - change, ac.altitude + change].map((a) => Math.round(a / 1000) * 1000)) {
        if (altitude < 2000 || altitude > Math.min(24000, ac.type.ceiling)) continue;
        const high = altitude > airport.data.transitionAltitude;
        candidates.push({
          ac,
          command: high ? `F${altitude / 100}` : `A${altitude}`,
          cost: base + 40 + change / 100,
          apply: (ghost) => (ghost.clearedAltitude = altitude),
        });
      }
    }
  }
  candidates.sort((a, b) => a.cost - b.cost);
  for (const { ac, command, apply } of candidates) {
    const ghost = copyAircraft(ac);
    apply(ghost);
    const track = predictTrack(ghost, seconds);
    if (track.some((s) => brokenMinimum(s, airport.minimums) !== null)) continue;
    const clear = [...tracks].every(([callsign, other]) => callsign === ac.callsign || !trackConflict(track, other));
    if (clear) return { callsign: ac.callsign, command };
  }
  return null;
}
