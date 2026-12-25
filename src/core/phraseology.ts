import type { AirportData, Dialect } from './airport.ts';
import type { AircraftType } from './performance.ts';
import { englishAltitude, frenchFlightNumber, frenchNumber, groupedFlightNumber, spell, type Language } from './numbers.ts';
import type { Turn } from './ils.ts';

/**
 * Ce qui s'affiche et ce qui se prononce.
 * Sources : manuel de phraséologie de la DSNA (français et anglais), CAP 413 (Royaume-Uni), FAA JO 7110.65 (États-Unis).
 */
export interface Phrase {
  text: string;
  speech: string;
}

/** Un ordre du contrôleur et son collationnement par le pilote. */
export interface Exchange {
  order: Phrase;
  readback: Phrase;
}

/** Ce que la phraséologie doit savoir d'un avion. */
export interface Station {
  telephony: string;
  number: string;
  /** Équipage francophone : il parle français là où le contrôle le parle aussi. */
  french: boolean;
  type: AircraftType;
}

/** Langue de la fréquence : celle que chacun parlerait vraiment, ou tout en français. */
export type RadioLanguage = 'real' | 'fr';

type Piece = Phrase | string;

const same = (text: string): Phrase => ({ text, speech: text });

function p(strings: TemplateStringsArray, ...parts: Piece[]): Phrase {
  const out = { text: strings[0]!, speech: strings[0]! };
  parts.forEach((part, i) => {
    const piece = typeof part === 'string' ? same(part) : part;
    out.text += piece.text + strings[i + 1]!;
    out.speech += piece.speech + strings[i + 1]!;
  });
  return out;
}

const join = (pieces: Phrase[]): Phrase => ({ text: pieces.map((x) => x.text).join(', '), speech: pieces.map((x) => x.speech).join(', ') });

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const sentence = (pieces: Phrase[]): Phrase => {
  const { text, speech } = join(pieces);
  return { text: `${capital(text)}.`, speech: `${capital(speech)}.` };
};

const NATO = ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Whiskey', 'X-ray', 'Yankee', 'Zulu'];
const nato = (letter: string): string => NATO[letter.toUpperCase().charCodeAt(0) - 65]!;

/** Noms de points américains écrits sans leurs voyelles : la façon dont on les dit. */
const SAID: Record<string, string> = {
  CAMRN: 'Cameron', PAWLN: 'Pawling', OZZZI: 'Ozzie', ONDRE: 'Andre', CHPPR: 'Chopper', GLAVN: 'Glavine', HOBTT: 'Hobbit', GNDLF: 'Gandalf',
  SITTH: 'Sith', JJEDI: 'Jedi', ANJLL: 'Angel', HLYWD: 'Hollywood', SNSTT: 'Sunset', IRNMN: 'Iron Man', RYDRR: 'Ryder', HUULL: 'Hull',
  BIGBR: 'Big Bear', BRUEN: 'Bruin', MDNYT: 'Midnight', ZUUMA: 'Zuma', BDEGA: 'Bodega', DYAMD: 'Diamond', YOSEM: 'Yosemite', SERFR: 'Surfer',
  PIRAT: 'Pirate', ALWYS: 'Always', STLER: 'Steeler', WWAVS: 'Waves', KLANI: 'Kailani', INOYI: 'Inouye', MAGGI: 'Maggie', OPACA: 'Opaka',
  EDDYY: 'Eddie', ARCHI: 'Archie', CLIFY: 'Cliffy', PETYR: 'Peter', GADDO: 'Gado', SEAVU: 'Sea View', CRCUS: 'Circus', KEAVY: 'Keavy',
  YURII: 'Yuri', HITTT: 'Hit', KYMMY: 'Kimmy', POOBA: 'Pooba', BRIXX: 'Bricks', BRINY: 'Briny', FAITH: 'Faith', ROBER: 'Rober',
};

