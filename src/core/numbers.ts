export type Language = 'fr' | 'en';

/* ---------- Des chiffres aux mots ---------- */

const FR_UNITS = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'];
const FR_TENS = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante', 'quatre-vingt', 'quatre-vingt'];
const EN_DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
const EN_TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function frenchBelow100(n: number): string {
  if (n < 20) return FR_UNITS[n]!;
  const tens = Math.floor(n / 10);
  const rest = tens === 7 || tens === 9 ? n - (tens - 1) * 10 : n % 10;
  const base = FR_TENS[tens]!;
  if (rest === 0) return tens === 8 ? 'quatre-vingts' : base;
  return (rest === 1 || rest === 11) && tens < 8 ? `${base} et ${FR_UNITS[rest]}` : `${base}-${FR_UNITS[rest]}`;
}

/** « trois mille cinq cents ». Jusqu'à 99 999. */
export function frenchNumber(n: number): string {
  if (n < 100) return frenchBelow100(n);
  if (n < 1000) {
    const [hundreds, rest] = [Math.floor(n / 100), n % 100];
    const head = hundreds === 1 ? 'cent' : `${FR_UNITS[hundreds]} cent${rest === 0 ? 's' : ''}`;
    return rest === 0 ? head : `${head} ${frenchBelow100(rest)}`;
  }
  const [thousands, rest] = [Math.floor(n / 1000), n % 1000];
  const head = thousands === 1 ? 'mille' : `${frenchBelow100(thousands).replace(/quatre-vingts$/, 'quatre-vingt')} mille`;
  return rest === 0 ? head : `${head} ${frenchNumber(rest)}`;
}

/** Chiffre par chiffre : « un zéro un trois », « one zero one three ». */
export function spell(digits: string, language: Language): string {
  return [...digits].map((d) => (language === 'fr' ? FR_UNITS : EN_DIGITS)[Number(d)]).join(' ');
}

/** Par paires, comme on lit un numéro de vol en France : 3245, « trente-deux quarante-cinq ». */
export function frenchFlightNumber(digits: string): string {
  if (digits.length < 4) return frenchNumber(Number(digits));
  return [digits.slice(0, 2), digits.slice(2)].map((p) => (p[0] === '0' ? spell(p, 'fr') : frenchNumber(Number(p)))).join(' ');
}

const englishBelow100 = (n: number): string => {
  if (n < 10) return EN_DIGITS[n]!;
  if (n < 20) return EN_TEENS[n - 10]!;
  return n % 10 === 0 ? EN_TENS[n / 10]! : `${EN_TENS[Math.floor(n / 10)]} ${EN_DIGITS[n % 10]}`;
};

/** Forme groupée des compagnies aux États-Unis : 1234, « twelve thirty four » ; 123, « one twenty three ». */
export function groupedFlightNumber(digits: string): string {
  if (digits.length < 3) return englishBelow100(Number(digits));
  const [head, tail] = [digits.slice(0, -2), digits.slice(-2)];
  const last = tail === '00' ? 'hundred' : tail[0] === '0' ? spell(tail, 'en') : englishBelow100(Number(tail));
  return `${englishBelow100(Number(head))} ${last}`;
}

/** « one two thousand », « three thousand five hundred ». */
export function englishAltitude(feet: number): string {
  const [thousands, hundreds] = [Math.floor(feet / 1000), Math.round((feet % 1000) / 100)];
  return [
    thousands > 0 ? `${spell(String(thousands), 'en')} thousand` : '',
    hundreds > 0 ? `${EN_DIGITS[hundreds]} hundred` : '',
  ].filter(Boolean).join(' ');
}

/* ---------- Des mots aux chiffres ---------- */

export const stripAccents = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '');

const index = (words: readonly string[], step = 1, from = 0): [string, number][] => words.map((w, i) => [stripAccents(w), i * step + from] as [string, number]).filter(([w]) => w);

const UNITS: Record<Language, Map<string, number>> = {
  fr: new Map([...index(FR_UNITS.slice(0, 17)), ['une', 1], ['unite', 1]]),
  en: new Map([...index(EN_DIGITS), ...index(EN_TEENS, 1, 10), ['nine', 9], ['tree', 3], ['fife', 5], ['fower', 4], ['oh', 0]]),
};
const TENS: Record<Language, Map<string, number>> = {
  fr: new Map([['vingt', 20], ['vingts', 20], ['trente', 30], ['quarante', 40], ['cinquante', 50], ['soixante', 60], ['septante', 70], ['huitante', 80], ['octante', 80], ['nonante', 90]]),
  en: new Map(index(EN_TENS, 10)),
};
const HUNDRED = { fr: /^cents?$/, en: /^hundred$/ };
const THOUSAND = { fr: /^mille$/, en: /^thousand$/ };

