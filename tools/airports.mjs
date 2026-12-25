// Ce que l'AIP ne donne pas sous une forme exploitable par script : choix éditoriaux et habillage de la carte.
// `range` : distances de prise en compte des arrivées et de sortie du secteur, en NM.
// Les routes viennent de tools/routes/*.json, recopiées des tableaux « DATA STAR » de l'AIP.
export const AIRAC = '2026-12-24';
/** Demi-largeur du fond de carte, en NM. Doit rester égale à MAP_HALF_NM dans src/ui/radar.ts. */
export const MAP_HALF_NM = 120;

export const AIRPORTS = [
  {
    icao: 'LFMN',
    name: "Nice Côte d'Azur",
    shortName: 'Nice',
    callsign: 'Nice Approche',
    frequency: '120.655',
    configs: [{ id: '04', label: '04L, face au nord-est', landing: ['04L'] }],
    // Remise de gaz publiée : altitude, puis cap magnétique et sens de virage après le seuil. Sans cap : dans l'axe.
    missed: { '04L': { altitude: 3000, heading: 140, turn: 'right' } },
    range: { handover: 50, exit: 75 },
    neighbours: ['LFMD'],
    terrainZoom: 10,
    sea: true,
    rivers: ['le Var'],
    // Points publiés sur la carte « LFMN DATA » et absents de la section ENR 4.4.
    extraFixes: { MN800: [`43°22'10.6"N`, `007°56'10.7"E`] },
    cities: [
      ['Antibes', 43.581, 7.125], ['Cannes', 43.552, 7.017], ['Monaco', 43.738, 7.424], ['Saint-Tropez', 43.273, 6.64],
      ['Sanremo', 43.816, 7.776], ['Digne', 44.092, 6.236], ['Toulon', 43.125, 5.93], ['Imperia', 43.887, 8.03],
    ],
  },
  {
    icao: 'LFBO',
    name: 'Toulouse Blagnac',
    shortName: 'Toulouse',
    callsign: 'Toulouse Approche',
    frequency: '123.850',
    configs: [
      { id: '32', label: '32L et 32R, face au nord-ouest', landing: ['32L', '32R'] },
      { id: '14', label: '14L et 14R, face au sud-est', landing: ['14R', '14L'] },
    ],
    missed: { '32L': { altitude: 4000 }, '32R': { altitude: 4000 }, '14L': { altitude: 4000 }, '14R': { altitude: 4000 } },
    range: { handover: 50, exit: 75 },
    neighbours: ['LFBF'],
    terrainZoom: 8,
    sea: false,
    rivers: ['la Garonne', "l'Ariège", 'le Tarn'],
    extraFixes: {},
    cities: [
      ['Toulouse', 43.604, 1.444], ['Montauban', 44.018, 1.355], ['Albi', 43.929, 2.148], ['Auch', 43.646, 0.586],
      ['Carcassonne', 43.213, 2.351], ['Foix', 42.966, 1.607], ['Agen', 44.203, 0.616], ['Tarbes', 43.233, 0.078],
    ],
  },
  {
    icao: 'LFPG',
    name: 'Paris Charles-de-Gaulle',
    shortName: 'Roissy',
    callsign: 'De Gaulle Approche',
    frequency: '118.155',
    // Pistes extérieures à l'arrivée, intérieures au départ (AIP, AD 2 LFPG 20.3).
    // Arrivées standard 9W et 9E ; les variantes « sur instruction » de l'AIP ne sont pas reprises.
    configs: [
      { id: 'west', label: "26L et 27R, face à l'ouest", landing: ['26L', '27R'] },
      { id: 'east', label: "08R et 09L, face à l'est", landing: ['08R', '09L'] },
    ],
    missed: { '26L': { altitude: 4000 }, '27R': { altitude: 5000 }, '08R': { altitude: 5000 }, '09L': { altitude: 4000 } },
    // Les quatre points d'entrée sont à plus de 30 NM : le secteur est plus large.
    range: { handover: 65, exit: 90 },
    neighbours: ['LFPB', 'LFPO'],
    terrainZoom: 8,
    sea: false,
    rivers: ['la Seine', 'la Marne', "l'Oise"],
    extraFixes: {
      FF301: [`48°20'51.0"N`, `004°05'01.0"E`],
      FF302: [`47°44'13.0"N`, `004°54'46.0"E`],
      FF304: [`47°36'17.0"N`, `004°43'02.0"E`],
      FF501: [`48°24'43.0"N`, `001°01'57.0"E`],
    },
    cities: [
      ['Paris', 48.857, 2.352], ['Pontoise', 49.051, 2.101], ['Meaux', 48.96, 2.879], ['Beauvais', 49.43, 2.081],
      ['Chartres', 48.446, 1.489], ['Melun', 48.54, 2.66], ['Compiègne', 49.418, 2.826], ['Reims', 49.258, 4.032],
      ['Rouen', 49.443, 1.1], ['Troyes', 48.297, 4.074],
    ],
  },
];