/** Raisons d'une remise de gaz : pour le bilan, puis telles que le pilote les annonce. */
export const GO_AROUND = {
  high: { fr: 'trop haut', en: 'too high' },
  fast: { fr: 'trop rapide, approche non stabilisée', en: 'unstable approach' },
  misaligned: { fr: "non aligné sur l'axe", en: 'not lined up' },
  noClearance: { fr: "sans autorisation d'atterrissage", en: 'no landing clearance' },
  occupied: { fr: 'piste occupée', en: 'traffic on the runway' },
  vehicle: { fr: 'véhicule sur la piste', en: 'vehicle on the runway' },
  birds: { fr: "oiseaux dans l'axe", en: 'birds on final' },
  tower: { fr: 'sur instruction de la tour', en: 'on tower instructions' },
  flaps: { fr: 'problème de volets', en: 'flap problem' },
} as const;
export type GoAroundReason = keyof typeof GO_AROUND;

/** « niveau 80 » au-dessus de l'altitude de transition, « 4000 pieds » en dessous. Pour l'affichage. */
export function formatLevel(altitude: number, transitionAltitude: number): string {
  if (altitude > transitionAltitude) return `niveau ${Math.round(altitude / 100)}`;
  return `${Math.round(altitude / 100) * 100} pieds`;
}

const pad3 = (n: number): string => String(n).padStart(3, '0');

export class Radio {
  /** Lettre de l'information ATIS en vigueur. */
  readonly atis: string;
  readonly qnh: number;
  language: RadioLanguage;
  private readonly data: AirportData;

  constructor(data: AirportData, options: { atis?: string; qnh?: number; language?: RadioLanguage } = {}) {
    this.data = data;
    this.atis = options.atis ?? 'K';
    this.qnh = options.qnh ?? 1013;
    this.language = options.language ?? 'real';
  }

  languageOf(s: Station): Language {
    if (this.language === 'fr') return 'fr';
    return this.data.phraseology === 'fr' && s.french ? 'fr' : 'en';
  }

  /** Variante d'anglais : celle du manuel français, britannique ou américaine. */
  private dialect(s: Station): 'fr' | Exclude<Dialect, 'fr'> | 'fr-en' {
    if (this.languageOf(s) === 'fr') return 'fr';
    return this.data.phraseology === 'fr' ? 'fr-en' : this.data.phraseology;
  }

  /* ---------- Éléments ---------- */

  callsign(s: Station, first = false): Phrase {
    const d = this.dialect(s);
    const speech = d === 'fr' ? frenchFlightNumber(s.number) : d === 'faa' ? groupedFlightNumber(s.number) : spell(s.number, 'en');
    // La catégorie de sillage s'annonce au premier contact ; à chaque message aux États-Unis.
    const wake = (first || d === 'faa') && s.type.wake === 'H' ? (s.type.id === 'A388' ? ' Super' : ' Heavy') : '';
    return { text: `${s.telephony} ${s.number}${wake}`, speech: `${s.telephony} ${speech}${wake}` };
  }

  fixName(name: string): Phrase {
    const beacon = this.data.fixes[name]?.name;
    return { text: name, speech: beacon ?? SAID[name] ?? capital(name.toLowerCase()) };
  }

  /** « NISAR 8R », « CAMRN5 » ; `null` pour les trajets propres au jeu, qui n'ont pas de nom officiel. */
  private starName(id: string, language: Language): Phrase | null {
    const m = /(?:^|\s)([A-Z]{3,5})\s?(\d)([A-Z]?)$/.exec(id);
    if (!m) return null;
    const suffix = [spell(m[2]!, language), m[3] ? nato(m[3]) : ''].filter(Boolean).join(' ');
    return { text: `${m[1]} ${m[2]}${m[3]}`, speech: `${this.fixName(m[1]!).speech} ${suffix}` };
  }

  private heading(n: number, d: string): Phrase {
    const text = pad3(n);
    if (d === 'fr') return { text, speech: n < 100 ? spell(text, 'fr') : frenchNumber(n) };
    const speech = n % 100 === 0 && d !== 'faa' ? `${spell(text[0]!, 'en')} hundred` : spell(text, 'en');
    // CAP 413 : « degrees » après un cap qui finit par zéro, pour ne pas le confondre avec un niveau.
    const degrees = d === 'icao' && n % 10 === 0 ? ' degrees' : '';
    return { text: text + degrees, speech: speech + degrees };
  }

