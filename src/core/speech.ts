import { readNumbers, stripAccents, type Language } from './numbers.ts';

/** Un avion tel que la reconnaissance doit le retrouver dans la phrase entendue. */
export interface Listener {
  callsign: string;
  telephony: string;
  number: string;
}

export interface SpeechContext {
  aircraft: readonly Listener[];
  /** Points utilisables et leur prononciation ; ceux de l'avion ou du terrain. */
  fixes: readonly { name: string; spoken: string }[];
  landing: readonly string[];
  language: Language;
}

export type Heard = { ok: true; command: string } | { ok: false; error: string };

/** Minuscules, sans accents ni ponctuation. « 11,000 » devient 11000 ; « 118.5 » garde ses deux parties. */
const clean = (s: string): string => stripAccents(s.toLowerCase())
  .replace(/(\d)[.,](?=\d{3}(?!\d))/g, '$1').replace(/(\d)[.,](?=\d)/g, '$1 decimale ').replace(/[^a-z0-9]+/g, ' ').trim();

/** Distance de Levenshtein, rapportée à la longueur : 0 identique, 1 sans rapport. */
export function difference(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length]! / Math.max(a.length, b.length, 1);
}

/** Confusions courantes de la reconnaissance vocale sur le vocabulaire aéronautique. */
const CONFUSIONS: Record<Language, [RegExp, string][]> = {
  fr: [
    [/\b(i l s|il s|ils|aile s|iles|hiles|ill s)\b/g, 'ils'],
    [/\b(cape|cab|caps|cappe|quand cap)\b/g, 'cap'],
    [/\b(niveaux|nivo)\b/g, 'niveau'],
    [/\b(pied|pieds)\b/g, 'pieds'],
    [/\b(directe|directs|directement)\b/g, 'direct'],
    [/\b(descends|descendre|descendait|descendez vers)\b/g, 'descendez'],
    [/\b(monte|monter|montee)\b/g, 'montez'],
    [/\b(tourne|tourner|tournee)\b/g, 'tournez'],
    [/\b(reduis|reduire)\b/g, 'reduisez'],
    [/\b(contacte|contacter)\b/g, 'contactez'],
  ],
  en: [
    [/\b(i l s|ill s|eye l s|ils|isles|ails)\b/g, 'ils'],
    [/\b(headings|hedding|heading two)\b(?= \d{3}\b)/g, 'heading'],
    [/\b(descent|descends|decent|dissent)\b/g, 'descend'],
    [/\b(climbs|clime)\b/g, 'climb'],
    [/\b(localiser|localizers)\b/g, 'localizer'],
    [/\b(not|knot|nuts)\b/g, 'knots'],
  ],
};

/** Réglages lus dans la phrase, dans l'ordre où la commande les attend. */
interface Orders {
  lateral?: string;
  altitude?: string;
  speed?: string;
  approach?: string;
  transfer?: string;
}

/**
 * Traduit une phrase de contrôleur en commande : « Air France douze trente-quatre, tournez à gauche cap deux cent dix,
 * descendez quatre mille pieds » donne « AFR1234 CG210 D4000 ». Sans indicatif, la commande vise l'avion choisi.
 */
export function interpretSpeech(transcript: string, context: SpeechContext): Heard {
  const { language } = context;
  let text = readNumbers(clean(transcript), language);
  for (const [pattern, word] of CONFUSIONS[language]) text = text.replace(pattern, word);
  const found = findCallsign(text, context.aircraft);
  if ('error' in found) return { ok: false, error: found.error };
  const orders = language === 'fr' ? readFrench(found.rest, context) : readEnglish(found.rest, context);
  if (typeof orders === 'string') return { ok: false, error: orders };
  const parts = [found.callsign, orders.lateral, orders.altitude, orders.speed, orders.approach, orders.transfer].filter(Boolean);
  if (parts.length === (found.callsign ? 1 : 0)) return { ok: false, error: 'aucune instruction reconnue' };
  return { ok: true, command: parts.join(' ') };
}

