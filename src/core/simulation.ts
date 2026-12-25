import { bearing, distance, formatHeading, norm360, type Point } from './geo.ts';
import { Rng } from './rng.ts';
import type { Airport, Star } from './airport.ts';
import { AIRCRAFT_TYPES } from './performance.ts';
import { stepAircraft, type Aircraft, type RouteLeg } from './aircraft.ts';
import { applyInstructions, formatLevel, parseCommand } from './commands.ts';
import { FLEETS } from './fleet.ts';

export type LevelId = 'decouverte' | 'intermediaire' | 'avance' | 'expert';

export interface Level {
  id: LevelId;
  label: string;
  arrivalsPerHour: number;
  initial: number;
  /** Les avions ne se posent pas encore : on plafonne le nombre présent à l'écran. */
  max: number;
}

export const LEVELS: readonly Level[] = [
  { id: 'decouverte', label: 'Découverte', arrivalsPerHour: 8, initial: 3, max: 6 },
  { id: 'intermediaire', label: 'Intermédiaire', arrivalsPerHour: 15, initial: 5, max: 10 },
  { id: 'avance', label: 'Avancé', arrivalsPerHour: 22, initial: 7, max: 15 },
  { id: 'expert', label: 'Expert', arrivalsPerHour: 28, initial: 9, max: 20 },
];

export interface RadioMessage {
  time: number;
  from: 'atc' | 'pilot' | 'system';
  callsign: string | null;
  text: string;
}

export interface SimulationOptions {
  airport: Airport;
  configId: string;
  level: Level;
  seed: number;
}

export type CommandResult = { ok: true; callsign: string } | { ok: false; error: string };

export const TICK = 0.5;
const MAX_MESSAGES = 200;

export class Simulation {
  readonly airport: Airport;
  readonly stars: Star[];
  readonly landing: string[];
  readonly level: Level;
  aircraft: Aircraft[] = [];
  radio: RadioMessage[] = [];
  /** Nombre total de messages émis, y compris ceux sortis de l'historique. */
  messageCount = 0;
  /** Secondes simulées. */
  time = 0;

  private readonly rng: Rng;
  private pending = 0;
  private nextArrival: number;

  constructor({ airport, configId, level, seed }: SimulationOptions) {
    const config = airport.data.configs.find((c) => c.id === configId);
    if (!config) throw new Error(`Configuration ${configId} inconnue à ${airport.data.icao}`);
    this.airport = airport;
    this.stars = config.stars;
    this.landing = config.landing;
    this.level = level;
    this.rng = new Rng(seed);
    for (let i = 0; i < level.initial; i++) this.spawn(0.65);
    this.nextArrival = this.interval() / 2;
  }

  /** Avance d'une durée quelconque, par pas fixes pour rester reproductible. */
  advance(seconds: number): void {
    this.pending += seconds;
    while (this.pending >= TICK) {
      this.pending -= TICK;
      this.tick();
    }
  }

  find(callsign: string): Aircraft | undefined {
    return this.aircraft.find((a) => a.callsign === callsign);
  }

  /** Point d'entrée unique des ordres, qu'ils viennent du clavier, du panneau ou de la carte. */
  execute(text: string, selected: string | null = null): CommandResult {
    const parsed = parseCommand(text, this.aircraft.map((a) => a.callsign));
    if (!parsed.ok) return parsed;
    const callsign = parsed.callsign ?? selected;
    if (!callsign) return { ok: false, error: "Choisissez un avion ou commencez par son indicatif." };
    const ac = this.find(callsign);
    if (!ac) return { ok: false, error: `${callsign} n'est plus en fréquence.` };
    if (parsed.instructions.length === 0) return { ok: true, callsign };

    const outcome = applyInstructions(ac, parsed.instructions, this.airport);
    if ('error' in outcome) return { ok: false, error: outcome.error };
    this.say('atc', callsign, outcome.order);
    if (!outcome.ok) {
      this.say('pilot', callsign, outcome.refusal);
      return { ok: false, error: outcome.refusal };
    }
    this.say('pilot', callsign, outcome.readback);
    return { ok: true, callsign };
  }

  private tick(): void {
    this.time += TICK;
    for (const ac of this.aircraft) stepAircraft(ac, TICK);
    const gone = this.aircraft.filter((ac) => Math.hypot(ac.pos.x, ac.pos.y) > this.airport.data.range.exit);
    if (gone.length > 0) {
      this.aircraft = this.aircraft.filter((ac) => !gone.includes(ac));
      for (const ac of gone) this.say('system', ac.callsign, `${ac.callsign} a quitté votre secteur.`);
    }
    if (this.time >= this.nextArrival) {
      const room = this.aircraft.length < this.level.max;
      // Sans place ou sans entrée libre, on retente un peu plus tard.
      this.nextArrival = this.time + (room && this.spawn(0) ? this.interval() : 30);
    }
  }

