import { loadAirport, type Airport } from '../src/core/airport.ts';
import type { Aircraft } from '../src/core/aircraft.ts';
import { stepAircraft } from '../src/core/aircraft.ts';
import { AIRCRAFT_TYPES } from '../src/core/performance.ts';
import { AIRPORTS, loadGround } from '../src/data/index.ts';

/** Tous les terrains, avec leur carte et leurs altitudes minimales. */
export const TERRAINS = await Promise.all(AIRPORTS.map(async (data) => {
  const ground = await loadGround(data.icao);
  return { data, ...ground, airport: loadAirport(data, ground.minimums) };
}));

export const airportOf = (icao: string): Airport => TERRAINS.find((t) => t.data.icao === icao)!.airport;

export function makeAircraft(over: Partial<Aircraft> = {}): Aircraft {
  return {
    callsign: 'AFR1234', telephony: 'Air France', number: '1234', french: true, type: AIRCRAFT_TYPES.A320, star: 'ABDIL 8R', starEnd: 'MUS',
    pos: { x: 0, y: 0 }, altitude: 8000, verticalSpeed: 0, ias: 220, heading: 90, turnRate: 0,
    nav: { mode: 'heading', heading: 90, turn: null }, route: [], routeIas: null,
    clearedAltitude: 8000, clearedIas: 220, armed: null, tower: false, greeted: true, pressureGiven: true, ...over,
  };
}

/** Fait voler l'avion et renvoie la durée écoulée jusqu'à la condition (ou la limite). */
export function fly(ac: Aircraft, seconds: number, until: (ac: Aircraft) => boolean = () => false): number {
  let t = 0;
  while (t < seconds && !until(ac)) {
    stepAircraft(ac, 0.5);
    t += 0.5;
  }
  return t;
}
