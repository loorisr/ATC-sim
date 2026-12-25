import type { TypeId } from './performance.ts';

export interface Operator {
  code: string;
  /** Indicatif radio de la compagnie. */
  telephony: string;
  weight: number;
  types: TypeId[];
  /** Nombre de chiffres du numéro de vol. */
  digits: [number, number];
}

const op = (code: string, telephony: string, weight: number, types: TypeId[], digits: [number, number] = [3, 4]): Operator => ({
  code, telephony, weight, types, digits,
});

/** Trafic type de chaque terrain. Les numéros de vol sont tirés au hasard. */
export const FLEETS: Record<string, Operator[]> = {
  LFMN: [
    op('EJU', 'Alpine', 7, ['A319', 'A320', 'A20N']),
    op('AFR', 'Air France', 6, ['A319', 'A320', 'A321', 'BCS3']),
    op('BAW', 'Speedbird', 2, ['A320', 'A20N']),
    op('DLH', 'Lufthansa', 2, ['A320', 'A321']),
    op('SWR', 'Swiss', 2, ['BCS3', 'A320']),
    op('KLM', 'KLM', 1, ['E190', 'B738']),
    op('RYR', 'Ryanair', 1, ['B738']),
    op('UAE', 'Emirates', 1, ['B77W'], [2, 2]),
    op('DAL', 'Delta', 1, ['A333'], [3, 3]),
    op('NJE', 'Fraction', 3, ['C56X', 'C68A', 'CL60'], [3, 3]),
    op('VJT', 'Vista', 2, ['GLF6', 'CL60'], [3, 3]),
  ],
  LFBO: [
    op('AFR', 'Air France', 7, ['A319', 'A320', 'A321', 'BCS3']),
    op('EJU', 'Alpine', 5, ['A319', 'A320', 'A20N']),
    op('RYR', 'Ryanair', 3, ['B738']),
    op('VOE', 'Volotea', 3, ['A319', 'A320']),
    op('DLH', 'Lufthansa', 2, ['A320', 'E190']),
    op('KLM', 'KLM', 2, ['E190', 'B738']),
    op('AIB', 'Airbus Industrie', 2, ['A20N', 'A359', 'A333', 'AT76'], [2, 2]),
    op('BGA', 'Belouga', 1, ['A337'], [3, 3]),
    op('NJE', 'Fraction', 1, ['C56X', 'C68A'], [3, 3]),
  ],
  LFPG: [
    op('AFR', 'Air France', 16, ['A319', 'A320', 'A321', 'BCS3', 'A333', 'A359', 'B77W']),
    op('EJU', 'Alpine', 4, ['A319', 'A320', 'A20N']),
    op('FDX', 'FedEx', 3, ['B77W'], [2, 4]),
    op('DLH', 'Lufthansa', 2, ['A320', 'A321']),
    op('BAW', 'Speedbird', 2, ['A320', 'A20N']),
    op('KLM', 'KLM', 1, ['E190', 'B738']),
    op('VLG', 'Vueling', 2, ['A320', 'A20N']),
    op('SWR', 'Swiss', 1, ['BCS3']),
    op('DAL', 'Delta', 2, ['A333', 'A359'], [2, 3]),
    op('UAE', 'Emirates', 1, ['B77W'], [2, 2]),
    op('ACA', 'Air Canada', 1, ['A333', 'B77W'], [3, 3]),
  ],
};
