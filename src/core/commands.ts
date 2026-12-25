import { angleDiff, distance, norm360 } from './geo.ts';
import { minimumIas, type Aircraft, type RouteLeg } from './aircraft.ts';
import { ilsPosition, type Turn } from './ils.ts';
import type { Airport } from './airport.ts';
import type { Exchange, Phrase, Radio } from './phraseology.ts';

export type Instruction =
  | { kind: 'heading'; heading: number; turn: Turn | null }
  | { kind: 'altitude'; altitude: number; sense: 'climb' | 'descend' | null }
  | { kind: 'speed'; ias: number | null }
  | { kind: 'direct'; fix: string }
  | { kind: 'hold'; fix: string }
  | { kind: 'resume' }
  /** runway null : la piste en service dont l'axe est le plus proche. */
  | { kind: 'approach'; runway: string | null }
  | { kind: 'transfer' };

export type Parsed = { ok: true; callsign: string | null; instructions: Instruction[] } | { ok: false; error: string };

export const LOWEST_ALTITUDE = 1500;
export const HIGHEST_ALTITUDE = 24000;
/** Pas des altitudes assignées : 500 ft jusqu'à 5000 ft, 1000 ft au-dessus. */
export const altitudeStep = (altitude: number): number => (altitude > 5000 ? 1000 : 500);

/**
 * Syntaxe : `[indicatif] instruction…`
 * C180 (cap), CG180 / CD180 (par la gauche / droite), D4000 M8000 A4000 F120 (altitude ou niveau),
 * V210 (vitesse), VL (vitesse libre), DCT POINT, ATT POINT, R (reprendre l'arrivée),
 * ILS ou ILS 26L (autorisé à l'approche), TWR (transfert à la tour).
 */
export function parseCommand(text: string, callsigns: readonly string[]): Parsed {
  const tokens = text.trim().toUpperCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { ok: false, error: 'Instruction vide.' };

  let callsign: string | null = null;
  const first = tokens[0]!;
  const exact = callsigns.find((c) => c === first);
  if (exact) {
    callsign = exact;
    tokens.shift();
  } else if (!isInstruction(first)) {
    // Un indicatif partiel suffit s'il ne désigne qu'un avion : « 1234 » pour AFR1234.
    const matches = callsigns.filter((c) => c.endsWith(first) || c.startsWith(first));
    if (matches.length === 0) return { ok: false, error: `« ${first} » : ni un avion en fréquence, ni une instruction connue.` };
    if (matches.length > 1) return { ok: false, error: `« ${first} » désigne plusieurs avions : ${matches.join(', ')}.` };
    callsign = matches[0]!;
    tokens.shift();
  }

  const instructions: Instruction[] = [];
  while (tokens.length > 0) {
    const token = tokens.shift()!;
    const parsed = parseInstruction(token, tokens);
    if (typeof parsed === 'string') return { ok: false, error: parsed };
    if (instructions.some((i) => family(i) === family(parsed)) || (has(instructions, parsed, 'hold') && has(instructions, parsed, 'approach'))) {
      return { ok: false, error: `« ${token} » contredit une instruction précédente.` };
    }
    instructions.push(parsed);
  }
  return { ok: true, callsign, instructions };
}

export const isInstruction = (t: string): boolean => /^(C[GD]?\d{1,3}|[DMA]\d{2,5}|FL?\d{2,3}|V\d{2,3}|VL|DCT|ATT|R|ILS(\d{2}[LCR]?)?|TWR)$/.test(t);

const has = (list: Instruction[], last: Instruction, kind: Instruction['kind']): boolean => [...list, last].some((i) => i.kind === kind);

/** Deux instructions de la même famille se contredisent (un cap et un direct, par exemple). */
function family(i: Instruction): string {
  return ['heading', 'direct', 'hold', 'resume'].includes(i.kind) ? 'lateral' : i.kind;
}

