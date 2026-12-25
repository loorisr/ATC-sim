import type { Language } from '../core/numbers.ts';
import type { RadioMessage } from '../core/simulation.ts';

/* ---------- Synthèse vocale ---------- */

/** Voix fantaisie de macOS, sans rapport avec un cockpit. */
const NOVELTY = /^(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|junior|organ|superstar|trinoids|whisper|wobble|zarvox|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley)\b/i;

/** Accent probable de l'équipage, quand le navigateur a une voix qui convient. */
const ACCENTS: [RegExp, string][] = [
  [/^(BAW|VIR|EZY)/, 'en-GB'], [/^EIN/, 'en-IE'], [/^QFA/, 'en-AU'], [/^(DAL|AAL|UAL|SWA|JBU|ASA|HAL|EDV|RPA|SKW|FFT|FDX|UPS)/, 'en-US'],
];

const MAX_WAITING = 3;
const STALE_MS = 25_000;

const hash = (s: string): number => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);
const tag = (v: SpeechSynthesisVoice): string => v.lang.replace('_', '-');

/** Lit la fréquence à voix haute, un message à la fois, avec une voix par avion. */
export class Speaker {
  readonly supported = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
  pilots = false;
  controller = false;
  /** Vitesse du temps simulé : on parle un peu plus vite quand le jeu accélère. */
  pace = 1;
  private queue: { message: RadioMessage; at: number }[] = [];
  /** Référence gardée jusqu'à la fin : sans elle, certains navigateurs perdent l'événement de fin. */
  private current: SpeechSynthesisUtterance | null = null;
  private watchdog = 0;
  private held = false;
  private audio: AudioContext | null = null;

  say(message: RadioMessage): void {
    if (!this.supported || !message.speech || !(message.from === 'pilot' ? this.pilots : this.controller)) return;
    this.queue.push({ message, at: performance.now() });
    // Fréquence saturée : on laisse tomber les plus anciens, le texte reste affiché.
    while (this.queue.length > MAX_WAITING) this.queue.shift();
    this.next();
  }

  /** On se tait pendant que l'utilisateur parle : une fréquence ne porte qu'une voix. */
  hold(on: boolean): void {
    this.held = on;
    if (on) this.interrupt();
    else this.next();
  }

  clear(): void {
    this.queue = [];
    this.interrupt();
  }

  /** À appeler dans un clic : iOS ne laisse parler une page qu'après un geste. */
  unlock(): void {
    if (!this.supported) return;
    this.audio ??= 'AudioContext' in window ? new AudioContext() : null;
    void this.audio?.resume();
    const silent = new SpeechSynthesisUtterance(' ');
    silent.volume = 0;
    speechSynthesis.speak(silent);
  }

  /** Une voix existe-t-elle pour cette langue ? `null` tant que le navigateur ne les a pas chargées. */
  hasVoice(language: Language): boolean | null {
    const voices = this.supported ? speechSynthesis.getVoices() : [];
    return voices.length === 0 ? null : voices.some((v) => tag(v).startsWith(language));
  }

  private interrupt(): void {
    clearTimeout(this.watchdog);
    this.current = null;
    if (this.supported) speechSynthesis.cancel();
  }

  private next(): void {
    if (this.current || this.held) return;
    const now = performance.now();
    this.queue = this.queue.filter((q) => now - q.at < STALE_MS);
    const item = this.queue.shift();
    if (!item) return;
    const { message } = item;
    const utterance = new SpeechSynthesisUtterance(message.speech);
    const seed = message.from === 'pilot' ? hash(message.callsign ?? '') : 0;
    const voice = this.pick(message, seed);
    if (voice) utterance.voice = voice;
    utterance.lang = voice ? tag(voice) : message.language === 'fr' ? 'fr-FR' : 'en-US';
    utterance.pitch = message.from === 'pilot' ? 0.8 + ((seed >>> 8) % 5) * 0.1 : 1;
    utterance.rate = (1.1 + ((seed >>> 4) % 3) * 0.06) * (this.pace > 1 ? 1.2 : 1);
    const done = (): void => {
      if (this.current !== utterance) return;
      clearTimeout(this.watchdog);
      this.current = null;
      this.squelch();
      this.next();
    };
    utterance.onend = done;
    utterance.onerror = done;
    this.current = utterance;
    this.squelch();
    speechSynthesis.speak(utterance);
    // Filet de sécurité : si la fin n'est jamais annoncée, la fréquence ne reste pas bloquée.
    this.watchdog = window.setTimeout(() => {
      if (this.current !== utterance) return;
      speechSynthesis.cancel();
      done();
    }, 4000 + message.speech!.length * 110);
  }