  /** Niveau ou altitude, avec l'unité. */
  level(altitude: number, s: Station): Phrase {
    const d = this.dialect(s);
    const hundreds = Math.round(altitude / 100);
    if (altitude > this.data.transitionAltitude || (d === 'faa' && altitude >= 18_000)) {
      if (d === 'fr') {
        // Usage courant : 240 se dit « deux quarante ».
        const rest = hundreds % 100;
        const speech = hundreds > 200 && rest >= 10 ? `deux ${frenchNumber(rest)}` : frenchNumber(hundreds);
        return { text: `niveau ${hundreds}`, speech: `niveau ${speech}` };
      }
      const word = d === 'fr-en' ? 'level' : 'flight level';
      return { text: `${word} ${hundreds}`, speech: `${word} ${hundreds % 100 === 0 && d !== 'faa' ? `${spell(String(hundreds / 100), 'en')} hundred` : spell(String(hundreds), 'en')}` };
    }
    const feet = hundreds * 100;
    if (d === 'fr') return { text: `${feet} pieds`, speech: `${frenchNumber(feet)} pieds` };
    if (d === 'faa') return { text: feet.toLocaleString('en-US'), speech: englishAltitude(feet) };
    return { text: `${feet} feet`, speech: `${englishAltitude(feet)} feet` };
  }

  private knots(ias: number, d: string): Phrase {
    if (d === 'fr') return { text: `${ias} nœuds`, speech: `${frenchNumber(ias)} nœuds` };
    const speech = ias % 100 === 0 && d !== 'faa' ? `${spell(String(ias / 100), 'en')} hundred` : spell(String(ias), 'en');
    return { text: `${ias} knots`, speech: `${speech} knots` };
  }

  private runway(id: string, d: string): Phrase {
    const side = { L: d === 'fr' ? 'gauche' : 'left', R: d === 'fr' ? 'droite' : 'right', C: d === 'fr' ? 'centre' : 'center' }[id.slice(2)];
    // Aux États-Unis, la piste 04 se dit « four ».
    const number = d === 'faa' ? String(Number(id.slice(0, 2))) : id.slice(0, 2);
    const speech = d === 'fr' ? (number[0] === '0' ? spell(number, 'fr') : frenchNumber(Number(number))) : spell(number, 'en');
    const word = d === 'fr' ? 'piste' : 'runway';
    return { text: [word, number, side].filter(Boolean).join(' '), speech: [word, speech, side].filter(Boolean).join(' ') };
  }

  private frequency(value: string, d: string): Phrase {
    const [mega, rest] = value.split('.') as [string, string];
    // Six chiffres, sauf si les deux derniers sont des zéros.
    const decimals = rest.replace(/00$/, '');
    if (d === 'fr') return { text: `${mega},${decimals}`, speech: `${frenchNumber(Number(mega))} décimale ${spell(decimals, 'fr')}` };
    return { text: `${mega}.${decimals}`, speech: `${spell(mega, 'en')} ${d === 'faa' ? 'point' : 'decimal'} ${spell(decimals, 'en')}` };
  }

  private pressure(d: string): Phrase {
    if (d === 'fr') return { text: `QNH ${this.qnh}`, speech: `Q N H ${frenchNumber(this.qnh)}` };
    if (this.data.phraseology === 'faa') {
      const inches = (this.qnh * 0.02953).toFixed(2);
      return { text: `altimeter ${inches}`, speech: `altimeter ${spell(inches.replace('.', ''), 'en')}` };
    }
    return { text: `QNH ${this.qnh}`, speech: `Q N H ${spell(String(this.qnh), 'en')}` };
  }

  private unit(which: 'facility' | 'tower', d: string): string {
    const { fr, en } = this.data[which];
    return d === 'fr' ? (fr ?? en) : en;
  }

  /* ---------- Messages complets ---------- */

  /** Le contrôleur nomme l'avion d'abord. Au premier échange, il salue et annonce l'identification. */
  order(s: Station, orders: Phrase[], first: boolean): Phrase {
    const d = this.dialect(s);
    const opening = !first ? [] : d === 'fr' ? [same('bonjour'), same('identifié radar')]
      : d === 'faa' ? [same(this.unit('facility', d)), this.pressure(d)] : [same('good morning'), same('radar identified')];
    return sentence([this.callsign(s), ...opening, ...orders]);
  }