function parseInstruction(token: string, rest: string[]): Instruction | string {
  let m: RegExpExecArray | null;
  if ((m = /^C([GD]?)(\d{1,3})$/.exec(token))) {
    const heading = Number(m[2]);
    if (heading < 1 || heading > 360) return `Cap ${m[2]} invalide : de 001 à 360.`;
    return { kind: 'heading', heading, turn: m[1] === 'G' ? 'left' : m[1] === 'D' ? 'right' : null };
  }
  if ((m = /^([DMA]|FL?)(\d{2,5})$/.exec(token))) {
    const value = Number(m[2]);
    const altitude = m[1]!.startsWith('F') || value <= HIGHEST_ALTITUDE / 100 ? value * 100 : value;
    if (altitude < LOWEST_ALTITUDE || altitude > HIGHEST_ALTITUDE) {
      return `Altitude ${altitude} ft hors limites : de ${LOWEST_ALTITUDE} à ${HIGHEST_ALTITUDE} ft.`;
    }
    if (altitude % altitudeStep(altitude) !== 0) {
      return `Altitude ${altitude} ft : par pas de 500 ft jusqu'à 5000 ft, de 1000 ft au-dessus.`;
    }
    return { kind: 'altitude', altitude, sense: m[1] === 'D' ? 'descend' : m[1] === 'M' ? 'climb' : null };
  }
  if (token === 'VL') return { kind: 'speed', ias: null };
  if ((m = /^V(\d{2,3})$/.exec(token))) return { kind: 'speed', ias: Number(m[1]) };
  if (token === 'R') return { kind: 'resume' };
  if (token === 'TWR') return { kind: 'transfer' };
  if ((m = /^ILS(\d{2}[LCR]?)?$/.exec(token))) {
    return { kind: 'approach', runway: m[1] ?? (/^\d{2}[LCR]?$/.test(rest[0] ?? '') ? rest.shift()! : null) };
  }
  if (token === 'DCT' || token === 'ATT') {
    const fix = rest.shift();
    if (!fix) return `${token} doit être suivi d'un point, par exemple ${token} MUS.`;
    return { kind: token === 'DCT' ? 'direct' : 'hold', fix };
  }
  return `Instruction « ${token} » inconnue.`;
}

export type Outcome =
  | { ok: true; order: Phrase; readback: Phrase }
  /** `error` : la demande n'a pas de sens ; `refusal` : le pilote répond qu'il ne peut pas. */
  | { ok: false; error: string }
  | { ok: false; order: Phrase; refusal: Phrase };

export interface Context {
  airport: Airport;
  landing: readonly string[];
  radio: Radio;
}