  private interval(): number {
    return (3600 / this.level.arrivalsPerHour) * this.rng.range(0.7, 1.3);
  }

  private say(from: RadioMessage['from'], callsign: string | null, text: string): void {
    this.radio.push({ time: this.time, from, callsign, text });
    this.messageCount++;
    if (this.radio.length > MAX_MESSAGES) this.radio.shift();
  }

  /** Ajoute un avion dans la première partie d'une arrivée (0 : à l'entrée du secteur). Renvoie false faute de place. */
  private spawn(maxProgress: number): boolean {
    for (let attempt = 0; attempt < 20; attempt++) {
      const star = this.rng.pick(this.stars);
      const entry = this.placeOnStar(star, this.rng.range(0, maxProgress));
      if (!entry) continue;
      const free = this.aircraft.every(
        (a) => distance(a.pos, entry.pos) > 8 || (distance(a.pos, entry.pos) > 4 && Math.abs(a.altitude - entry.altitude) >= 2000),
      );
      if (!free) continue;
      this.aircraft.push(this.createAircraft(star, entry));
      return true;
    }
    return false;
  }

  private createAircraft(star: Star, entry: Entry): Aircraft {
    const operator = this.rng.weighted(FLEETS[this.airport.data.icao]!);
    const type = AIRCRAFT_TYPES[this.rng.pick(operator.types)];
    let number: string;
    do {
      const digits = this.rng.int(...operator.digits);
      number = String(this.rng.int(10 ** (digits - 1), 10 ** digits - 1));
    } while (this.aircraft.some((a) => a.callsign.endsWith(number)));

    const altitude = Math.min(entry.altitude, type.ceiling - 5000);
    const ac: Aircraft = {
      callsign: operator.code + number,
      spoken: `${operator.telephony} ${number}`,
      type,
      star: star.id,
      pos: entry.pos,
      altitude,
      verticalSpeed: 0,
      ias: Math.min(type.descentIas, altitude <= 10000 ? 250 : 999, entry.ias ?? 999),
      heading: entry.heading,
      turnRate: 0,
      nav: { mode: 'route' },
      route: entry.route,
      routeIas: entry.ias,
      clearedAltitude: altitude,
      clearedIas: null,
    };
    const level = formatLevel(altitude, this.airport.data.transitionAltitude);
    this.say('pilot', ac.callsign, `${this.airport.data.callsign}, ${ac.spoken}, bonjour, ${level}, arrivée ${star.id}.`);
    return ac;
  }

  private placeOnStar(star: Star, progress: number): Entry | null {
    const legs: RouteLeg[] = star.legs.map((l) => ({ ...l, pos: this.airport.fixes.get(l.fix)!.pos }));
    // Abscisse curviligne de chaque point.
    const along = [0];
    for (let i = 1; i < legs.length; i++) along.push(along[i - 1]! + distance(legs[i - 1]!.pos, legs[i]!.pos));
    const total = along[along.length - 1]!;
    const at = (s: number): { pos: Point; index: number } => {
      let i = 1;
      while (i < legs.length - 1 && along[i]! <= s) i++;
      const f = (s - along[i - 1]!) / (along[i]! - along[i - 1]!);
      const a = legs[i - 1]!.pos;
      const b = legs[i]!.pos;
      return { pos: { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }, index: i };
    };

    let start = 0;
    while (start < total && Math.hypot(at(start).pos.x, at(start).pos.y) > this.airport.data.range.handover) start += 0.5;
    if (total - start < 3) return null;
    const s = start + (total - start) * progress;
    const { pos, index } = at(s);
    const next = legs[index]!;
    const passed = legs.slice(0, index);

    // Profil de descente normal (300 ft par NM), ramené dans les contraintes publiées qui encadrent la position.
    const last = legs[legs.length - 1]!;
    let altitude = (last.min ?? 8000) + (total - s) * 300;
    const previousMax = passed.findLast((l) => l.max)?.max;
    if (previousMax) altitude = Math.min(altitude, previousMax);
    if (next.max) altitude = Math.min(altitude, next.max + (along[index]! - s) * 300);
    if (next.min) altitude = Math.max(altitude, next.min);
    altitude = Math.min(24000, Math.floor(altitude / 1000) * 1000);

    return {
      pos,
      altitude,
      heading: norm360(bearing(pos, next.pos)),
      ias: passed.findLast((l) => l.ias)?.ias ?? null,
      route: legs.slice(index),
    };
  }
}

interface Entry {
  pos: Point;
  altitude: number;
  heading: number;
  ias: number | null;
  route: RouteLeg[];
}

/** Cap magnétique, celui que le contrôleur et le pilote échangent. */
export function magneticHeading(trueHeading: number, magVar: number): string {
  return formatHeading(trueHeading - magVar);
}
