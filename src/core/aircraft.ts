import { angleDiff, bearing, distance, norm360, offset, toRad, type Point } from './geo.ts';
import { trueAirspeed, type AircraftType } from './performance.ts';
import type { StarLeg } from './airport.ts';

export type Turn = 'left' | 'right';

export interface RouteLeg extends StarLeg {
  pos: Point;
}

export type Navigation =
  | { mode: 'heading'; heading: number; turn: Turn | null }
  | { mode: 'route' }
  | { mode: 'hold'; fix: string; pos: Point; inbound: number; phase: 'entry' | 'outbound' | 'inbound'; timer: number };

export interface Aircraft {
  callsign: string;
  /** Indicatif prononcé, par exemple « Air France 1234 ». */
  spoken: string;
  type: AircraftType;
  star: string;
  pos: Point;
  /** Pieds. */
  altitude: number;
  /** ft/min. */
  verticalSpeed: number;
  ias: number;
  /** Cap vrai, en degrés. */
  heading: number;
  /** Degrés par seconde, positif à droite. */
  turnRate: number;
  nav: Navigation;
  /** Points restants de l'arrivée ; le premier est le prochain. */
  route: RouteLeg[];
  /** Vitesse maximale héritée du dernier point franchi. */
  routeIas: number | null;
  clearedAltitude: number;
  /** null : vitesse à la discrétion du pilote. */
  clearedIas: number | null;
}

const MAX_BANK_DEG = 25;
const MAX_TURN_RATE = 3;
const ROLL_RATE = 0.8; // variation du taux de virage, en °/s²
const HOLD_IAS = 220;
const LOW_LEVEL = 10000;
const LOW_LEVEL_IAS = 250;

export function groundSpeed(ac: Aircraft): number {
  return trueAirspeed(ac.ias, ac.altitude); // pas de vent pour l'instant
}

function maxTurnRate(tas: number): number {
  return Math.min(MAX_TURN_RATE, (1091 * Math.tan(toRad(MAX_BANK_DEG))) / tas);
}

/** Rayon de virage en NM. */
function turnRadius(tas: number): number {
  return tas / 3600 / toRad(maxTurnRate(tas));
}

export function minimumIas(ac: Aircraft): number {
  return ac.altitude > LOW_LEVEL ? ac.type.minCleanIas : ac.type.minApproachIas;
}

/** Vitesse que le pilote cherche à tenir, compte tenu des instructions et des limitations publiées. */
export function targetIas(ac: Aircraft): number {
  let target = ac.clearedIas ?? ac.type.descentIas;
  if (ac.clearedIas === null) {
    if (ac.nav.mode === 'route' && ac.routeIas !== null) target = Math.min(target, ac.routeIas);
    if (ac.nav.mode === 'hold') target = Math.min(target, HOLD_IAS);
  }
  // Un avion en descente anticipe la limite des 250 kt sous le niveau 100.
  const lookahead = ac.verticalSpeed < -300 ? 800 : 0;
  if (ac.altitude - lookahead < LOW_LEVEL && ac.clearedAltitude < LOW_LEVEL) target = Math.min(target, LOW_LEVEL_IAS);
  return Math.max(target, minimumIas(ac));
}

export function stepAircraft(ac: Aircraft, dt: number): void {
  const tas = trueAirspeed(ac.ias, ac.altitude);
  steer(ac, tas, dt);
  stepVertical(ac, dt);
  stepSpeed(ac, dt);
  ac.pos = offset(ac.pos, ac.heading, (groundSpeed(ac) / 3600) * dt);
}

function steer(ac: Aircraft, tas: number, dt: number): void {
  const { heading, turn } = desiredHeading(ac, tas, dt);
  let diff = angleDiff(ac.heading, heading);
  if (turn === 'left' && diff > 0) diff -= 360;
  if (turn === 'right' && diff < 0) diff += 360;
  // On réduit l'inclinaison à l'approche du cap voulu pour ne pas le dépasser.
  const limit = Math.min(maxTurnRate(tas), Math.sqrt(2 * ROLL_RATE * Math.abs(diff)) * 0.8);
  const wanted = Math.sign(diff) * limit;
  const change = Math.max(-ROLL_RATE * dt, Math.min(ROLL_RATE * dt, wanted - ac.turnRate));
  ac.turnRate += change;
  if (Math.abs(diff) < 0.3 && Math.abs(ac.turnRate) < 0.5) {
    ac.heading = norm360(heading);
    ac.turnRate = 0;
  } else {
    ac.heading = norm360(ac.heading + ac.turnRate * dt);
  }
}