  /** Le pilote répète les éléments de l'ordre, puis son indicatif. */
  readback(s: Station, readbacks: Phrase[]): Phrase {
    return sentence([...readbacks, this.callsign(s)]);
  }

  /** Premier appel : organisme, indicatif, niveau, arrivée, information ATIS. */
  firstCall(s: Station, altitude: number, star: string, lastFix: string): Phrase {
    const d = this.dialect(s);
    const name = this.starName(star, d === 'fr' ? 'fr' : 'en');
    const via = d === 'fr' ? (name ? p`arrivée ${name}` : p`vers ${this.fixName(lastFix)}`) : name ? p`${name} arrival` : p`inbound ${this.fixName(lastFix)}`;
    return sentence([
      same(this.unit('facility', d)),
      ...(d === 'fr' ? [same('bonjour')] : d === 'faa' ? [] : [same('good morning')]),
      this.callsign(s, true), this.level(altitude, s), via, same(`information ${nato(this.atis)}`),
    ]);
  }

  established(s: Station, runway: string): Phrase {
    const d = this.dialect(s);
    return sentence([this.callsign(s), d === 'fr' ? p`établi ILS ${this.runway(runway, d)}` : p`established ${d === 'icao' ? 'localiser' : 'localizer'} ${this.runway(runway, d)}`]);
  }

  overshot(s: Station, runway: string): Phrase {
    const d = this.dialect(s);
    return sentence([this.callsign(s), ...(d === 'fr'
      ? [p`nous avons traversé l'axe ${this.runway(runway, d)}`, same('demandons un nouveau cap')]
      : [p`we went through the ${d === 'icao' ? 'localiser' : 'localizer'} ${this.runway(runway, d)}`, same('request vectors')])]);
  }

  finalWithoutTower(s: Station, runway: string, miles: number): Phrase {
    const d = this.dialect(s);
    const count = { text: String(miles), speech: d === 'fr' ? (miles === 1 ? 'un' : frenchNumber(miles)) : spell(String(miles), 'en') };
    return sentence([this.callsign(s), ...(d === 'fr'
      ? [p`${count} nautique${miles > 1 ? 's' : ''} en finale ${this.runway(runway, d)}`, same('demandons la tour')]
      : [p`${count} mile${miles > 1 ? 's' : ''} final ${this.runway(runway, d)}`, same('request tower')])]);
  }

  goAround(s: Station, reason: GoAroundReason, altitude: number, climbs: boolean): Phrase {
    const d = this.dialect(s);
    const why = GO_AROUND[reason];
    return sentence([this.callsign(s), ...(d === 'fr'
      ? [same('remettons les gaz'), same(why.fr), p`${climbs ? 'montons' : 'descendons'} ${this.level(altitude, s)}`]
      : [same('going around'), same(why.en), p`${climbs ? 'climbing' : 'descending'} ${this.level(altitude, s)}`])]);
  }

  /* ---------- Instructions ---------- */

  /** `purpose` : premier guidage après l'arrivée publiée, on en donne la raison. `longWay` : virage inhabituel, on insiste. */
  turn(s: Station, heading: number, side: Turn | null, { purpose = false, longWay = false } = {}): Exchange {
    const d = this.dialect(s);
    const h = this.heading(heading, d);
    if (d === 'fr') {
      const word = side === 'left' ? 'gauche' : 'droite';
      const why = purpose ? ', guidage ILS' : '';
      if (!side) return { order: p`continuez cap ${h}${why}`, readback: p`continuons cap ${h}` };
      return { order: p`tournez à ${word}${longWay ? `, je répète à ${word},` : ''} cap ${h}${why}`, readback: p`tournons à ${word} cap ${h}` };
    }
    const why = purpose ? (d === 'faa' ? ', vectors to the final approach course' : ', vectoring ILS') : '';
    if (!side) return { order: p`${d === 'faa' ? 'fly' : 'continue'} heading ${h}${why}`, readback: p`heading ${h}` };
    return {
      order: p`turn ${side}${longWay ? `, I say again ${side},` : ''} heading ${h}${why}`,
      readback: d === 'faa' ? p`${side} heading ${h}` : p`turning ${side} heading ${h}`,
    };
  }

