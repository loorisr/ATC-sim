import { angleDiff, formatHeading, norm360 } from './geo.ts';
import { minimumIas, type Aircraft, type RouteLeg } from './aircraft.ts';
import { ilsPosition, type Turn } from './ils.ts';
import type { Airport } from './airport.ts';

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
const HIGHEST_ALTITUDE = 24000;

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

const isInstruction = (t: string): boolean => /^(C[GD]?\d{1,3}|[DMA]\d{2,5}|FL?\d{2,3}|V\d{2,3}|VL|DCT|ATT|R|ILS(\d{2}[LCR]?)?|TWR)$/.test(t);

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
    if (altitude % (altitude > 5000 ? 1000 : 500) !== 0) {
      return `Altitude ${altitude} ft : par pas de 500 ft jusqu'à 5000 ft, puis par niveaux entiers (F60, F70…).`;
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
  | { ok: true; order: string; readback: string }
  /** `error` : la demande n'a pas de sens ; `refusal` : le pilote répond qu'il ne peut pas. */
  | { ok: false; error: string }
  | { ok: false; order: string; refusal: string };

/** Applique toutes les instructions, ou aucune si l'une d'elles est refusée. */
export function applyInstructions(ac: Aircraft, instructions: Instruction[], airport: Airport, landing: readonly string[]): Outcome {
  if (instructions.length === 0) return { ok: false, error: `Quelle instruction pour ${ac.callsign} ?` };
  const orders: string[] = [];
  const readbacks: string[] = [];
  const actions: (() => void)[] = [];
  const refusals: string[] = [];

  // Sur l'axe, tout ce qui écarte l'avion de l'ILS annule l'approche.
  const kinds = new Set(instructions.map((i) => i.kind));
  const lateral = instructions.some((i) => family(i) === 'lateral');
  const breaksOff = ac.nav.mode === 'localizer' && !kinds.has('approach') && (lateral || (kinds.has('altitude') && ac.nav.glide));
  if (breaksOff) {
    orders.push("annulez l'approche");
    readbacks.push('approche annulée');
    actions.push(() => (ac.nav = { mode: 'heading', heading: ac.heading, turn: null }));
  }

  for (const i of instructions) {
    switch (i.kind) {
      case 'heading': {
        const heading = norm360(i.heading + airport.magVar);
        const side = i.turn ?? (angleDiff(ac.heading, heading) < 0 ? 'left' : 'right');
        const word = side === 'left' ? 'gauche' : 'droite';
        orders.push(`tournez à ${word} cap ${formatHeading(i.heading)}`);
        readbacks.push(`à ${word} cap ${formatHeading(i.heading)}`);
        actions.push(() => (ac.nav = { mode: 'heading', heading, turn: i.turn }));
        break;
      }
      case 'altitude': {
        const climbs = i.altitude > ac.altitude;
        const label = formatLevel(i.altitude, airport.data.transitionAltitude);
        const same = Math.abs(i.altitude - ac.altitude) < 50;
        orders.push(same ? `maintenez ${label}` : `${climbs ? 'montez' : 'descendez'} ${label}`);
        readbacks.push(same ? `maintenons ${label}` : `${climbs ? 'montons' : 'descendons'} ${label}`);
        if (!same && i.sense && (i.sense === 'climb') !== climbs) {
          refusals.push(`confirmez ${label} ? Nous sommes au ${formatLevel(ac.altitude, airport.data.transitionAltitude)}`);
        } else if (i.altitude > ac.type.ceiling) {
          refusals.push(`impossible, plafond ${formatLevel(ac.type.ceiling, airport.data.transitionAltitude)}`);
        }
        actions.push(() => (ac.clearedAltitude = i.altitude));
        break;
      }
      case 'speed': {
        if (i.ias === null) {
          orders.push('vitesse libre');
          readbacks.push('vitesse libre');
        } else {
          const verb = i.ias < ac.ias - 2 ? 'réduisez' : i.ias > ac.ias + 2 ? 'augmentez' : 'maintenez';
          orders.push(`${verb} vitesse ${i.ias} nœuds`);
          readbacks.push(`vitesse ${i.ias} nœuds`);
          const min = minimumIas(ac);
          const max = ac.type.descentIas + 20;
          if (i.ias < min) refusals.push(`impossible, vitesse minimale ${min} nœuds`);
          else if (i.ias > max) refusals.push(`impossible, vitesse maximale ${max} nœuds`);
        }
        actions.push(() => (ac.clearedIas = i.ias));
        break;
      }
      case 'direct':
      case 'hold': {
        const fix = airport.fixes.get(i.fix);
        if (!fix) return { ok: false, error: `Point « ${i.fix} » inconnu à ${airport.data.shortName}.` };
        if (i.kind === 'direct') {
          orders.push(`direct ${fix.name}`);
          readbacks.push(`direct ${fix.name}`);
          actions.push(() => {
            // Si le point est sur l'arrivée, on garde la suite de la route.
            const index = ac.route.findIndex((l) => l.fix === fix.name);
            const legs: RouteLeg[] = index >= 0 ? ac.route.slice(index) : [{ fix: fix.name, pos: fix.pos }];
            ac.route = legs;
            ac.nav = { mode: 'route' };
          });
        } else {
          orders.push(`attente sur ${fix.name}`);
          readbacks.push(`attente sur ${fix.name}`);
          actions.push(() => {
            ac.nav = { mode: 'hold', fix: fix.name, pos: fix.pos, inbound: ac.heading, phase: 'entry', timer: 0 };
            ac.armed = null;
          });
        }
        break;
      }
      case 'resume': {
        orders.push(`reprenez l'arrivée ${ac.star}`);
        readbacks.push(`reprenons l'arrivée ${ac.star}`);
        if (ac.route.length === 0) refusals.push("nous avons terminé l'arrivée, donnez-nous un cap ou un point");
        actions.push(() => (ac.nav = { mode: 'route' }));
        break;
      }
      case 'approach': {
        const candidates = landing.filter((r) => !i.runway || r === i.runway || r.slice(0, 2) === i.runway).map((r) => airport.ils.get(r)!);
        if (candidates.length === 0) return { ok: false, error: `Piste ${i.runway} : pas en service, on se pose en ${landing.join(' et ')}.` };
        const offset = (ils: (typeof candidates)[number]): number => Math.abs(ilsPosition(ils, ac.pos).cross);
        const ils = candidates.reduce((a, b) => (offset(b) < offset(a) ? b : a));
        orders.push(`autorisé approche ILS ${ils.runway}, rappelez établi`);
        readbacks.push(`autorisés approche ILS ${ils.runway}, rappellerons établis`);
        if (ac.nav.mode === 'hold' && !lateral) refusals.push('nous sommes en attente, donnez-nous un cap pour intercepter');
        else if (ac.nav.mode === 'missed' && !lateral) refusals.push('nous sommes en remise de gaz, donnez-nous un cap');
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
        orders.push('contactez la tour, au revoir');
        readbacks.push('avec la tour, au revoir');
        if (ac.nav.mode !== 'localizer' || breaksOff) refusals.push("nous ne sommes pas encore établis sur l'ILS");
        actions.push(() => (ac.tower = true));
        break;
      }
    }
  }

  const order = `${ac.spoken}, ${orders.join(', ')}.`;
  if (refusals.length > 0) return { ok: false, order, refusal: `${capitalize(refusals.join(', '))}, ${ac.spoken}.` };
  for (const act of actions) act();
  return { ok: true, order, readback: `${capitalize(readbacks.join(', '))}, ${ac.spoken}.` };
}

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** « niveau 80 » au-dessus de l'altitude de transition, « 4000 pieds » en dessous. */
export function formatLevel(altitude: number, transitionAltitude: number): string {
  if (altitude > transitionAltitude) return `niveau ${Math.round(altitude / 100)}`;
  return `${Math.round(altitude / 100) * 100} pieds`;
}