/** Applique toutes les instructions, ou aucune si l'une d'elles est refusée. */
export function applyInstructions(ac: Aircraft, instructions: Instruction[], { airport, landing, radio }: Context): Outcome {
  if (instructions.length === 0) return { ok: false, error: `Quelle instruction pour ${ac.callsign} ?` };
  const orders: Phrase[] = [];
  const readbacks: Phrase[] = [];
  const actions: (() => void)[] = [];
  const refusals: Phrase[] = [];
  const say = ({ order, readback }: Exchange): void => {
    orders.push(order);
    readbacks.push(readback);
  };

  // Sur l'axe, tout ce qui écarte l'avion de l'ILS annule l'approche.
  const kinds = new Set(instructions.map((i) => i.kind));
  const lateral = instructions.some((i) => family(i) === 'lateral');
  const breaksOff = ac.nav.mode === 'localizer' && !kinds.has('approach') && (lateral || (kinds.has('altitude') && ac.nav.glide));
  if (breaksOff) {
    say(radio.cancelApproach(ac));
    actions.push(() => (ac.nav = { mode: 'heading', heading: ac.heading, turn: null }));
  }
  const altitude = instructions.find((i) => i.kind === 'altitude')?.altitude ?? ac.clearedAltitude;
  const sense = Math.abs(altitude - ac.altitude) < 50 ? 'maintain' : altitude > ac.altitude ? 'climb' : 'descend';

  for (const i of instructions) {
    switch (i.kind) {
      case 'heading': {
        const heading = norm360(i.heading + airport.magVar);
        const diff = angleDiff(ac.heading, heading);
        const shortest = diff < 0 ? 'left' : 'right';
        const straight = !i.turn && Math.abs(diff) < 2;
        say(radio.turn(ac, i.heading, straight ? null : (i.turn ?? shortest), {
          purpose: ac.nav.mode === 'route' && !kinds.has('approach'),
          longWay: i.turn !== null && i.turn !== shortest && Math.abs(diff) < 170,
        }));
        actions.push(() => (ac.nav = { mode: 'heading', heading, turn: i.turn }));
        break;
      }
      case 'altitude': {
        const withPressure = !ac.pressureGiven && i.altitude <= airport.data.transitionAltitude;
        if (!kinds.has('approach') || !radio.approachIncludesAltitude(ac)) say(radio.altitude(ac, i.altitude, sense, withPressure));
        if (sense !== 'maintain' && i.sense && i.sense !== sense) refusals.push(radio.confirmLevel(ac, i.altitude, ac.altitude));
        else if (i.altitude > ac.type.ceiling) refusals.push(radio.unableLevel(ac, ac.type.ceiling));
        actions.push(() => {
          ac.clearedAltitude = i.altitude;
          ac.pressureGiven ||= withPressure;
        });
        break;
      }
      case 'speed': {
        say(radio.speed(ac, i.ias, i.ias === null || Math.abs(i.ias - ac.ias) <= 2 ? 'maintain' : i.ias < ac.ias ? 'reduce' : 'increase'));
        const min = minimumIas(ac);
        const max = ac.type.descentIas + 20;
        if (i.ias !== null && i.ias < min) refusals.push(radio.unableSpeed(ac, min, 'min'));
        else if (i.ias !== null && i.ias > max) refusals.push(radio.unableSpeed(ac, max, 'max'));
        actions.push(() => (ac.clearedIas = i.ias));
        break;
      }
      case 'direct':
      case 'hold': {
        const fix = airport.fixes.get(i.fix);
        if (!fix) return { ok: false, error: `Point « ${i.fix} » inconnu à ${airport.data.shortName}.` };
        if (i.kind === 'direct') {
          say(radio.direct(ac, fix.name, ac.nav.mode !== 'route'));
          actions.push(() => {
            // Si le point est sur l'arrivée, on garde la suite de la route.
            const index = ac.route.findIndex((l) => l.fix === fix.name);
            const legs: RouteLeg[] = index >= 0 ? ac.route.slice(index) : [{ fix: fix.name, pos: fix.pos }];
            ac.route = legs;
            ac.nav = { mode: 'route' };
          });
        } else {
          say(radio.hold(ac, fix.name));
          actions.push(() => {
            ac.nav = { mode: 'hold', fix: fix.name, pos: fix.pos, inbound: ac.heading, phase: 'entry', timer: 0 };
            ac.armed = null;
          });
        }
        break;
      }
      case 'resume': {
        say(radio.resume(ac, ac.star, ac.starEnd));
        if (ac.route.length === 0) refusals.push(radio.unable(ac, 'routeEnded'));
        actions.push(() => (ac.nav = { mode: 'route' }));
        break;
      }
      case 'approach': {
        const candidates = landing.filter((r) => !i.runway || r === i.runway || r.slice(0, 2) === i.runway).map((r) => airport.ils.get(r)!);
        if (candidates.length === 0) return { ok: false, error: `Piste ${i.runway} : pas en service, on se pose en ${landing.join(' et ')}.` };
        const offset = (ils: (typeof candidates)[number]): number => Math.abs(ilsPosition(ils, ac.pos).cross);
        const ils = candidates.reduce((a, b) => (offset(b) < offset(a) ? b : a));
        const position = radio.position(ac, Math.round(distance(ac.pos, ils.threshold)));
        if (position) orders.unshift(position);
        say(radio.approach(ac, ils.runway, altitude, sense));
        if (ac.nav.mode === 'hold' && !lateral) refusals.push(radio.unable(ac, 'holding'));
        else if (ac.nav.mode === 'missed' && !lateral) refusals.push(radio.unable(ac, 'missed'));
        actions.push(() => {
          if (ac.nav.mode === 'localizer') {
            if (ac.nav.ils.runway === ils.runway) return;
            ac.nav = { mode: 'heading', heading: ac.heading, turn: null };
          }
          ac.armed = ils;
        });
        break;
      }
      case 'transfer': {
        say(radio.transfer(ac));
        if (ac.nav.mode !== 'localizer' || breaksOff) refusals.push(radio.unable(ac, 'notEstablished'));
        actions.push(() => (ac.tower = true));
        break;
      }
    }
  }

  const order = radio.order(ac, orders, !ac.greeted);
  ac.greeted = true;
  if (refusals.length > 0) return { ok: false, order, refusal: radio.readback(ac, refusals) };
  for (const act of actions) act();
  return { ok: true, order, readback: radio.readback(ac, readbacks) };
}
