import type { TypeId } from './performance.ts';

export interface Operator {
  code: string;
  /** Indicatif radio de la compagnie. */
  telephony: string;
  weight: number;
  types: TypeId[];
  /** Nombre de chiffres du numéro de vol. */
  digits: [number, number];
  /** Équipages francophones : ils parlent français avec un contrôle qui le parle aussi. */
  french: boolean;
}

const op = (code: string, telephony: string, weight: number, types: TypeId[], digits: [number, number] = [3, 4]): Operator => ({
  code, telephony, weight, types, digits, french: ['AFR', 'VOE', 'AIB', 'BGA'].includes(code),
});

const DELTA: TypeId[] = ['A321', 'A21N', 'B738', 'B739', 'BCS1', 'B752'];
const AMERICAN: TypeId[] = ['A321', 'A21N', 'B738', 'B38M'];
const UNITED: TypeId[] = ['A320', 'A21N', 'B738', 'B739', 'B39M'];
const REGIONAL: TypeId[] = ['E75L', 'CRJ9'];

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
    op('UAE', 'Emirates', 1, ['B77W', 'A388'], [2, 2]),
    op('ACA', 'Air Canada', 1, ['A333', 'B77W'], [3, 3]),
  ],
  LSGG: [
    op('EZS', 'Topswiss', 9, ['A319', 'A320', 'A20N', 'A21N']),
    op('SWR', 'Swiss', 4, ['BCS1', 'BCS3', 'A320']),
    op('AFR', 'Air France', 3, ['A319', 'BCS3', 'E190']),
    op('BAW', 'Speedbird', 2, ['A320', 'A20N']),
    op('DLH', 'Lufthansa', 2, ['A319', 'A320', 'A321']),
    op('KLM', 'KLM', 1, ['E190', 'B738']),
    op('UAE', 'Emirates', 1, ['B77W'], [2, 2]),
    op('NJE', 'Fraction', 3, ['C56X', 'C68A', 'CL60'], [3, 3]),
    op('VJT', 'Vista', 2, ['GLF6', 'CL60'], [3, 3]),
  ],
  EGLL: [
    op('BAW', 'Speedbird', 16, ['A319', 'A320', 'A20N', 'A21N', 'B77W', 'B789', 'A35K', 'A388'], [2, 4]),
    op('VIR', 'Virgin', 3, ['A333', 'B789', 'A35K'], [2, 3]),
    op('EIN', 'Shamrock', 2, ['A320', 'A20N'], [3, 3]),
    op('AAL', 'American', 2, ['B77W', 'B789'], [2, 3]),
    op('UAL', 'United', 2, ['B763', 'B789'], [2, 3]),
    op('DLH', 'Lufthansa', 2, ['A320', 'A321', 'A20N']),
    op('SAS', 'Scandinavian', 1, ['A20N'], [3, 4]),
    op('QTR', 'Qatari', 1, ['A388', 'B77W'], [1, 3]),
    op('SIA', 'Singapore', 1, ['B77W', 'A388'], [3, 3]),
    op('AFR', 'Air France', 1, ['BCS3', 'A320']),
  ],
  KJFK: [
    op('JBU', 'JetBlue', 9, ['A320', 'A321', 'A21N', 'BCS3']),
    op('DAL', 'Delta', 9, [...DELTA, 'A333', 'B763']),
    op('AAL', 'American', 4, [...AMERICAN, 'B77W']),
    op('EDV', 'Endeavor', 4, ['CRJ9'], [4, 4]),
    op('RPA', 'Brickyard', 2, ['E75L'], [4, 4]),
    op('ASA', 'Alaska', 1, ['B739', 'B39M']),
    op('BAW', 'Speedbird', 2, ['B77W', 'A35K'], [3, 3]),
    op('AFR', 'Air France', 1, ['B77W', 'A359'], [2, 2]),
    op('VIR', 'Virgin', 1, ['A35K'], [1, 3]),
    op('UAE', 'Emirates', 1, ['A388'], [3, 3]),
    op('KAL', 'Korean Air', 1, ['B748'], [2, 3]),
  ],
  KATL: [
    op('DAL', 'Delta', 18, [...DELTA, 'A333', 'A359', 'B763']),
    op('SWA', 'Southwest', 4, ['B737', 'B738', 'B38M']),
    op('EDV', 'Endeavor', 4, ['CRJ9'], [4, 4]),
    op('RPA', 'Brickyard', 2, ['E75L'], [4, 4]),
    op('AAL', 'American', 1, AMERICAN),
    op('UAL', 'United', 1, UNITED),
    op('FFT', 'Frontier Flight', 2, ['A20N', 'A21N']),
    op('KLM', 'KLM', 1, ['A333', 'B789'], [3, 3]),
    op('UPS', 'UPS', 1, ['B763', 'B752']),
  ],
  KLAX: [
    op('DAL', 'Delta', 5, [...DELTA, 'A359']),
    op('AAL', 'American', 5, [...AMERICAN, 'B789']),
    op('UAL', 'United', 5, [...UNITED, 'B77W', 'B789']),
    op('SWA', 'Southwest', 5, ['B737', 'B738', 'B38M']),
    op('SKW', 'SkyWest', 4, REGIONAL, [4, 4]),
    op('ASA', 'Alaska', 3, ['B739', 'B39M']),
    op('JBU', 'JetBlue', 1, ['A321']),
    op('QFA', 'Qantas', 1, ['A388', 'B789'], [2, 2]),
    op('ANA', 'All Nippon', 1, ['B77W', 'B789'], [1, 3]),
    op('SIA', 'Singapore', 1, ['A359'], [2, 2]),
    op('AFR', 'Air France', 1, ['B77W', 'A359'], [2, 2]),
    op('FDX', 'FedEx', 1, ['B77W', 'B763']),
  ],
  KSFO: [
    op('UAL', 'United', 14, [...UNITED, 'B77W', 'B789', 'B752']),
    op('SKW', 'SkyWest', 5, REGIONAL, [4, 4]),
    op('ASA', 'Alaska', 4, ['B739', 'B39M']),
    op('DAL', 'Delta', 3, DELTA),
    op('AAL', 'American', 2, AMERICAN),
    op('SWA', 'Southwest', 2, ['B737', 'B738']),
    op('BAW', 'Speedbird', 1, ['A388', 'B77W'], [3, 3]),
    op('JAL', 'Japanair', 1, ['B77W', 'B789'], [1, 2]),
    op('SIA', 'Singapore', 1, ['A359'], [2, 2]),
    op('AFR', 'Air France', 1, ['A359', 'B77W'], [2, 2]),
  ],
  PHNL: [
    op('HAL', 'Hawaiian', 13, ['B712', 'B712', 'A21N', 'A333'], [2, 3]),
    op('SWA', 'Southwest', 4, ['B38M', 'B738']),
    op('UAL', 'United', 3, ['B39M', 'B77W', 'B789']),
    op('DAL', 'Delta', 2, ['A333', 'A21N']),
    op('ASA', 'Alaska', 2, ['B39M'], [3, 3]),
    op('AAL', 'American', 1, ['A21N']),
    op('JAL', 'Japanair', 2, ['B789', 'B77W'], [2, 2]),
    op('ANA', 'All Nippon', 1, ['A388'], [3, 3]),
    op('UPS', 'UPS', 1, ['B763', 'B748']),
    op('QFA', 'Qantas', 1, ['A333'], [1, 2]),
  ],
};