function findCallsign(text: string, aircraft: readonly Listener[]): { callsign: string | null; rest: string } | { error: string } {
  const words = text.split(' ');
  // Compagnie d'abord : la suite de mots la plus proche d'un indicatif connu, en début de phrase.
  let best: { name: string; end: number; score: number } | null = null;
  for (const name of new Set(aircraft.map((a) => a.telephony))) {
    const target = clean(name).replaceAll(' ', '');
    const length = name.split(' ').length;
    for (let start = 0; start < Math.min(3, words.length); start++) {
      for (const size of [length, length + 1, length - 1]) {
        if (size < 1 || start + size > words.length) continue;
        const group = words.slice(start, start + size);
        if (group.some((w) => /^\d+$/.test(w))) continue;
        const score = difference(group.join(''), target);
        if (score <= 0.34 && (!best || score < best.score)) best = { name, end: start + size, score };
      }
    }
  }
  const at = best ? best.end : 0;
  const number = /^\d{1,4}$/.test(words[at] ?? '') ? words[at]! : null;
  const pool = best ? aircraft.filter((a) => a.telephony === best.name) : aircraft;
  if (number) {
    const skip = /^(heavy|super)$/.test(words[at + 1] ?? '') ? 2 : 1;
    const rest = words.slice(at + skip).join(' ');
    const exact = pool.filter((a) => a.number === number);
    if (exact.length === 1) return { callsign: exact[0]!.callsign, rest };
    // Un seul chiffre mal entendu, sans autre candidat : c'est lui.
    const near = best ? pool.filter((a) => a.number.length === number.length && difference(a.number, number) * number.length <= 1) : [];
    if (near.length === 1) return { callsign: near[0]!.callsign, rest };
    return { error: `aucun avion ${best ? `${best.name} ${number}` : number} en fréquence` };
  }
  if (best) return pool.length === 1 ? { callsign: pool[0]!.callsign, rest: words.slice(at).join(' ') } : { error: `quel vol ${best.name} ?` };
  return { callsign: null, rest: text };
}

const heading = (value: string, side: string | undefined, left: string): string => `C${side ? (side === left ? 'G' : 'D') : ''}${value.padStart(3, '0')}`;

function findFix(rest: string, { fixes }: SpeechContext): string | null {
  const words = rest.split(' ').slice(0, 4);
  let best: { name: string; score: number } | null = null;
  for (const { name, spoken } of fixes) {
    for (const target of new Set([clean(spoken).replaceAll(' ', ''), name.toLowerCase()])) {
      for (let size = 1; size <= words.length; size++) {
        const score = difference(words.slice(0, size).join(''), target);
        if (score <= 0.45 && (!best || score < best.score)) best = { name, score };
      }
    }
  }
  return best?.name ?? null;
}

/** Piste citée après « piste » ou « ILS ». Sans numéro, l'axe le plus proche. */
function runway(text: string, sides: Record<string, string>, landing: readonly string[]): string {
  const m = /(?:piste|runway|ils)\s(\d{1,2})(?:\s(\w+))?/.exec(text);
  if (!m) return 'ILS';
  const id = m[1]!.padStart(2, '0') + (sides[m[2] ?? ''] ?? '');
  // « 26 » sans côté : on précise seulement si une seule piste correspond.
  const matches = landing.filter((r) => r.startsWith(id));
  return `ILS ${matches.length === 1 ? matches[0] : id}`;
}

