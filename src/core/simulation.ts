import { bearing, distance, formatHeading, norm360, type Point } from './geo.ts';
import { Rng } from './rng.ts';
import type { Airport, Star } from './airport.ts';
import { AIRCRAFT_TYPES } from './performance.ts';
import { finalIas, stepAircraft, type Aircraft, type RouteLeg } from './aircraft.ts';
import { applyInstructions, parseCommand } from './commands.ts';
import { GO_AROUND, Radio, type GoAroundReason, type Phrase, type RadioLanguage } from './phraseology.ts';
import { packAircraft, unpackAircraft, SNAPSHOT_VERSION, type Snapshot } from './snapshot.ts';
import type { Language } from './numbers.ts';
import { FLEETS } from './fleet.ts';
import { glideAltitude, ilsPoint, ilsPosition, type Ils } from './ils.ts';
import { brokenMinimum, predictTrack, separated, trackConflict, TRACK_STEP, type State } from './separation.ts';
import { advise, type Advice } from './advice.ts';
import { buildReport, type Incident, type Landing, type Report } from './score.ts';

export type LevelId = 'tutoriel' | 'decouverte' | 'intermediaire' | 'avance' | 'expert';

export interface Level {
  id: LevelId;
  label: string;
  arrivalsPerHour: number;
  initial: number;
  /** Au-delà, les nouveaux arrivants patientent dans le secteur voisin. */
  max: number;
  /** Part des approches interrompues par un imprévu. */
  surprises: number;
  canPause: boolean;
  canSlow: boolean;
  aids: Aids;
}

/** Aides indépendantes les unes des autres ; le niveau n'en fixe que l'état de départ. */
export interface Aids {
  /** Signaler les pertes de séparation et de hauteur en clair. */
  alerts: boolean;
  /** Prévoir les conflits deux minutes à l'avance. */
  prediction: boolean;
  /** Proposer une manœuvre pour chaque conflit prévu. */
  advice: boolean;
  /** Montrer les altitudes minimales et prévenir avant de passer dessous. */
  minimums: boolean;
  /** Transférer à la tour dès que l'avion est établi. */
  autoTransfer: boolean;
}

export type AidId = keyof Aids;

export const LEVELS: readonly Level[] = [
  { id: 'decouverte', label: 'Découverte', arrivalsPerHour: 8, initial: 3, max: 6, surprises: 0, canPause: true, canSlow: true,
    aids: { alerts: true, prediction: true, advice: true, minimums: true, autoTransfer: true } },
  { id: 'intermediaire', label: 'Intermédiaire', arrivalsPerHour: 15, initial: 5, max: 10, surprises: 0.03, canPause: true, canSlow: false,
    aids: { alerts: true, prediction: true, advice: false, minimums: true, autoTransfer: false } },
  { id: 'avance', label: 'Avancé', arrivalsPerHour: 22, initial: 7, max: 15, surprises: 0.05, canPause: true, canSlow: false,
    aids: { alerts: true, prediction: false, advice: false, minimums: true, autoTransfer: false } },
  { id: 'expert', label: 'Expert', arrivalsPerHour: 28, initial: 9, max: 20, surprises: 0.07, canPause: false, canSlow: false,
    aids: { alerts: false, prediction: false, advice: false, minimums: false, autoTransfer: false } },
];

export interface RadioMessage {
  time: number;
  from: 'atc' | 'pilot' | 'system';
  callsign: string | null;
  text: string;
  /** Ce qui se dit à voix haute ; absent pour les messages du système. */
  speech?: string;
  language: Language;
}

export interface SimulationOptions {
  airport: Airport;
  configId: string;
  level: Level;
  seed: number;
  radioLanguage?: RadioLanguage;
  /** Partie à reprendre. */
  from?: Snapshot;
}

export interface Conflict {
  callsigns: [string, string];
  /** 0 : la séparation est déjà perdue. */
  seconds: number;
  /** Distance la plus faible, actuelle ou prévue, en NM. */
  distance: number;
  vertical: number;
  advice: Advice | null;
}

export interface LowAircraft {
  callsign: string;
  minimum: number;
  /** 0 : l'avion est déjà trop bas. */
  seconds: number;
}