  /** `withPressure` : première altitude donnée au calage QNH. */
  altitude(s: Station, target: number, sense: 'climb' | 'descend' | 'maintain', withPressure: boolean): Exchange {
    const d = this.dialect(s);
    const level = this.level(target, s);
    const pressure = withPressure && d !== 'faa' ? p`, ${this.pressure(d)}` : '';
    if (d === 'fr') {
      const verb = { climb: 'montez', descend: 'descendez', maintain: 'maintenez' }[sense];
      return { order: p`${verb} ${level}${pressure}`, readback: p`${verb.replace(/ez$/, 'ons')} ${level}${pressure}` };
    }
    if (d === 'faa') {
      if (sense === 'maintain') return { order: p`maintain ${level}`, readback: p`maintaining ${level}` };
      return { order: p`${sense} and maintain ${level}`, readback: p`${sense === 'climb' ? 'climbing' : 'descending'} ${level}` };
    }
    const isAltitude = target <= this.data.transitionAltitude;
    const to = isAltitude && d === 'icao' ? 'altitude ' : '';
    const order = sense === 'maintain' ? 'maintain' : d === 'icao' && isAltitude ? `${sense} to` : sense;
    const back = { climb: 'climbing', descend: 'descending', maintain: 'maintaining' }[sense];
    return { order: p`${order} ${to}${level}${pressure}`, readback: p`${back} ${to}${level}${pressure}` };
  }

  speed(s: Station, ias: number | null, sense: 'reduce' | 'increase' | 'maintain'): Exchange {
    const d = this.dialect(s);
    if (ias === null) {
      const text = d === 'fr' ? 'vitesse libre' : d === 'faa' ? 'resume normal speed' : 'no speed restrictions';
      return { order: same(text), readback: same(d === 'faa' ? 'normal speed' : text) };
    }
    const kt = this.knots(ias, d);
    if (d === 'fr') {
      const verb = { reduce: 'réduisez', increase: 'augmentez', maintain: 'maintenez' }[sense];
      return { order: p`${verb} vitesse ${kt}`, readback: p`${verb.replace(/ez$/, 'ons')} vitesse ${kt}` };
    }
    const back = { reduce: 'reducing', increase: 'increasing', maintain: 'maintaining' }[sense];
    return sense === 'maintain' ? { order: p`maintain ${kt}`, readback: p`${back} ${kt}` } : { order: p`${sense} speed to ${kt}`, readback: p`${back} ${kt}` };
  }

  /** `resumes` : l'avion était guidé au cap, il reprend sa propre navigation. */
  direct(s: Station, fix: string, resumes: boolean): Exchange {
    const d = this.dialect(s);
    const name = this.fixName(fix);
    if (d === 'fr') return { order: p`${resumes ? 'reprenez votre navigation, ' : ''}direct ${name}`, readback: p`direct ${name}` };
    if (d === 'faa') return { order: p`proceed direct ${name}`, readback: p`direct ${name}` };
    return { order: p`${resumes ? 'resume own navigation ' : 'proceed '}direct ${name}`, readback: p`direct ${name}` };
  }

  hold(s: Station, fix: string): Exchange {
    const d = this.dialect(s);
    const name = this.fixName(fix);
    if (d === 'fr') return { order: p`attendez sur ${name}`, readback: p`attendrons sur ${name}` };
    return d === 'faa' ? { order: p`hold at ${name}, as published`, readback: p`hold at ${name}, as published` } : { order: p`hold at ${name}`, readback: p`will hold at ${name}` };
  }

  resume(s: Station, star: string, lastFix: string): Exchange {
    const d = this.dialect(s);
    const name = this.starName(star, d === 'fr' ? 'fr' : 'en');
    if (d === 'fr') {
      const what = name ? p`arrivée ${name}` : p`vers ${this.fixName(lastFix)}`;
      return { order: p`reprenez votre navigation, ${what}`, readback: p`reprenons notre navigation, ${what}` };
    }
    const what = name ? p`${name} arrival` : p`to ${this.fixName(lastFix)}`;
    return d === 'faa' ? { order: p`resume the ${what}`, readback: p`resuming the ${what}` } : { order: p`resume own navigation, ${what}`, readback: p`own navigation, ${what}` };
  }

