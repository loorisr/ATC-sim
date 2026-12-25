import type { Aircraft } from './aircraft.ts';
import { angleDiff, distance, formatHeading, norm360, toRad } from './geo.ts';
import { ilsPosition, type Ils } from './ils.ts';
import type { Level, Simulation } from './simulation.ts';

/** Le premier atterrissage se fait toujours à Nice, avec le même avion : on peut donc le raconter précisément. */
export const TUTORIAL = { icao: 'LFMN', configId: '04', seed: 219, fix: 'MUS' };

export const TUTORIAL_LEVEL: Level = {
  id: 'tutoriel', label: 'Tutoriel', arrivalsPerHour: 0, initial: 1, max: 1, surprises: 0, canPause: true, canSlow: true,
  // Le transfert à la tour reste à faire : il faut l'avoir fait une fois pour savoir ce que le jeu fera ensuite tout seul.
  aids: { alerts: true, prediction: true, advice: false, minimums: true, autoTransfer: false },
};

/** Réglage du panneau à utiliser pour accomplir une tâche. */
export type Control = 'strip' | 'heading' | 'altitude' | 'route' | 'approach';

export interface Task {
  text: string;
  control: Control;
  /** Valeur attendue du réglage, telle que le panneau la met dans la commande. */
  value: string;
  done: boolean;
}

export interface Step {
  id: 'choose' | 'direct' | 'fly' | 'intercept' | 'capture' | 'tower' | 'final' | 'landed' | 'lost';
  /** Rang affiché, sur `STEPS`. */
  rank: number;
  title: string;
  text: string;
  tasks: Task[];
  /** Commande équivalente aux tâches, sans l'indicatif. */
  command: string | null;
  /** Il y a un ordre à donner : le temps s'arrête pour laisser lire. */
  waits: boolean;
  /** Point à montrer sur la carte. */
  fix: string | null;
}

export const STEPS = 7;
/** Altitudes de la descente : assez bas pour passer sous le plan, assez haut pour le relief. */
const FIRST_ALTITUDE = 4000;
const INTERCEPT_ALTITUDE = 3000;
const INTERCEPT_ANGLE = 30;
/** Où l'avion peut couper l'axe et avoir encore le temps de descendre, en milles du seuil. */
const JOIN_NM = [10, 23] as const;

const step = (s: Partial<Step> & Pick<Step, 'id' | 'rank' | 'title' | 'text'>): Step => ({ tasks: [], command: null, waits: false, fix: null, ...s });

/**
 * L'étape en cours se déduit de la situation, jamais de ce qui a été affiché avant : on peut se tromper,
 * prendre de l'avance ou recharger la page, le tutoriel retombe toujours sur ses pieds.
 */
export function tutorialStep(sim: Simulation, selected: string | null): Step {
  const ac = sim.aircraft[0];
  if (!ac) {
    return sim.landings.length > 0
      ? step({ id: 'landed', rank: 7, title: 'Il est posé, bravo !',
        text: "Vous savez guider un avion jusqu'à la piste. Dans une vraie partie, il y en a plusieurs : gardez entre eux 3 milles ou 1000 pieds. Au niveau Découverte, le passage à la tour se fait tout seul." })
      : step({ id: 'lost', rank: 7, title: "L'avion a quitté votre secteur", text: 'Sans ordre, un avion au cap continue tout droit. Recommencez : il suit le même trajet à chaque fois.' });
  }

  const name = ac.callsign;
  const ils = sim.airport.ils.get(sim.landing[0]!)!;
  if (ac.tower) {
    return step({ id: 'final', rank: 7, title: 'La tour le fait atterrir', text: `Vous n'avez plus rien à faire. ${name} descend sur l'ILS et ralentit seul. Le bouton ×4 accélère le temps.` });
  }
  if (ac.nav.mode === 'localizer') {
    return choosing(name, selected, {
      id: 'tower', rank: 6, title: 'Il est établi : passez-le à la tour',
      text: "Il suit l'axe et descendra tout seul. Il lui manque l'autorisation d'atterrir, que donne la tour. Sans elle, il remet les gaz à 2 milles de la piste.",
      tasks: [{ text: 'ILS : contacter la tour', control: 'approach', value: 'TWR', done: false }], command: 'TWR',
    });
  }

  if (ac.armed && crossesAhead(ils, ac)) {
    return step({ id: 'capture', rank: 5, title: "Il va rejoindre l'axe",
      text: "L'axe est la ligne graduée devant la piste, un trait par mille. En la croisant, l'avion s'aligne et annonce « établi ». Le bouton ×4 accélère le temps." });
  }

  const fix = sim.airport.fixes.get(TUTORIAL.fix)!;
  const holding = ac.nav.mode === 'hold';
  const atFix = distance(ac.pos, fix.pos) < 2.5;
  if (ac.nav.mode !== 'missed' && (atFix || holding || (ac.nav.mode === 'heading' && canIntercept(ils, ac)))) return intercept(sim, ac, ils, selected);

  const direct = ac.nav.mode === 'route' && ac.route[0]?.fix === TUTORIAL.fix;
  // Plus bas que l'interception, il passerait sous le relief.
  const low = ac.clearedAltitude <= FIRST_ALTITUDE && ac.clearedAltitude >= INTERCEPT_ALTITUDE;
  if (direct && low) {
    const miles = Math.max(1, Math.round(distance(ac.pos, fix.pos)));
    return step({ id: 'fly', rank: 3, title: 'Il a répété votre ordre',
      text: `C'est le collationnement : s'il répète autre chose, corrigez-le. Il lui reste ${miles} milles jusqu'à ${TUTORIAL.fix}. Le bouton ×4 accélère le temps.`, fix: TUTORIAL.fix });
  }
  const again = ac.nav.mode === 'missed' ? `${name} a remis les gaz.` : ac.nav.mode === 'heading' ? "D'ici, il ne peut pas rejoindre l'axe correctement." : null;
  return choosing(name, selected, {
    id: 'direct', rank: 2, title: again ? 'On reprend depuis le début' : 'Donnez-lui une direction et une altitude',
    text: again
      ? `${again} Ce n'est pas grave : renvoyez-le vers ${TUTORIAL.fix} et recommencez l'approche.`
      : `Envoyez-le vers ${TUTORIAL.fix}, le point entouré : il est bien placé pour rejoindre la piste. Faites-le descendre en même temps, car il faut du temps pour perdre de l'altitude.`,
    tasks: [
      { text: `Route : direct ${TUTORIAL.fix}`, control: 'route', value: `DCT ${TUTORIAL.fix}`, done: direct },
      { text: `Niveau : ${FIRST_ALTITUDE} pieds`, control: 'altitude', value: `A${FIRST_ALTITUDE}`, done: low },
    ],
    command: `DCT ${TUTORIAL.fix} ${toAltitude(ac, FIRST_ALTITUDE)}`, fix: TUTORIAL.fix,
  });
}