/** Ce que la simulation retient d'un avion sans que le pilote ait à le savoir. */
export interface Flight {
  spawned: number;
  /** Durée de vol de référence jusqu'au seuil, en secondes. */
  reference: number;
  /** Imprévu qui interrompra l'approche à cette hauteur. */
  surprise: { height: number; reason: GoAroundReason } | null;
  reminded: boolean;
  stabilityChecked: boolean;
  goneAround: number;
}

export type CommandResult = { ok: true; callsign: string } | { ok: false; error: string };

export const TICK = 0.5;
const MAX_MESSAGES = 200;
const SAVED_MESSAGES = 60;
/** Un nouvel arrivant est livré sans conflit pendant ce délai. */
const HANDOVER_HORIZON = 180;
const CONFLICT_HORIZON = 120;
const ADVICE_HORIZON = 180;
const LOW_HORIZON = 60;
/** Un même conflit ne compte qu'une fois tant que l'écart n'est pas rétabli depuis ce délai. */
const INCIDENT_MEMORY = 15;
/** Après une remise de gaz, le temps laissé au contrôleur pour refaire l'espacement. */
const GO_AROUND_GRACE = 60;
const REMINDER_NM = 5;
const STABILITY_HEIGHT = 1000;
const NO_TOWER_NM = 2;
const OCCUPIED_CHECK_NM = 0.6;
const RUNWAY_SECONDS = { L: 45, M: 52, H: 62 };
const SURPRISES: readonly GoAroundReason[] = ['vehicle', 'birds', 'tower', 'flaps'];

export class Simulation {
  readonly airport: Airport;
  readonly stars: Star[];
  readonly landing: string[];
  readonly level: Level;
  readonly configId: string;
  readonly phraseology: Radio;
  aircraft: Aircraft[] = [];
  radio: RadioMessage[] = [];
  /** Nombre total de messages émis, y compris ceux sortis de l'historique. */
  messageCount = 0;
  /** Secondes simulées. */
  time = 0;
  readonly aids: Aids;
  readonly landings: Landing[] = [];
  readonly incidents: Incident[] = [];
  /** Séparations perdues en ce moment. */
  losses: Conflict[] = [];
  /** Conflits prévus dans les deux minutes. */
  conflicts: Conflict[] = [];
  /** Avions passés, ou sur le point de passer, sous l'altitude minimale. */
  low: LowAircraft[] = [];

  private readonly rng: Rng;
  private pending = 0;
  private nextArrival: number;
  private nextScan = 0;
  private readonly flights = new Map<string, Flight>();
  private readonly runwayFree = new Map<string, number>();
  private readonly active = new Map<string, { incident: Incident; seen: number }>();

  constructor({ airport, configId, level, seed, radioLanguage = 'real', from }: SimulationOptions) {
    const config = airport.data.configs.find((c) => c.id === configId);
    if (!config) throw new Error(`Configuration ${configId} inconnue à ${airport.data.icao}`);
    this.airport = airport;
    this.configId = configId;
    this.stars = config.stars;
    this.landing = config.landing;
    this.level = level;
    this.aids = { ...level.aids, ...from?.aids };
    this.rng = new Rng(from?.rng ?? seed);
    // Tirage à part : la météo ne change pas le trafic d'une graine donnée.
    const weather = new Rng(seed ^ 0x5bd1e995);
    this.phraseology = new Radio(airport.data, {
      atis: from?.atis ?? String.fromCharCode(65 + weather.int(0, 25)), qnh: from?.qnh ?? weather.int(1004, 1027), language: radioLanguage,
    });
    if (from) {
      this.nextArrival = from.nextArrival ?? Infinity;
      this.restore(from);
      return;
    }
    for (let i = 0; i < level.initial; i++) this.spawn(0.65);
    this.nextArrival = this.interval() / 2;
  }

  /** Tout ce qu'il faut pour reprendre la partie à l'identique, sous une forme qui passe en JSON. */
  snapshot(): Snapshot {
    return structuredClone<Snapshot>({
      version: SNAPSHOT_VERSION,
      time: this.time,
      pending: this.pending,
      rng: this.rng.state,
      nextArrival: Number.isFinite(this.nextArrival) ? this.nextArrival : null,
      nextScan: this.nextScan,
      atis: this.phraseology.atis,
      qnh: this.phraseology.qnh,
      aids: { ...this.aids },
      aircraft: this.aircraft.map(packAircraft),
      flights: [...this.flights].map(([callsign, f]) => [callsign, { ...f, goneAround: Number.isFinite(f.goneAround) ? f.goneAround : null }]),
      runwayFree: [...this.runwayFree],
      landings: [...this.landings],
      incidents: [...this.incidents],
      active: [...this.active].map(([key, { incident, seen }]) => [key, { incident: this.incidents.indexOf(incident), seen }]),
      messageCount: this.messageCount,
      // Le texte suffit : ce qui a déjà été dit ne le sera pas une seconde fois.
      radio: this.radio.slice(-SAVED_MESSAGES).map(({ speech: _, ...m }) => m),
    });
  }