  /** Aux États-Unis, l'autorisation d'approche commence par la position. */
  position(s: Station, miles: number): Phrase | null {
    if (this.dialect(s) !== 'faa' || miles < 3) return null;
    return p`${{ text: String(miles), speech: spell(String(miles), 'en') }} miles from the runway`;
  }

  /** L'autorisation d'approche reprend l'altitude à tenir (JO 7110.65, 5-9-4) : inutile de la donner à part. */
  approachIncludesAltitude(s: Station): boolean {
    return this.dialect(s) === 'faa';
  }

  approach(s: Station, runway: string, altitude: number, sense: 'climb' | 'descend' | 'maintain'): Exchange {
    const d = this.dialect(s);
    const rwy = this.runway(runway, d);
    if (d === 'fr') return { order: p`autorisé approche ILS ${rwy}, rappelez établi`, readback: p`autorisé approche ILS ${rwy}, rappellerons établi` };
    if (d === 'faa') {
      const level = this.level(altitude, s);
      return {
        order: p`${sense === 'maintain' ? '' : `${sense} and `}maintain ${level} until established on the localizer, cleared ILS ${rwy} approach`,
        readback: p`${level} until established, cleared ILS ${rwy}`,
      };
    }
    return { order: p`cleared ILS approach ${rwy}, report established`, readback: p`cleared ILS approach ${rwy}, will report established` };
  }

  cancelApproach(s: Station): Exchange {
    return this.languageOf(s) === 'fr'
      ? { order: same("annulez l'approche"), readback: same('approche annulée') }
      : { order: same('cancel approach clearance'), readback: same('approach cancelled') };
  }

  transfer(s: Station): Exchange {
    const d = this.dialect(s);
    const frequency = this.frequency(this.data.tower.frequency, d);
    const tower = this.unit('tower', d);
    if (d === 'fr') return { order: p`contactez ${tower} ${frequency}, au revoir`, readback: p`${tower} ${frequency}, au revoir` };
    return { order: p`contact ${tower} ${frequency}, good day`, readback: d === 'faa' ? p`${frequency}, good day` : p`${tower} ${frequency}, good day` };
  }

  /* ---------- Refus du pilote ---------- */

  unableSpeed(s: Station, limit: number, which: 'min' | 'max'): Phrase {
    const kt = this.knots(limit, this.dialect(s));
    return this.languageOf(s) === 'fr'
      ? p`impossible, vitesse ${which === 'min' ? 'minimale' : 'maximale'} ${kt}`
      : p`unable, ${which === 'min' ? 'minimum' : 'maximum'} speed ${kt}`;
  }

  unableLevel(s: Station, ceiling: number): Phrase {
    return this.languageOf(s) === 'fr' ? p`impossible, plafond ${this.level(ceiling, s)}` : p`unable, maximum ${this.level(ceiling, s)}`;
  }

  confirmLevel(s: Station, target: number, current: number): Phrase {
    return this.languageOf(s) === 'fr'
      ? p`confirmez ${this.level(target, s)}, nous sommes ${current > this.data.transitionAltitude ? 'au' : 'à'} ${this.level(current, s)}`
      : p`confirm ${this.level(target, s)}, we are at ${this.level(current, s)}`;
  }

  /** Demandes auxquelles le pilote ne peut pas répondre telles quelles. */
  unable(s: Station, why: 'routeEnded' | 'holding' | 'missed' | 'notEstablished'): Phrase {
    const fr = this.languageOf(s) === 'fr';
    return same({
      routeEnded: fr ? "nous avons terminé l'arrivée, demandons un cap" : 'we have completed the arrival, request heading',
      holding: fr ? 'nous sommes en attente, demandons un cap pour intercepter' : 'we are holding, request heading to intercept',
      missed: fr ? 'nous sommes en remise de gaz, demandons un cap' : 'we are on the missed approach, request vectors',
      notEstablished: fr ? "négatif, nous ne sommes pas établis sur l'ILS" : 'negative, we are not yet established',
    }[why]);
  }
}