function readFrench(text: string, context: SpeechContext): Orders | string {
  const out: Orders = {};
  let m: RegExpExecArray | null;
  if ((m = /(?:(gauche|droite)\s(?:(?:je repete )?a (?:gauche|droite) )?)?(?:au |le )?cap (?:au )?(?:(de) )?(\d{1,3})\b/.exec(text))) {
    // « cap de 70 » : le « deux » de 270 a été pris pour « de ».
    const value = m[2] && m[3]!.length === 2 ? `2${m[3]}` : m[3]!;
    out.lateral = heading(value, m[1], 'gauche');
  } else if ((m = /\b(?:direct|attente|attendez)\s(?:(?:sur|vers|a|au) )?(.+)/.exec(text))) {
    const fix = findFix(m[1]!, context);
    if (!fix) return 'point non reconnu';
    out.lateral = `${/^direct/.test(m[0]) ? 'DCT' : 'ATT'} ${fix}`;
  } else if (/\breprenez (votre navigation|l arrivee|votre arrivee)/.test(text)) {
    out.lateral = 'R';
  }

  const verb = /\b(descendez|montez|maintenez)\b/.exec(text)?.[1];
  const letter = verb === 'descendez' ? 'D' : verb === 'montez' ? 'M' : 'A';
  if ((m = /\bniveau (?:de vol )?(\d{2,3})\b/.exec(text))) out.altitude = verb && verb !== 'maintenez' ? `${letter}${m[1]}` : `F${m[1]}`;
  else if ((m = /\b(?:descendez|montez|maintenez|altitude)\s(?:(?:a|vers|jusqu a|altitude) )*(\d{2,5})(?! noeuds)\b/.exec(text)) || (m = /\b(\d{4,5}) pieds\b/.exec(text))) {
    out.altitude = `${letter}${m[1]}`;
  }

  if (/\bvitesse libre\b/.test(text)) out.speed = 'VL';
  else if ((m = /\b(?:vitesse|reduisez|augmentez)\s(?:(?:a|la|vitesse|maintenez) )*(\d{2,3})\b/.exec(text)) || (m = /\b(\d{2,3}) noeuds\b/.exec(text))) out.speed = `V${m[1]}`;

  if (/\bapproche\b|\bils\b|\binterceptez\b/.test(text) && !/annulez/.test(text)) {
    out.approach = runway(text, { gauche: 'L', droite: 'R', centre: 'C' }, context.landing);
  }
  if (/\bcontactez\b|\btour \d{3}\b|\bavec la tour\b|\bpassez (?:avec|sur) la tour\b/.test(text)) out.transfer = 'TWR';
  return out;
}

function readEnglish(text: string, context: SpeechContext): Orders | string {
  const out: Orders = {};
  let m: RegExpExecArray | null;
  if ((m = /(?:\b(left|right)\s(?:turn )?(?:(?:i )?say again (?:left|right) )?)?(?:fly |to )?heading (?:(to|too|for) )?(\d{1,3})\b/.exec(text))) {
    // « heading to 70 » : le « two » de 270 a été pris pour « to ».
    const value = m[2] && m[3]!.length === 2 ? `${m[2] === 'for' ? 4 : 2}${m[3]}` : m[3]!;
    out.lateral = heading(value, m[1], 'left');
  } else if ((m = /\b(?:direct|hold)\s(?:(?:to|at|over|the) )?(.+)/.exec(text))) {
    const fix = findFix(m[1]!, context);
    if (!fix) return 'point non reconnu';
    out.lateral = `${/^direct/.test(m[0]) ? 'DCT' : 'ATT'} ${fix}`;
  } else if (/\bresume (own navigation|your own navigation|the .*arrival|.*arrival)/.test(text)) {
    out.lateral = 'R';
  }

  const verb = /\b(descend|climb|maintain)\b/.exec(text)?.[1];
  const letter = verb === 'descend' ? 'D' : verb === 'climb' ? 'M' : 'A';
  if ((m = /\b(?:flight )?level (\d{2,3})\b/.exec(text))) out.altitude = verb && verb !== 'maintain' ? `${letter}${m[1]}` : `F${m[1]}`;
  else if ((m = /\b(?:descend|climb|maintain|altitude)\s(?:(?:and|maintain|to|at|altitude) )*(\d{4,5})\b/.exec(text)) || (m = /\b(\d{4,5}) feet\b/.exec(text))) {
    out.altitude = `${letter}${m[1]}`;
  }

  if (/\b(resume normal speed|no speed restrictions?)\b/.test(text)) out.speed = 'VL';
  else if ((m = /\b(?:speed|reduce|increase)\s(?:(?:speed|to) )*(\d{2,3})\b/.exec(text)) || (m = /\b(\d{2,3}) knots\b/.exec(text))) out.speed = `V${m[1]}`;

  if (/\bcleared (?:for )?(?:the )?(?:ils|approach)\b|\bils\b|\bintercept\b/.test(text) && !/cancel/.test(text)) {
    out.approach = runway(text, { left: 'L', right: 'R', center: 'C', centre: 'C' }, context.landing);
  }
  if (/\bcontact\b.*\btower\b|\btower (?:on )?\d{3}\b/.test(text)) out.transfer = 'TWR';
  return out;
}