  private restore(from: Snapshot): void {
    this.time = from.time;
    this.pending = from.pending;
    this.nextScan = from.nextScan;
    this.aircraft = from.aircraft.map((a) => unpackAircraft(a, this.airport));
    for (const [callsign, f] of from.flights) this.flights.set(callsign, { ...f, goneAround: f.goneAround ?? -Infinity });
    for (const [runway, time] of from.runwayFree) this.runwayFree.set(runway, time);
    this.landings.push(...from.landings);
    this.incidents.push(...from.incidents);
    for (const [key, { incident, seen }] of from.active) this.active.set(key, { incident: this.incidents[incident]!, seen });
    this.messageCount = from.messageCount;
    this.radio = [...from.radio];
    this.watch();
    this.scan();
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
    if (ac.tower) return { ok: false, error: `${callsign} est avec la tour.` };
    if (parsed.instructions.length === 0) return { ok: true, callsign };

    const outcome = applyInstructions(ac, parsed.instructions, { airport: this.airport, landing: this.landing, radio: this.phraseology });
    if ('error' in outcome) return { ok: false, error: outcome.error };
    this.talk('atc', ac, outcome.order);
    if (!outcome.ok) {
      this.talk('pilot', ac, outcome.refusal);
      return { ok: false, error: outcome.refusal.text };
    }
    this.talk('pilot', ac, outcome.readback);
    // Même en pause, on voit tout de suite si l'ordre règle le conflit.
    this.scan();
    return { ok: true, callsign };
  }

  setAid(id: AidId, on: boolean): void {
    this.aids[id] = on;
    this.scan();
  }

  report(): Report {
    return buildReport(this.landings, this.incidents);
  }

  private tick(): void {
    this.time += TICK;
    for (const ac of [...this.aircraft]) this.fly(ac);
    const gone = this.aircraft.filter((ac) => Math.hypot(ac.pos.x, ac.pos.y) > this.airport.data.range.exit);
    if (gone.length > 0) {
      for (const ac of gone) this.remove(ac);
      for (const ac of gone) {
        this.announce(ac.callsign, `${ac.callsign} a quitté votre secteur sans se poser.`);
        this.incidents.push({ kind: 'exit', time: this.time, callsign: ac.callsign });
      }
    }
    this.watch();
    if (this.time >= this.nextScan) {
      this.nextScan = this.time + TRACK_STEP;
      this.scan();
    }
    if (this.time >= this.nextArrival) {
      const room = this.aircraft.length < this.level.max;
      // Sans place ou sans entrée libre, on retente un peu plus tard.
      this.nextArrival = this.time + (room && this.spawn(0) ? this.interval() : 30);
    }
  }

  private fly(ac: Aircraft): void {
    const armed = ac.armed;
    stepAircraft(ac, TICK);
    if (armed && !ac.armed) {
      if (ac.nav.mode === 'localizer') {
        this.talk('pilot', ac, this.phraseology.established(ac, armed.runway));
        if (this.aids.autoTransfer) this.execute(`${ac.callsign} TWR`);
      } else {
        this.talk('pilot', ac, this.phraseology.overshot(ac, armed.runway));
      }
    }
    if (ac.nav.mode === 'localizer') this.followApproach(ac, ac.nav.ils);
  }

