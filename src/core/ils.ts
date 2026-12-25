import { angleDiff, norm360, toRad, type Point } from './geo.ts';

export type Turn = 'left' | 'right';

/** Remise de gaz publiée. Sans cap, on reste dans l'axe. */
export interface Missed {
  altitude: number;
  /** Cap vrai à prendre après le seuil. */
  heading: number | null;
  turn: Turn | null;
}

export interface Ils {
  runway: string;
  /** Route vraie d'atterrissage. */
  course: number;
  threshold: Point;
  /** Altitude du seuil, en pieds. */
  elevation: number;
  /** Pente du plan de descente, en degrés. */
  glide: number;
  missed: Missed;
}

/** Portée retenue pour le localizer, en NM. */
export const LOCALIZER_RANGE = 25;
/** Hauteur de passage du plan de descente au seuil. */
const THRESHOLD_HEIGHT = 50;
const FEET_PER_NM = 6076.1;
/** 1035 m : écart entre axes à partir duquel deux approches parallèles sont indépendantes. */
const INDEPENDENT_AXES_NM = 1035 / 1852;

/** Position par rapport à l'axe : distance restante au seuil et écart latéral (positif à droite de l'axe), en NM. */
export function ilsPosition(ils: Ils, pos: Point): { along: number; cross: number } {
  const c = toRad(ils.course);
  const dx = pos.x - ils.threshold.x;
  const dy = pos.y - ils.threshold.y;
  return { along: -(dx * Math.sin(c) + dy * Math.cos(c)), cross: dx * Math.cos(c) - dy * Math.sin(c) };
}

/** Altitude du plan de descente à une distance donnée du seuil. */
export function glideAltitude(ils: Ils, along: number): number {
  return ils.elevation + THRESHOLD_HEIGHT + along * FEET_PER_NM * Math.tan(toRad(ils.glide));
}

/** Taux de descente (ft/min) qui suit le plan à une vitesse sol donnée. */
export function glideRate(ils: Ils, groundSpeed: number): number {
  return ((groundSpeed * FEET_PER_NM) / 60) * Math.tan(toRad(ils.glide));
}

export function independent(a: Ils, b: Ils): boolean {
  return (
    Math.abs(angleDiff(a.course, b.course)) < 5 &&
    Math.abs(ilsPosition(a, b.threshold).cross) >= INDEPENDENT_AXES_NM
  );
}

/** Point situé à `along` NM avant le seuil et `cross` NM à droite de l'axe. */
export function ilsPoint(ils: Ils, along: number, cross = 0): Point {
  const c = toRad(norm360(ils.course));
  return {
    x: ils.threshold.x - along * Math.sin(c) + cross * Math.cos(c),
    y: ils.threshold.y - along * Math.cos(c) - cross * Math.sin(c),
  };
}
