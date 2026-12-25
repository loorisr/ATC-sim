import type { Aircraft, Navigation } from './aircraft.ts';
import type { Airport } from './airport.ts';
import type { Ils } from './ils.ts';
import { AIRCRAFT_TYPES, type AircraftType } from './performance.ts';
import type { Incident, Landing } from './score.ts';
import type { Aids, Flight, RadioMessage } from './simulation.ts';

/** À augmenter quand le format change : les parties d'un ancien format sont alors ignorées. */
export const SNAPSHOT_VERSION = 1;

type SavedNavigation = Exclude<Navigation, { ils: Ils }> | { mode: 'localizer'; ils: string; glide: boolean } | { mode: 'missed'; ils: string };

/** Un avion, avec les références aux tables du jeu remplacées par leur nom. */
export type SavedAircraft = Omit<Aircraft, 'type' | 'armed' | 'nav'> & { type: string; armed: string | null; nav: SavedNavigation };

/** Une partie enregistrée. Uniquement des données que JSON conserve telles quelles. */
export interface Snapshot {
  version: number;
  time: number;
  pending: number;
  rng: number;
  /** null : plus d'arrivée prévue. */
  nextArrival: number | null;
  nextScan: number;
  atis: string;
  qnh: number;
  aids: Aids;
  aircraft: SavedAircraft[];
  /** `goneAround` à null : jamais de remise de gaz. */
  flights: [string, Omit<Flight, 'goneAround'> & { goneAround: number | null }][];
  runwayFree: [string, number][];
  landings: Landing[];
  incidents: Incident[];
  /** Fautes en cours : `incident` est leur rang dans `incidents`. */
  active: [string, { incident: number; seen: number }][];
  messageCount: number;
  radio: RadioMessage[];
}

export function packAircraft(ac: Aircraft): SavedAircraft {
  const { nav } = ac;
  return {
    ...ac,
    type: ac.type.id,
    armed: ac.armed?.runway ?? null,
    nav: nav.mode === 'localizer' || nav.mode === 'missed' ? { ...nav, ils: nav.ils.runway } : { ...nav },
  };
}

/** Lève une erreur si l'avion s'appuie sur une piste ou un type qui n'existe plus. */
export function unpackAircraft(saved: SavedAircraft, airport: Airport): Aircraft {
  const type = (AIRCRAFT_TYPES as Record<string, AircraftType>)[saved.type];
  if (!type) throw new Error(`Type ${saved.type} inconnu`);
  const ils = (runway: string): Ils => {
    const found = airport.ils.get(runway);
    if (!found) throw new Error(`Piste ${runway} inconnue`);
    return found;
  };
  const { nav } = saved;
  return {
    ...saved,
    type,
    armed: saved.armed === null ? null : ils(saved.armed),
    nav: nav.mode === 'localizer' ? { ...nav, ils: ils(nav.ils) } : nav.mode === 'missed' ? { ...nav, ils: ils(nav.ils) } : nav,
  };
}