  private followApproach(ac: Aircraft, ils: Ils): void {
    const flight = this.flights.get(ac.callsign)!;
    const { along, cross } = ilsPosition(ils, ac.pos);
    const height = ac.altitude - ils.elevation;

    if (!ac.tower && !flight.reminded && along < REMINDER_NM) {
      flight.reminded = true;
      this.talk('pilot', ac, this.phraseology.finalWithoutTower(ac, ils.runway, Math.max(1, Math.round(along))));
    }
    if (!flight.stabilityChecked && glideAltitude(ils, along) - ils.elevation < STABILITY_HEIGHT) {
      flight.stabilityChecked = true;
      if (ac.altitude - glideAltitude(ils, along) > 200) return this.goAround(ac, ils, 'high');
      if (ac.ias > finalIas(ac.type) + 20) return this.goAround(ac, ils, 'fast');
      if (Math.abs(cross) > 0.15) return this.goAround(ac, ils, 'misaligned');
    }
    if (!ac.tower && along < NO_TOWER_NM) return this.goAround(ac, ils, 'noClearance');
    if (along < OCCUPIED_CHECK_NM && this.time < (this.runwayFree.get(ils.runway) ?? 0)) return this.goAround(ac, ils, 'occupied');
    if (flight.surprise && height < flight.surprise.height) {
      const { reason } = flight.surprise;
      flight.surprise = null;
      return this.goAround(ac, ils, reason, false);
    }
    if (along <= 0) this.land(ac, ils);
  }

  private land(ac: Aircraft, ils: Ils): void {
    const flight = this.flights.get(ac.callsign)!;
    this.landings.push({ time: this.time, callsign: ac.callsign, runway: ils.runway, delay: Math.max(0, this.time - flight.spawned - flight.reference) });
    this.runwayFree.set(ils.runway, this.time + RUNWAY_SECONDS[ac.type.wake]);
    this.remove(ac);
    this.announce(ac.callsign, `${ac.callsign} s'est posé piste ${ils.runway}.`);
  }

  private goAround(ac: Aircraft, ils: Ils, reason: GoAroundReason, avoidable = true): void {
    const flight = this.flights.get(ac.callsign)!;
    flight.goneAround = this.time;
    flight.reminded = flight.stabilityChecked = false;
    ac.nav = { mode: 'missed', ils };
    ac.route = [];
    ac.armed = null;
    ac.tower = false;
    ac.clearedAltitude = ils.missed.altitude;
    ac.clearedIas = null;
    this.incidents.push({ kind: 'goAround', time: this.time, callsign: ac.callsign, reason: GO_AROUND[reason].fr, avoidable });
    this.talk('pilot', ac, this.phraseology.goAround(ac, reason, ils.missed.altitude, ac.altitude < ils.missed.altitude));
  }

  private remove(ac: Aircraft): void {
    this.aircraft = this.aircraft.filter((a) => a !== ac);
    this.flights.delete(ac.callsign);
  }

  private justWentAround(ac: Aircraft): boolean {
    return this.time - this.flights.get(ac.callsign)!.goneAround < GO_AROUND_GRACE;
  }

  /** Relève les fautes au moment où elles se produisent. */
  private watch(): void {
    this.losses = [];
    this.aircraft.forEach((a, i) => {
      for (const b of this.aircraft.slice(i + 1)) {
        if (separated(a, b) || this.justWentAround(a) || this.justWentAround(b)) continue;
        const d = distance(a.pos, b.pos);
        const vertical = Math.abs(a.altitude - b.altitude);
        const serious = d < 1.5 && vertical < 500;
        const incident = this.remember(`${a.callsign} ${b.callsign}`, {
          kind: 'separation', time: this.time, callsigns: [a.callsign, b.callsign], distance: d, vertical, serious,
        });
        if (incident.kind === 'separation') {
          incident.serious ||= serious;
          if (d < incident.distance) Object.assign(incident, { distance: d, vertical });
        }
        this.losses.push({ callsigns: [a.callsign, b.callsign], seconds: 0, distance: d, vertical, advice: null });
      }
    });
    const low = this.low.filter((l) => l.seconds > 0);
    for (const ac of this.aircraft) {
      const minimum = brokenMinimum(ac, this.airport.minimums);
      if (minimum === null) continue;
      const incident = this.remember(ac.callsign, { kind: 'minimum', time: this.time, callsign: ac.callsign, minimum, altitude: ac.altitude });
      if (incident.kind === 'minimum' && minimum - ac.altitude > incident.minimum - incident.altitude) {
        Object.assign(incident, { minimum, altitude: ac.altitude });
      }
      low.push({ callsign: ac.callsign, minimum, seconds: 0 });
    }
    this.low = low;
    for (const [key, { seen }] of this.active) if (this.time - seen > INCIDENT_MEMORY) this.active.delete(key);
  }

  private remember(key: string, incident: Incident): Incident {
    let entry = this.active.get(key);
    if (!entry) {
      entry = { incident, seen: this.time };
      this.active.set(key, entry);
      this.incidents.push(incident);
    }
    entry.seen = this.time;
    return entry.incident;
  }