  private pick(message: RadioMessage, seed: number): SpeechSynthesisVoice | null {
    const all = speechSynthesis.getVoices().filter((v) => tag(v).startsWith(message.language) && !NOVELTY.test(v.name));
    if (all.length === 0) return null;
    if (message.from === 'atc') return all.find((v) => v.default) ?? all[0]!;
    const accent = ACCENTS.find(([code]) => code.test(message.callsign ?? ''))?.[1];
    const local = accent ? all.filter((v) => tag(v) === accent) : [];
    const pool = local.length > 0 ? local : all;
    return pool[seed % pool.length]!;
  }

  /** Souffle bref au passage en émission, comme une alternance VHF. */
  private squelch(): void {
    const ctx = this.audio;
    if (!ctx || ctx.state !== 'running') return;
    const length = Math.floor(ctx.sampleRate * 0.05);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const source = new AudioBufferSourceNode(ctx, { buffer });
    source.connect(new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 1800 })).connect(new GainNode(ctx, { gain: 0.12 })).connect(ctx.destination);
    source.start();
  }
}

/* ---------- Reconnaissance vocale ---------- */

/** Le strict nécessaire de l'API : ses types ne sont pas encore dans TypeScript. */
interface Recognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionClass = new () => Recognition;
type ResultEvent = Event & { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> };

/** Au-delà, après la fin de la phrase, le navigateur ne répondra plus. */
const ANSWER_MS = 6000;

const TAGS: Record<Language, string> = { fr: 'fr-FR', en: 'en-US' };
const ERRORS: Record<string, string> = {
  'not-allowed': 'Micro refusé. Autorisez-le pour ce site dans les réglages du navigateur.',
  'service-not-allowed': 'Ce navigateur bloque la reconnaissance vocale sur cette page.',
  'audio-capture': 'Aucun micro détecté.',
  network: 'La reconnaissance vocale de ce navigateur demande une connexion.',
  'language-not-supported': 'Cette langue n’est pas reconnue par ce navigateur.',
  silent: 'La reconnaissance vocale de ce navigateur ne répond pas. Essayez Chrome, Edge ou Safari.',
  'no-speech': 'Rien entendu. Gardez le bouton enfoncé pendant que vous parlez.',
};

export interface Listening {
  /** Texte provisoire, pendant que l'on parle. */
  onPartial(text: string): void;
  /** Transcriptions possibles, de la plus à la moins probable. */
  onHeard(candidates: string[]): void;
  onError(message: string): void;
}

/**
 * Alternat : on écoute tant que le bouton est tenu.
 * On ne cherche pas à savoir si l'appareil peut transcrire seul : `available({ processLocally: true })`
 * fait planter l'onglet des Chromium livrés sans ce service (vu sur la version 159).
 */
export class Microphone {
  readonly supported: boolean;
  language: Language = 'fr';
  private readonly engine: RecognitionClass | undefined;
  private active: Recognition | null = null;
  private watchdog = 0;
  private giveUp: () => void = () => {};

  constructor() {
    const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
    this.engine = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    this.supported = this.engine !== undefined;
  }

  start(listening: Listening): boolean {
    if (!this.engine || this.active) return false;
    const recognition = new this.engine();
    recognition.lang = TAGS[this.language];
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 5;
    let results: ResultEvent['results'] = [];
    let error = '';
    recognition.addEventListener('result', (e) => {
      results = (e as ResultEvent).results;
      listening.onPartial(Array.from(results, (r) => r[0]!.transcript).join(' '));
    });
    recognition.addEventListener('error', (e) => (error = (e as Event & { error: string }).error));
    const finish = (): void => {
      // Une fin tardive, après le délai de garde, ne doit pas interrompre l'écoute suivante.
      if (this.active !== recognition) return;
      clearTimeout(this.watchdog);
      this.active = null;
      const depth = Math.max(0, ...Array.from(results, (r) => r.length));
      const candidates = Array.from({ length: depth }, (_, k) => Array.from(results, (r) => (r[k] ?? r[0]!).transcript).join(' ').trim()).filter(Boolean);
      if (error === 'aborted') return listening.onError('');
      if (candidates.length > 0) listening.onHeard([...new Set(candidates)]);
      else listening.onError(ERRORS[error || 'no-speech'] ?? `Reconnaissance vocale interrompue (${error}).`);
    };
    recognition.addEventListener('end', finish);
    this.giveUp = () => {
      error ||= 'silent';
      recognition.abort();
      finish();
    };
    this.active = recognition;
    try {
      recognition.start();
    } catch {
      this.active = null;
      return false;
    }
    return true;
  }

  /** Bouton relâché : le navigateur termine la transcription, puis `onHeard` est appelé. */
  stop(): void {
    if (!this.active) return;
    this.active.stop();
    clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(() => this.giveUp(), ANSWER_MS);
  }

  cancel(): void {
    this.active?.abort();
  }
}
