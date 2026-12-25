export type Wake = 'L' | 'M' | 'H';

/** Performances simplifiées : assez pour sentir la différence entre un turbopropulseur et un gros-porteur. */
export interface AircraftType {
  id: string;
  wake: Wake;
  /** Vitesses indiquées, en nœuds. */
  descentIas: number;
  minCleanIas: number;
  minApproachIas: number;
  /** Taux de montée et de descente courants, en ft/min. */
  climb: number;
  descent: number;
  /** Variations de vitesse en palier, en nœuds par seconde. */
  accel: number;
  decel: number;
  ceiling: number;
}

const jet = (id: string, wake: Wake, descentIas: number, minCleanIas: number, minApproachIas: number, climb: number, descent: number, extra: Partial<AircraftType> = {}): AircraftType => ({
  id, wake, descentIas, minCleanIas, minApproachIas, climb, descent, accel: 1.0, decel: 0.9, ceiling: 39000, ...extra,
});

export const AIRCRAFT_TYPES = {
  A319: jet('A319', 'M', 290, 200, 145, 2400, 2100),
  A320: jet('A320', 'M', 290, 205, 150, 2200, 2000),
  A20N: jet('A20N', 'M', 290, 205, 150, 2400, 1800, { decel: 0.75 }),
  A321: jet('A321', 'M', 290, 215, 155, 2000, 2000),
  B738: jet('B738', 'M', 290, 210, 155, 2200, 2000, { decel: 0.8 }),
  BCS3: jet('BCS3', 'M', 280, 200, 145, 2400, 1900, { decel: 0.8 }),
  E190: jet('E190', 'M', 280, 200, 145, 2300, 2100),
  AT76: jet('AT76', 'M', 235, 165, 130, 1300, 1600, { decel: 1.3, ceiling: 25000 }),
  A21N: jet('A21N', 'M', 290, 215, 155, 2100, 1800, { decel: 0.75 }),
  BCS1: jet('BCS1', 'M', 280, 195, 140, 2500, 1900, { decel: 0.8 }),
  B712: jet('B712', 'M', 280, 200, 145, 2300, 2100),
  B737: jet('B737', 'M', 290, 205, 145, 2500, 2000, { decel: 0.8 }),
  B739: jet('B739', 'M', 290, 220, 160, 2000, 2000, { decel: 0.8 }),
  B38M: jet('B38M', 'M', 290, 210, 155, 2300, 1900, { decel: 0.75 }),
  B39M: jet('B39M', 'M', 290, 220, 160, 2100, 1900, { decel: 0.75 }),
  B752: jet('B752', 'M', 290, 205, 145, 2700, 1900, { decel: 0.8 }),
  E75L: jet('E75L', 'M', 280, 200, 145, 2300, 2100),
  CRJ9: jet('CRJ9', 'M', 290, 205, 155, 2300, 2200),
  B763: jet('B763', 'H', 300, 215, 150, 2000, 1800, { accel: 0.8, decel: 0.75 }),
  B789: jet('B789', 'H', 300, 220, 155, 2000, 1700, { accel: 0.8, decel: 0.65 }),
  B748: jet('B748', 'H', 310, 230, 165, 1700, 1800, { accel: 0.8, decel: 0.65 }),
  A35K: jet('A35K', 'H', 300, 220, 160, 1900, 1700, { accel: 0.8, decel: 0.65 }),
  A388: jet('A388', 'H', 300, 220, 150, 1500, 1700, { accel: 0.7, decel: 0.65 }),
  A333: jet('A333', 'H', 300, 220, 155, 1700, 1800, { accel: 0.8, decel: 0.7 }),
  A359: jet('A359', 'H', 300, 215, 155, 1900, 1700, { accel: 0.8, decel: 0.65 }),
  B77W: jet('B77W', 'H', 310, 230, 165, 1800, 1800, { accel: 0.8, decel: 0.65 }),
  A337: jet('A337', 'H', 280, 215, 155, 1500, 1700, { accel: 0.8, decel: 0.8 }),
  C56X: jet('C56X', 'M', 270, 170, 125, 2800, 2400, { decel: 1.1 }),
  C68A: jet('C68A', 'M', 280, 170, 125, 3000, 2500, { decel: 1.1 }),
  CL60: jet('CL60', 'M', 290, 190, 140, 2800, 2300),
  GLF6: jet('GLF6', 'M', 300, 190, 135, 3200, 2500),
} satisfies Record<string, AircraftType>;

export type TypeId = keyof typeof AIRCRAFT_TYPES;

/** Vitesse vraie pour une vitesse indiquée donnée, en atmosphère standard (compressibilité négligée). */
export function trueAirspeed(ias: number, altitude: number): number {
  const density = (1 - 6.8756e-6 * Math.min(altitude, 36000)) ** 4.2559;
  return ias / Math.sqrt(density);
}
