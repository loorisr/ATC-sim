/** Faits marquants d'une partie, dans l'ordre où ils commencent. */
export type Incident =
  | { kind: 'separation'; time: number; callsigns: [string, string]; distance: number; vertical: number; serious: boolean }
  | { kind: 'minimum'; time: number; callsign: string; minimum: number; altitude: number }
  | { kind: 'goAround'; time: number; callsign: string; reason: string; avoidable: boolean }
  | { kind: 'exit'; time: number; callsign: string };

export interface Landing {
  time: number;
  callsign: string;
  runway: string;
  /** Secondes au-delà du temps de vol de référence. */
  delay: number;
}

/** La sécurité d'abord : une perte de séparation coûte trois atterrissages. */
export const POINTS = { landing: 100, delayPerMinute: -5, delayFloor: -50, loss: -300, seriousLoss: -600, minimum: -200, goAround: -50, exit: -150 };

export interface ScoreLine {
  label: string;
  count: number;
  points: number;
}

export interface Report {
  total: number;
  lines: ScoreLine[];
  /** Retard moyen par avion posé, en secondes. */
  averageDelay: number;
}

export function buildReport(landings: readonly Landing[], incidents: readonly Incident[]): Report {
  const count = (test: (i: Incident) => boolean): number => incidents.filter(test).length;
  const losses = count((i) => i.kind === 'separation' && !i.serious);
  const serious = count((i) => i.kind === 'separation' && i.serious);
  const minimums = count((i) => i.kind === 'minimum');
  const goArounds = count((i) => i.kind === 'goAround' && i.avoidable);
  const surprises = count((i) => i.kind === 'goAround' && !i.avoidable);
  const exits = count((i) => i.kind === 'exit');
  const late = landings.filter((l) => l.delay >= 60);
  const delayPoints = late.reduce((s, l) => s + Math.max(POINTS.delayFloor, Math.floor(l.delay / 60) * POINTS.delayPerMinute), 0);

  const lines: ScoreLine[] = [
    { label: 'Avions posés', count: landings.length, points: landings.length * POINTS.landing },
    { label: 'Avions posés en retard', count: late.length, points: delayPoints },
    { label: 'Pertes de séparation', count: losses, points: losses * POINTS.loss },
    { label: 'Pertes de séparation graves', count: serious, points: serious * POINTS.seriousLoss },
    { label: "Passages sous l'altitude minimale", count: minimums, points: minimums * POINTS.minimum },
    { label: 'Remises de gaz évitables', count: goArounds, points: goArounds * POINTS.goAround },
    { label: 'Remises de gaz imprévues', count: surprises, points: 0 },
    { label: 'Avions sortis du secteur', count: exits, points: exits * POINTS.exit },
  ];
  return {
    total: lines.reduce((s, l) => s + l.points, 0),
    lines,
    averageDelay: landings.length > 0 ? landings.reduce((s, l) => s + l.delay, 0) / landings.length : 0,
  };
}
