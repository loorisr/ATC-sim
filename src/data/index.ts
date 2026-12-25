import type { AirportData, MapData } from '../core/airport.ts';
import type { MinimumsData } from '../core/minimums.ts';
import LFMN from './LFMN.json';
import LFBO from './LFBO.json';
import LFPG from './LFPG.json';
import mapLFMN from './LFMN.map.json';
import mapLFBO from './LFBO.map.json';
import mapLFPG from './LFPG.map.json';
import minimumsLFMN from './LFMN.minimums.json';
import minimumsLFBO from './LFBO.minimums.json';
import minimumsLFPG from './LFPG.minimums.json';

export const AIRPORTS: readonly { data: AirportData; map: MapData; minimums: MinimumsData }[] = [
  { data: LFMN as AirportData, map: mapLFMN as MapData, minimums: minimumsLFMN },
  { data: LFBO as AirportData, map: mapLFBO as MapData, minimums: minimumsLFBO },
  { data: LFPG as AirportData, map: mapLFPG as MapData, minimums: minimumsLFPG },
];
