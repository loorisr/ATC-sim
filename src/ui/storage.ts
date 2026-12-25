import type { Snapshot } from '../core/snapshot.ts';

/** Tout reste dans le navigateur. Sans stockage (navigation privée, page intégrée), on joue sans mémoriser. */
export function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

export function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Rien à faire : la partie continue.
  }
}

export interface Choice {
  airport: string;
  config: string;
  level: string;
}

export interface SavedGame {
  snapshot: Snapshot;
  selected: string | null;
}

export const SETTINGS_KEY = 'atc-sim.settings';
/** Une partie par terrain, pistes et niveau : changer de terrain ne fait rien perdre. */
export const gameKey = (c: Choice): string => `atc-sim.game.${c.airport}.${c.config}.${c.level}`;