/** « Descendez » s'il est plus haut ; sinon la forme neutre, qu'il ne refusera pas. */
const toAltitude = (ac: Aircraft, altitude: number): string => `${ac.altitude > altitude ? 'D' : 'A'}${altitude}`;

/** Sans avion choisi, le panneau est inerte : c'est la première chose à faire. */
function choosing(name: string, selected: string | null, s: Partial<Step> & Pick<Step, 'id' | 'rank' | 'title' | 'text'>): Step {
  if (selected === name) return step({ ...s, waits: true });
  const start = s.id === 'direct' && s.rank === 2;
  return step({
    id: 'choose', rank: start ? 1 : s.rank, title: start ? `${name} vous appelle` : `Choisissez ${name}`,
    text: start
      ? "Vous guidez les avions jusqu'à la piste. Sans vous, ils tournent en rond et ne se posent jamais. Touchez l'avion entouré sur la carte."
      : 'Touchez-le sur la carte pour lui parler.',
    tasks: [{ text: `Choisir ${name}`, control: 'strip', value: name, done: false }], waits: true,
  });
}

function intercept(sim: Simulation, ac: Aircraft, ils: Ils, selected: string | null): Step {
  const { heading, side } = interceptHeading(ils, ac, sim.airport.magVar);
  const angle = closingAngle(ils, ac);
  const runway = Number(ils.runway.slice(0, 2)) * 10;
  return choosing(ac.callsign, selected, {
    id: 'intercept', rank: 4, title: "Amenez-le sur l'axe de la piste",
    text: `La piste ${ils.runway.slice(0, 2)} est au cap ${formatHeading(runway)}. L'axe est à ${side} de l'avion : on ${side === 'droite' ? 'ajoute' : 'retire'} 30°. À 3000 pieds, il arrivera sous le plan de descente, comme il se doit.`,
    tasks: [
      { text: `Cap ${heading}`, control: 'heading', value: `C${heading}`, done: angle > 10 && angle <= INTERCEPT_ANGLE + 3 },
      { text: `Niveau : ${INTERCEPT_ALTITUDE} pieds`, control: 'altitude', value: `A${INTERCEPT_ALTITUDE}`, done: ac.clearedAltitude === INTERCEPT_ALTITUDE },
      { text: `ILS : autoriser ${ils.runway}`, control: 'approach', value: `ILS ${ils.runway}`, done: ac.armed !== null },
    ],
    command: `C${heading} ${toAltitude(ac, INTERCEPT_ALTITUDE)} ILS`,
  });
}

/** Cap magnétique qui coupe l'axe à 30°, arrondi comme on le donne. */
function interceptHeading(ils: Ils, ac: Aircraft, magVar: number): { heading: string; side: 'droite' | 'gauche' } {
  const right = ilsPosition(ils, ac.pos).cross < 0;
  const magnetic = norm360(ils.course - magVar + (right ? INTERCEPT_ANGLE : -INTERCEPT_ANGLE));
  return { heading: formatHeading(Math.round(magnetic / 5) * 5), side: right ? 'droite' : 'gauche' };
}

/** Angle entre le cap autorisé et l'axe, positif quand l'avion s'en rapproche. */
function closingAngle(ils: Ils, ac: Aircraft): number {
  if (ac.nav.mode !== 'heading') return 0;
  return angleDiff(ils.course, ac.nav.heading) * (ilsPosition(ils, ac.pos).cross < 0 ? 1 : -1);
}

/** À ce cap, il coupera l'axe avant la piste ; sinon, l'autorisation ILS ne servira à rien. */
function crossesAhead(ils: Ils, ac: Aircraft): boolean {
  const angle = closingAngle(ils, ac);
  const { along, cross } = ilsPosition(ils, ac.pos);
  return angle > 3 && angle < 90 && along - Math.abs(cross) / Math.tan(toRad(angle)) > 5;
}

function canIntercept(ils: Ils, ac: Aircraft): boolean {
  const { along, cross } = ilsPosition(ils, ac.pos);
  const join = along - Math.abs(cross) / Math.tan(toRad(INTERCEPT_ANGLE));
  return Math.abs(cross) > 0.5 && join >= JOIN_NM[0] && join <= JOIN_NM[1];
}