/**
 * Remplace les nombres dits en toutes lettres par des chiffres, et recolle les morceaux :
 * « zéro sept zéro » donne 070, « trente-deux quarante-cinq » 3245, « one two thousand » 12000.
 * Le texte doit être en minuscules, sans accents ni ponctuation.
 */
export function readNumbers(text: string, language: Language): string {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let run: string[] = [];
  const flush = (): void => {
    if (run.length > 0) out.push(run.join(''));
    run = [];
  };
  for (let i = 0; i < words.length; ) {
    // En anglais, les milliers se dictent chiffre par chiffre : on attend le mot « thousand » avant de compter.
    if (THOUSAND[language].test(words[i]!)) {
      const thousands = run.length > 0 ? Number(run.join('')) : 1;
      const [rest, used] = readBelow1000(words, i + 1, language);
      // « mille sept » est un QNH ; en anglais, seules des centaines peuvent suivre.
      const follows = rest >= (language === 'fr' ? 1 : 100);
      run = [String(thousands * 1000 + (follows ? rest : 0))];
      i += 1 + (follows ? used : 0);
      flush();
      continue;
    }
    const [value, used] = readBelow1000(words, i, language);
    if (used > 0) {
      run.push(String(value));
      i += used;
    } else if (/^\d+$/.test(words[i]!)) {
      run.push(words[i]!);
      i++;
    } else {
      flush();
      out.push(words[i]!);
      i++;
    }
  }
  flush();
  return out.join(' ');
}

/** Lit un nombre inférieur à 1000 à partir du mot `i`. Renvoie sa valeur et le nombre de mots lus. */
function readBelow1000(words: readonly string[], i: number, language: Language): [number, number] {
  const [head, used] = readBelow100(words, i, language);
  if (HUNDRED[language].test(words[i + used] ?? '') && (used === 0 ? language === 'fr' : head > 0 && (head < 10 || language === 'en'))) {
    const hundreds = (used === 0 ? 1 : head) * 100;
    const at = i + used + 1;
    const [rest, more] = readBelow100(words, at, language);
    // « deux cents zéro » n'existe pas : ce zéro appartient au nombre suivant.
    return more > 0 && rest > 0 ? [hundreds + rest, used + 1 + more] : [hundreds, used + 1];
  }
  return [head, used];
}

function readBelow100(words: readonly string[], i: number, language: Language): [number, number] {
  const unit = (at: number): number | undefined => UNITS[language].get(words[at] ?? '');
  const word = words[i] ?? '';
  if (language === 'fr') {
    if (word === 'quatre' && /^vingts?$/.test(words[i + 1] ?? '')) {
      const rest = teens(words, i + 2);
      return rest ? [80 + rest[0], 2 + rest[1]] : [80, 2];
    }
    const tens = TENS.fr.get(word);
    if (tens !== undefined) {
      const and = words[i + 1] === 'et' ? 1 : 0;
      const rest = tens === 60 ? teens(words, i + 1 + and) : undefined;
      if (rest) return [tens + rest[0], 1 + and + rest[1]];
      const u = unit(i + 1 + and);
      return u && u < 10 ? [tens + u, 2 + and] : [tens, 1];
    }
    return teens(words, i) ?? (unit(i) === undefined ? [0, 0] : [unit(i)!, 1]);
  }
  const tens = TENS.en.get(word);
  if (tens !== undefined) {
    const u = unit(i + 1);
    return u && u < 10 ? [tens + u, 2] : [tens, 1];
  }
  return unit(i) === undefined ? [0, 0] : [unit(i)!, 1];
}

/** 1 à 19 en français, dont « dix sept » en deux mots. */
function teens(words: readonly string[], i: number): [number, number] | undefined {
  const first = UNITS.fr.get(words[i] ?? '');
  if (!first) return undefined;
  const second = UNITS.fr.get(words[i + 1] ?? '');
  return first === 10 && second !== undefined && second >= 7 && second <= 9 ? [10 + second, 2] : [first, 1];
}