function desiredHeading(ac: Aircraft, tas: number, dt: number): { heading: number; turn: Turn | null } {
  const { nav } = ac;
  if (nav.mode === 'heading') {
    // Le sens de virage imposé ne vaut que jusqu'à l'arrivée sur le cap.
    if (nav.turn && Math.abs(angleDiff(ac.heading, nav.heading)) < 3) nav.turn = null;
    return { heading: nav.heading, turn: nav.turn };
  }
  if (nav.mode === 'hold') return holdHeading(ac, nav, tas, dt);

  while (ac.route.length > 0) {
    const leg = ac.route[0]!;
    const next = ac.route[1];
    const dist = distance(ac.pos, leg.pos);
    let anticipation = 0.3;
    if (next) {
      const change = Math.min(120, Math.abs(angleDiff(bearing(ac.pos, leg.pos), bearing(leg.pos, next.pos))));
      anticipation = Math.max(anticipation, turnRadius(tas) * Math.tan(toRad(change / 2)));
    }
    if (dist > anticipation) return { heading: headingToward(ac, leg.pos, tas), turn: null };
    if (leg.ias) ac.routeIas = leg.ias;
    ac.route.shift();
    // Limite de clairance : sans instruction, l'avion entre en attente sur le dernier point.
    if (!next) {
      ac.nav = { mode: 'hold', fix: leg.fix, pos: leg.pos, inbound: ac.heading, phase: 'outbound', timer: 0 };
      return holdHeading(ac, ac.nav, tas, dt);
    }
  }
  ac.nav = { mode: 'heading', heading: ac.heading, turn: null };
  return { heading: ac.heading, turn: null };
}

/** Cap vers un point ; s'il est à l'intérieur du cercle de virage, on s'en éloigne d'abord au lieu de tourner autour. */
function headingToward(ac: Aircraft, target: Point, tas: number): number {
  const direct = bearing(ac.pos, target);
  const off = Math.abs(angleDiff(ac.heading, direct));
  const reachable = distance(ac.pos, target) >= 2.2 * turnRadius(tas) * Math.sin(toRad(off));
  return off < 20 || reachable ? direct : ac.heading;
}

function holdHeading(ac: Aircraft, nav: Extract<Navigation, { mode: 'hold' }>, tas: number, dt: number): { heading: number; turn: Turn | null } {
  if (nav.phase !== 'outbound') {
    const turning = nav.phase === 'inbound' && Math.abs(angleDiff(ac.heading, nav.inbound)) > 60;
    if (distance(ac.pos, nav.pos) > 0.4) {
      return { heading: turning ? nav.inbound : headingToward(ac, nav.pos, tas), turn: turning ? 'right' : null };
    }
    if (nav.phase === 'entry') nav.inbound = ac.heading;
    nav.phase = 'outbound';
    nav.timer = 0;
  }
  const outbound = norm360(nav.inbound + 180);
  if (Math.abs(angleDiff(ac.heading, outbound)) < 5) {
    nav.timer += dt;
    // Éloignement d'une minute, une minute et demie au-dessus du niveau 140.
    if (nav.timer >= (ac.altitude > 14000 ? 90 : 60)) nav.phase = 'inbound';
    return { heading: outbound, turn: null };
  }
  return { heading: outbound, turn: 'right' };
}

function stepVertical(ac: Aircraft, dt: number): void {
  const diff = ac.clearedAltitude - ac.altitude;
  const slowing = ac.ias - targetIas(ac) > 5;
  let rate = diff > 0 ? ac.type.climb * (ac.altitude > 20000 ? 0.6 : 1) : ac.type.descent * (ac.altitude > LOW_LEVEL ? 1.1 : 0.85);
  // Descendre ou ralentir : un avion fait mal les deux à la fois.
  if (diff < 0 && slowing) rate = Math.min(rate, 1200);
  // Arrondi avant la mise en palier.
  rate = Math.min(rate, Math.max(200, Math.abs(diff) * 2.4));
  const wanted = Math.sign(diff) * rate;
  ac.verticalSpeed += Math.max(-150 * dt, Math.min(150 * dt, wanted - ac.verticalSpeed));
  const move = (ac.verticalSpeed / 60) * dt;
  if (Math.abs(diff) <= Math.max(10, Math.abs(move)) && Math.abs(ac.verticalSpeed) < 700) {
    ac.altitude = ac.clearedAltitude;
    ac.verticalSpeed = 0;
  } else {
    ac.altitude += move;
  }
}

function stepSpeed(ac: Aircraft, dt: number): void {
  const diff = targetIas(ac) - ac.ias;
  const rate = diff > 0 ? ac.type.accel : ac.type.decel * (ac.verticalSpeed < -500 ? 0.5 : 1);
  ac.ias += Math.max(-rate * dt, Math.min(rate * dt, diff));
}

