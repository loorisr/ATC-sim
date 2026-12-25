import type { AirportData, MapData } from '../core/airport.ts';
import LFMN from './LFMN.json';
import LFBO from './LFBO.json';
import LFPG from './LFPG.json';
import mapLFMN from './LFMN.map.json';
import mapLFBO from './LFBO.map.json';
import mapLFPG from './LFPG.map.json';

export const AIRPORTS: readonly { data: AirportData; map: MapData }[] = [
  { data: LFMN as AirportData, map: mapLFMN as MapData },
  { data: LFBO as AirportData, map: mapLFBO as MapData },
  { data: LFPG as AirportData, map: mapLFPG as MapData },
];