  /** Prévoit la suite, pour les aides seulement : la partie n'en dépend pas. */
  private scan(): void {
    this.conflicts = [];
    this.low = this.low.filter((l) => l.seconds === 0);
    if (!this.aids.prediction && !this.aids.minimums) return;
    const tracks = new Map<string, State[]>(this.aircraft.map((ac) => [ac.callsign, predictTrack(ac, this.aids.advice ? ADVICE_HORIZON : CONFLICT_HORIZON)]));
    if (this.aids.minimums) {
      for (const [callsign, track] of tracks) {
        const index = track.slice(0, LOW_HORIZON / TRACK_STEP + 1).findIndex((s) => brokenMinimum(s, this.airport.minimums) !== null);
        if (index > 0) this.low.push({ callsign, minimum: brokenMinimum(track[index]!, this.airport.minimums)!, seconds: index * TRACK_STEP });
      }
    }
    if (!this.aids.prediction) return;
    this.aircraft.forEach((a, i) => {
      for (const b of this.aircraft.slice(i + 1)) {
        if (this.justWentAround(a) || this.justWentAround(b)) continue;
        const found = trackConflict(tracks.get(a.callsign)!, tracks.get(b.callsign)!);
        if (!found || found.seconds === 0 || found.seconds > CONFLICT_HORIZON) continue;
        this.conflicts.push({ callsigns: [a.callsign, b.callsign], ...found, vertical: Math.abs(a.altitude - b.altitude), advice: null });
      }
    });
    this.conflicts.sort((a, b) => a.seconds - b.seconds);
    if (!this.aids.advice) return;
    for (const c of this.conflicts.slice(0, 3)) {
      c.advice = advise([this.find(c.callsigns[0])!, this.find(c.callsigns[1])!], tracks, this.airport, ADVICE_HORIZON);
    }
  }

  private interval(): number {
    return (3600 / this.level.arrivalsPerHour) * this.rng.range(0.7, 1.3);
  }

  private talk(from: 'atc' | 'pilot', ac: Aircraft, { text, speech }: Phrase): void {
    this.log({ time: this.time, from, callsign: ac.callsign, text, speech, language: this.phraseology.languageOf(ac) });
  }

  private announce(callsign: string, text: string): void {
    this.log({ time: this.time, from: 'system', callsign, text, language: 'fr' });
  }

  private log(message: RadioMessage): void {
    this.radio.push(message);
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
      const ac = this.createAircraft(star, entry);
      // Le secteur voisin ne nous livre pas deux avions déjà en conflit.
      const track = predictTrack(ac, HANDOVER_HORIZON);
      if (this.aircraft.some((other) => trackConflict(track, predictTrack(other, HANDOVER_HORIZON)))) continue;
      this.admit(ac, entry);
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
    return {
      callsign: operator.code + number,
      telephony: operator.telephony,
      number,
      french: operator.french,
      type,
      star: star.id,
      starEnd: star.legs.at(-1)!.fix,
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
      armed: null,
      tower: false,
      greeted: false,
      pressureGiven: false,
    };
  }

  private admit(ac: Aircraft, entry: Entry): void {
    this.aircraft.push(ac);
    this.flights.set(ac.callsign, {
      spawned: this.time,
      reference: this.referenceTime(entry),
      surprise: this.rng.next() < this.level.surprises ? { height: this.rng.range(300, 800), reason: this.rng.pick(SURPRISES) } : null,
      reminded: false,
      stabilityChecked: false,
      goneAround: -Infinity,
    });
    this.talk('pilot', ac, this.phraseology.firstCall(ac, ac.altitude, ac.star, ac.starEnd));
  }

  /** Temps de vol sans attente : l'arrivée, la jonction avec l'axe à 10 NM, puis la finale. */
  private referenceTime(entry: Entry): number {
    const join = Math.min(...this.landing.map((r) => distance(entry.route.at(-1)!.pos, ilsPoint(this.airport.ils.get(r)!, 10))));
    let along = distance(entry.pos, entry.route[0]!.pos);
    for (let i = 1; i < entry.route.length; i++) along += distance(entry.route[i - 1]!.pos, entry.route[i]!.pos);
    return ((along + join) / 4.2 + 10 / 2.8 + 3) * 60;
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
