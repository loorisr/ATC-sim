import '@fontsource/b612/latin-400.css';
import '@fontsource/b612/latin-700.css';
import '@fontsource/b612/latin-400-italic.css';
import '@fontsource/b612-mono/latin-400.css';
import '@fontsource/b612-mono/latin-700.css';
import './styles.css';
import { norm360 } from './core/geo.ts';
import { loadAirport } from './core/airport.ts';
import { minimumIas, type Aircraft } from './core/aircraft.ts';
import { altitudeStep, HIGHEST_ALTITUDE, LOWEST_ALTITUDE, parseCommand } from './core/commands.ts';
import { formatLevel, type RadioLanguage } from './core/phraseology.ts';
import type { Language } from './core/numbers.ts';
import { interpretSpeech } from './core/speech.ts';
import { LEVELS, magneticHeading, Simulation, type AidId } from './core/simulation.ts';
import type { Incident } from './core/score.ts';
import { TUTORIAL, TUTORIAL_LEVEL, tutorialStep, STEPS, type Control, type Step } from './core/tutorial.ts';
import { SNAPSHOT_VERSION } from './core/snapshot.ts';
import type { AirportData } from './core/airport.ts';
import { AIRPORTS, loadGround } from './data/index.ts';
import { lateralText, onGlide, Radar } from './ui/radar.ts';
import { gameKey, read, SETTINGS_KEY, write, type Choice, type SavedGame } from './ui/storage.ts';
import { Microphone, Speaker } from './ui/voice.ts';

const SWEEP_SECONDS = 4;
/** En dessous, une partie ne vaut pas la peine d'être proposée à la reprise. */
const WORTH_RESUMING = 30;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const airportSelect = $<HTMLSelectElement>('airport');
const configSelect = $<HTMLSelectElement>('config');
const levelSelect = $<HTMLSelectElement>('level');
const pauseButton = $<HTMLButtonElement>('pause');
const controls = $<HTMLFieldSetElement>('controls');
const headingOutput = $('heading');
const altitudeSelect = $<HTMLSelectElement>('altitude');
const speedSelect = $<HTMLSelectElement>('speed');
const routeSelect = $<HTMLSelectElement>('route');
const approachSelect = $<HTMLSelectElement>('approach');
const panelSelects = [altitudeSelect, speedSelect, routeSelect, approachSelect];
const commandInput = $<HTMLInputElement>('command');
const feedback = $('feedback');
const stripList = $('strips');
const radioList = $('radio');
const help = $<HTMLDialogElement>('help');
const report = $<HTMLDialogElement>('report');
const alertList = $('alerts');
const aidInputs = [...document.querySelectorAll<HTMLInputElement>('[data-aid]')];
const pilotVoice = $<HTMLInputElement>('voice-pilots');
const controllerVoice = $<HTMLInputElement>('voice-controller');
const radioLanguage = $<HTMLSelectElement>('radio-language');
const micEnabled = $<HTMLInputElement>('mic');
const micLanguage = $<HTMLSelectElement>('mic-language');
const talkButton = $<HTMLButtonElement>('talk');
const heard = $('heard');
const card = $('card');
const coach = $('coach');

const speaker = new Speaker();
const microphone = new Microphone();

let sim: Simulation;
let selected: string | null = null;
/** Tutoriel en cours ; le choix de l'utilisateur est gardé pour y revenir ensuite. */
let tutorial = false;
let choice: Choice;
let welcomed = false;
let paused = false;
let speed = 1;
let lastSweep = 0;
let shownMessages = 0;
/** Cap en cours de réglage dans le panneau, magnétique. */
let pendingHeading: number | null = null;
const strips = new Map<string, HTMLLIElement>();
const history: string[] = [];
let historyIndex = 0;

const radar = new Radar($<HTMLCanvasElement>('radar'), {
  onSelect: select,
  onHeading: (callsign, heading) => send(`${callsign} C${heading}`),
});

/* ---------- Partie ---------- */

function option(value: string, label: string): HTMLOptionElement {
  return new Option(label, value);
}

interface Settings extends Partial<Choice> {
  /** Quitté pendant le tutoriel. */
  tutorial?: boolean;
  /** Le tutoriel a déjà été proposé. */
  welcomed?: boolean;
  pilots?: boolean;
  controller?: boolean;
  radio?: string;
  mic?: boolean;
  micLanguage?: string;
}

function saveSettings(): void {
  const settings: Settings = {
    ...choice, tutorial, welcomed,
    pilots: pilotVoice.checked, controller: controllerVoice.checked, radio: radioLanguage.value,
    mic: micEnabled.checked, micLanguage: micLanguage.value,
  };
  write(SETTINGS_KEY, settings);
}

const shownChoice = (): Choice => ({ airport: airportSelect.value, config: configSelect.value, level: levelSelect.value });

/** Met les menus sur ce choix, en ignorant ce qui n'existe pas ou plus. */
function showChoice({ airport, config, level }: Partial<Choice>): void {
  if (AIRPORTS.some((a) => a.icao === airport)) airportSelect.value = airport!;
  fillConfigs();
  if (currentAirport().configs.some((c) => c.id === config)) configSelect.value = config!;
  if (LEVELS.some((l) => l.id === level)) levelSelect.value = level!;
}

function saveGame(): void {
  if (!sim) return;
  const game: SavedGame = { snapshot: sim.snapshot(), selected };
  write(gameKey({ airport: sim.airport.data.icao, config: sim.configId, level: sim.level.id }), game);
}

function currentAirport(): AirportData {
  return AIRPORTS.find((a) => a.icao === airportSelect.value) ?? AIRPORTS[0]!;
}

function fillConfigs(): void {
  configSelect.replaceChildren(...currentAirport().configs.map((c) => option(c.id, c.label)));
}

let requested = 0;

/** Ouvre la partie des menus, ou le tutoriel : celle qui est enregistrée s'il y en a une, sauf avec `fresh`. */
async function openGame({ fresh = false } = {}): Promise<void> {
  saveGame();
  const request = ++requested;
  const data = currentAirport();
  let ground: Awaited<ReturnType<typeof loadGround>>;
  try {
    ground = await loadGround(data.icao);
  } catch {
    feedback.textContent = `La carte de ${data.shortName} n'a pas pu être chargée. Vérifiez la connexion, puis choisissez l'aéroport à nouveau.`;
    return;
  }
  // Un autre terrain a été choisi pendant le chargement.
  if (request !== requested) return;
  const { map, minimums } = ground;
  const airport = loadAirport(data, minimums);
  const level = tutorial ? TUTORIAL_LEVEL : (LEVELS.find((l) => l.id === levelSelect.value) ?? LEVELS[0]!);
  const options = {
    airport, configId: configSelect.value, level,
    seed: tutorial ? TUTORIAL.seed : (Math.random() * 2 ** 32) >>> 0, radioLanguage: radioLanguage.value as RadioLanguage,
  };
  const saved = fresh ? null : read<SavedGame>(gameKey({ airport: data.icao, config: options.configId, level: level.id }));
  let resumed = saved?.snapshot?.version === SNAPSHOT_VERSION && (tutorial || saved.snapshot.time >= WORTH_RESUMING);
  try {
    sim = new Simulation(resumed ? { ...options, from: saved!.snapshot } : options);
  } catch {
    // Partie enregistrée illisible, par exemple après une mise à jour du jeu : on repart de zéro.
    resumed = false;
    sim = new Simulation(options);
  }
  speaker.clear();
  lastSweep = 0;
  shownMessages = 0;
  strips.clear();
  stripList.replaceChildren();
  radioList.replaceChildren();
  heard.textContent = '';
  const { atis, qnh } = sim.phraseology;
  $('frequency').textContent = `${data.facility.fr ?? data.facility.en}, ${data.facility.frequency}`;
  $('weather').textContent = data.phraseology === 'faa' ? `Info ${atis}, altimeter ${(qnh * 0.02953).toFixed(2)}` : `Info ${atis}, QNH ${qnh}`;
  $('simplified').hidden = !data.simplified;
  radar.setScene(airport, map, sim.stars, sim.landing);
  for (const input of aidInputs) input.checked = sim.aids[input.dataset.aid as AidId];
  radar.setMinimums(sim.aids.minimums);
  pauseButton.disabled = !level.canPause;
  pauseButton.title = level.canPause ? '' : 'Pas de pause au niveau Expert';
  $('slow').hidden = !level.canSlow;
  setSpeed(1);
  if (!tutorial) choice = shownChoice();
  select(resumed && saved!.selected && sim.find(saved!.selected) ? saved!.selected : null);
  setPaused(false);
  // En dernier : c'est l'entrée dans la première étape qui arrête le temps.
  coachStep = '';
  sweep();
  if (resumed && !tutorial) offerResume();
  else if (!welcomed && !tutorial) offerTutorial();
  saveSettings();
}

function startTutorial(fresh = true): void {
  tutorial = welcomed = true;
  showChoice({ airport: TUTORIAL.icao, config: TUTORIAL.configId, level: LEVELS[0]!.id });
  void openGame({ fresh });
}

/** Revient à la partie d'avant le tutoriel, ou va à celle qu'affichent les menus. */
function leaveTutorial(back: Choice): void {
  tutorial = false;
  showChoice(back);
  void openGame();
}

/* ---------- Accueil et reprise ---------- */

interface Action {
  label: string;
  run: () => void;
}

function actionButtons(actions: Action[]): HTMLButtonElement[] {
  return actions.map(({ label, run }, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (i === 0) button.className = 'send';
    button.addEventListener('click', run);
    return button;
  });
}

/** Le temps ne démarre qu'une fois la question tranchée, même au niveau Expert. */
function showCard(title: string, text: string, actions: Action[]): void {
  $('card-title').textContent = title;
  $('card-text').textContent = text;
  const buttons = actionButtons(actions);
  $('card-actions').replaceChildren(...buttons);
  card.hidden = false;
  setPaused(true, true);
  buttons[0]!.focus();
}

function hideCard(): void {
  card.hidden = true;
}

function offerTutorial(): void {
  welcomed = true;
  showCard('Première fois ici ?', "Le tutoriel vous fait poser un avion pas à pas. Vous pourrez le retrouver à tout moment dans l'aide.", [
    { label: 'Suivre le tutoriel', run: () => startTutorial() },
    { label: 'Jouer tout de suite', run: () => setPaused(false) },
  ]);
}

function offerResume(): void {
  const { shortName } = sim.airport.data;
  showCard('Votre partie vous attend',
    `${shortName}, niveau ${sim.level.label.toLowerCase()} : ${minutes(sim.time)} de trafic, ${plural(sim.landings.length, 'avion posé', 'avions posés')}, ${plural(sim.report().total, 'point')}.`, [
      { label: 'Reprendre', run: () => setPaused(false) },
      { label: 'Nouvelle partie', run: () => void openGame({ fresh: true }) },
      { label: 'Tutoriel', run: () => startTutorial() },
    ]);
}

/* ---------- Tutoriel ---------- */

let coachStep = '';
let coachShown = '';

function renderCoach(): void {
  // Pendant un chargement, la partie affichée est encore la précédente : c'est elle qui compte.
  const on = sim.level.id === 'tutoriel';
  coach.hidden = !on;
  document.body.classList.toggle('coached', on);
  const next = new Set<Element>();
  if (on) {
    const step = tutorialStep(sim, selected);
    if (step.id !== coachStep) enterStep(step);
    showStep(step);
    for (const target of nextControls(step)) next.add(target);
    radar.point(step.fix, step.id === 'choose' ? step.tasks[0]!.value : null);
  } else if (coachShown) {
    coachShown = '';
    radar.point(null, null);
  }
  for (const el of document.querySelectorAll('.next')) if (!next.has(el)) el.classList.remove('next');
  for (const el of next) el.classList.add('next');
}

/** Le temps s'arrête quand il y a un ordre à donner, et repart dès qu'il est transmis. */
function enterStep(step: Step): void {
  coachStep = step.id;
  if (step.waits) setSpeed(1);
  setPaused(step.waits);
}

function showStep(step: Step): void {
  const key = JSON.stringify(step) + step.tasks.map(isSet).join() + isTyped(step);
  if (key === coachShown) return;
  coachShown = key;
  $('coach-rank').textContent = `Tutoriel, étape ${step.rank} sur ${STEPS}`;
  $('coach-title').textContent = step.title;
  $('coach-text').textContent = step.text;
  $('coach-wait').hidden = !step.waits;
  $('coach-tasks').replaceChildren(...step.tasks.map((task) => {
    const li = document.createElement('li');
    li.textContent = task.text;
    li.className = task.done ? 'done' : isSet(task) || isTyped(step) ? 'given' : '';
    return li;
  }));
  if (step.command) {
    const li = document.createElement('li');
    const fill = document.createElement('button');
    fill.type = 'button';
    fill.className = 'advice';
    fill.textContent = step.command;
    const { command } = step;
    fill.addEventListener('click', () => {
      resetPanel();
      commandInput.value = `${selected} ${command}`;
      renderCoach();
    });
    li.append('Transmettre, ou au clavier ', fill);
    $('coach-tasks').append(li);
  }
  const over = step.id === 'landed' || step.id === 'lost';
  const quit = { label: over ? 'Revenir à ma partie' : 'Quitter', run: () => leaveTutorial(choice) };
  const restart = { label: 'Recommencer', run: () => void openGame({ fresh: true }) };
  const buttons = actionButtons(step.id === 'landed' ? [{ label: 'Jouer à Nice', run: () => leaveTutorial(shownChoice()) }, restart] : [restart, quit]);
  if (!over) buttons[0]!.className = '';
  $('coach-actions').replaceChildren(...buttons);
}

const panelValue = (control: Control): string | null =>
  ({ strip: selected, heading: pendingHeading === null ? null : `C${magneticHeading(pendingHeading, 0)}`, altitude: altitudeSelect.value, route: routeSelect.value, approach: approachSelect.value })[control];

/** La commande proposée est écrite telle quelle, prête à partir. */
const isTyped = (step: Step): boolean => step.command !== null && commandInput.value.endsWith(step.command);

/** Réglé dans le panneau, mais pas encore transmis. */
const isSet = (task: Step['tasks'][number]): boolean => panelValue(task.control) === task.value;

/** Ce qu'il faut toucher maintenant : les réglages manquants, puis le bouton Transmettre. */
function nextControls(step: Step): Element[] {
  const left = step.tasks.filter((t) => !t.done);
  if (left.length === 0) return [];
  if (step.command && (left.every(isSet) || isTyped(step))) return [$('transmit')];
  const elements: Record<Control, Element | null> = {
    strip: stripList.querySelector('.strip'), heading: document.querySelector('.field.heading'), altitude: altitudeSelect, route: routeSelect, approach: approachSelect,
  };
  return left.filter((t) => !isSet(t)).map((t) => elements[t.control]).filter((el) => el !== null);
}

function sweep(): void {
  radar.sweep(sim.aircraft);
  if (selected && !sim.find(selected)) select(null);
  refreshPanel();
  renderStrips();
  renderRadio();
  renderAlerts();
  renderScore();
  renderClock();
  renderCoach();
  saveGame();
}

function setSpeed(value: number): void {
  speed = speaker.pace = value;
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === value));
}

function setPaused(value: boolean, forced = false): void {
  if (value && !sim.level.canPause && !forced) return;
  paused = value;
  if (!value) hideCard();
  pauseButton.setAttribute('aria-pressed', String(value));
  pauseButton.textContent = value ? 'Reprendre' : 'Pause';
}

/* ---------- Ordres ---------- */

/** `said` : l'ordre vient du micro, inutile de le redire à la place de l'utilisateur. */
function send(text: string, said = false): void {
  const result = sim.execute(text, selected);
  feedback.textContent = result.ok ? '' : result.error;
  if (result.ok) {
    history.push(text);
    historyIndex = history.length;
    select(result.callsign);
  }
  radar.invalidate();
  renderStrips();
  renderRadio(said);
  renderAlerts();
  renderCoach();
  saveGame();
}

function select(callsign: string | null): void {
  selected = callsign;
  radar.select(callsign);
  feedback.textContent = '';
  resetPanel();
  for (const [id, li] of strips) li.firstElementChild!.setAttribute('aria-pressed', String(id === callsign));
  if (tutorial) renderCoach();
}

/** Ce qui, chez un avion, change le contenu du panneau. */
function panelState(ac: Aircraft | undefined): string {
  return ac ? [ac.callsign, ac.nav.mode, ac.armed?.runway, ac.tower, onGlide(ac), ac.clearedAltitude, ac.clearedIas, ac.route.length].join() : '';
}
let shownState = '';

/** L'avion évolue tout seul (établi, remise de gaz…) : le panneau suit, sans effacer un ordre en préparation. */
function refreshPanel(): void {
  const ac = selected ? sim.find(selected) : undefined;
  if (panelState(ac) === shownState) return;
  if (!commandInput.value) resetPanel();
  else if (ac?.tower) controls.disabled = true;
}

function resetPanel(): void {
  pendingHeading = null;
  commandInput.value = '';
  const ac = selected ? sim.find(selected) : undefined;
  shownState = panelState(ac);
  controls.disabled = !ac;
  const title = $('selected');
  if (!ac) {
    title.textContent = 'Touchez un avion ou un strip pour lui parler.';
    headingOutput.textContent = '---';
    headingOutput.className = '';
    for (const s of panelSelects) s.replaceChildren(option('', '—'));
    return;
  }
  controls.disabled = ac.tower;
  const name = document.createElement('b');
  name.textContent = ac.callsign;
  title.replaceChildren(name, ` ${ac.telephony} ${ac.number}, ${ac.type.id}, ${ac.tower ? 'avec la tour' : `arrivée ${ac.star}`}`);
  headingOutput.textContent = magneticHeading(ac.heading, sim.airport.magVar);

  const ta = sim.airport.data.transitionAltitude;
  const levels: number[] = [];
  for (let a = Math.min(HIGHEST_ALTITUDE, ac.type.ceiling); a >= LOWEST_ALTITUDE; a -= altitudeStep(a)) levels.push(a);
  altitudeSelect.replaceChildren(
    option('', onGlide(ac) ? 'plan de descente' : formatLevel(ac.clearedAltitude, ta)),
    ...levels.map((a) => option(`${a > ta ? 'F' : 'A'}${a > ta ? a / 100 : a}`, formatLevel(a, ta))),
  );

  const speeds: number[] = [];
  for (let v = Math.floor((ac.type.descentIas + 20) / 10) * 10; v >= minimumIas(ac); v -= 10) speeds.push(v);
  speedSelect.replaceChildren(
    option('', ac.clearedIas === null ? 'libre' : `${ac.clearedIas} kt`),
    ...(ac.clearedIas === null ? [] : [option('VL', 'libre')]),
    ...speeds.map((v) => option(`V${v}`, `${v} kt`)),
  );

  routeSelect.replaceChildren(option('', 'inchangée'), ...routeOptions(ac));
  approachSelect.replaceChildren(...approachOptions(ac));
  markChanges();
}

function approachOptions(ac: Aircraft): HTMLOptionElement[] {
  if (ac.nav.mode === 'localizer') {
    return [option('', `${ac.nav.ils.runway}, établi`), ...(ac.tower ? [] : [option('TWR', 'contacter la tour')])];
  }
  return [option('', ac.armed ? `${ac.armed.runway}, autorisé` : 'non autorisé'), ...sim.landing.map((r) => option(`ILS ${r}`, `autoriser ${r}`))];
}

function routeOptions(ac: Aircraft): HTMLOptionElement[] {
  const ends = new Set(sim.stars.map((s) => s.legs[s.legs.length - 1]!.fix));
  const points = new Set([...ac.route.map((l) => l.fix), ...ends]);
  const out: HTMLOptionElement[] = [];
  if (ac.nav.mode !== 'route' && ac.route.length > 0) out.push(option('R', "reprendre l'arrivée"));
  for (const p of points) out.push(option(`DCT ${p}`, `direct ${p}`));
  for (const p of ends) out.push(option(`ATT ${p}`, `attente ${p}`));
  return out;
}

/** Les réglages du panneau écrivent la commande équivalente : on apprend la syntaxe en jouant. */
function composeCommand(): void {
  const parts = [
    pendingHeading === null ? '' : `C${magneticHeading(pendingHeading, 0)}`,
    routeSelect.value,
    altitudeSelect.value,
    speedSelect.value,
    approachSelect.value,
  ].filter(Boolean);
  commandInput.value = parts.length > 0 && selected ? [selected, ...parts].join(' ') : '';
  feedback.textContent = '';
  markChanges();
  if (tutorial) renderCoach();
}

function markChanges(): void {
  headingOutput.classList.toggle('changed', pendingHeading !== null);
  for (const s of panelSelects) s.classList.toggle('changed', s.value !== '');
}

/* ---------- Strips et fréquence ---------- */

function renderStrips(): void {
  const magVar = sim.airport.magVar;
  const present = new Set(sim.aircraft.map((a) => a.callsign));
  for (const [callsign, li] of strips) {
    if (!present.has(callsign)) {
      li.remove();
      strips.delete(callsign);
    }
  }
  for (const ac of sim.aircraft) {
    let li = strips.get(ac.callsign);
    if (!li) {
      li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'strip';
      button.setAttribute('aria-pressed', String(ac.callsign === selected));
      button.append(...['b', 'span', 'span', 'span', 'span', 'span'].map((tag) => document.createElement(tag)));
      button.addEventListener('click', () => select(ac.callsign));
      li.append(button);
      strips.set(ac.callsign, li);
      stripList.append(li);
    }
    const cells = li.firstElementChild!.children;
    const hundreds = (ft: number): string => String(Math.round(ft / 100)).padStart(3, '0');
    const set = (i: number, text: string, given = false): void => {
      const cell = cells[i]!;
      if (cell.textContent !== text) cell.textContent = text;
      cell.classList.toggle('given', given);
    };
    set(0, ac.callsign);
    set(1, hundreds(ac.altitude));
    set(2, lateralText(ac, magVar), true);
    set(3, `${ac.type.id}/${ac.type.wake} ${ac.star.split(' ')[0]}`);
    set(4, onGlide(ac) || ac.clearedAltitude === ac.altitude ? '' : `${ac.clearedAltitude < ac.altitude ? '↓' : '↑'}${hundreds(ac.clearedAltitude)}`, true);
    li.classList.toggle('tower', ac.tower);
    set(5, ac.clearedIas === null ? `${Math.round(ac.ias)} kt` : `V${ac.clearedIas}`, ac.clearedIas !== null);
  }
  $('count').textContent = String(sim.aircraft.length);
  const current = selected && pendingHeading === null ? sim.find(selected) : undefined;
  if (current) headingOutput.textContent = magneticHeading(current.heading, magVar);
}

function renderRadio(said = false): void {
  const fresh = sim.messageCount - shownMessages;
  if (fresh <= 0) return;
  shownMessages = sim.messageCount;
  for (const m of sim.radio.slice(-fresh)) {
    const li = document.createElement('li');
    li.className = m.from;
    li.lang = m.language;
    li.textContent = m.text;
    if (m.from !== 'atc' || !said) speaker.say(m);
    radioList.append(li);
  }
  while (radioList.childElementCount > 60) radioList.firstElementChild!.remove();
  radioList.scrollTop = radioList.scrollHeight;
}

/* ---------- Alertes et score ---------- */

const decimal = (v: number): string => v.toFixed(1).replace('.', ',');
const alertItems = new Map<string, { li: HTMLLIElement; title: Text; who: HTMLElement; detail: HTMLElement; advice: HTMLButtonElement }>();

function renderAlerts(): void {
  radar.setAlerts({
    faulty: new Set([...sim.losses.flatMap((l) => l.callsigns), ...sim.low.filter((l) => l.seconds === 0).map((l) => l.callsign)]),
    pairs: [...sim.losses.map((l) => ({ callsigns: l.callsigns, lost: true })), ...sim.conflicts.map((c) => ({ callsigns: c.callsigns, lost: false }))],
  });
  const ta = sim.airport.data.transitionAltitude;
  const entries: { key: string; now: boolean; title: string; callsigns: string[]; detail: string; advice?: { callsign: string; command: string } | null }[] = [];
  if (sim.aids.alerts) {
    for (const l of sim.losses) {
      entries.push({ key: `S ${l.callsigns.join(' ')}`, now: true, title: 'Séparation perdue', callsigns: l.callsigns, detail: `${decimal(l.distance)} NM, ${Math.round(l.vertical / 100) * 100} ft` });
    }
    for (const l of sim.low) {
      if (l.seconds === 0) entries.push({ key: `B ${l.callsign}`, now: true, title: 'Trop bas', callsigns: [l.callsign], detail: `minimum ${formatLevel(l.minimum, ta)}` });
    }
  }
  for (const c of sim.conflicts) {
    entries.push({ key: `C ${c.callsigns.join(' ')}`, now: false, title: 'Conflit prévu', callsigns: c.callsigns, detail: `dans ${c.seconds} s, ${decimal(c.distance)} NM`, advice: c.advice });
  }
  for (const l of sim.low) {
    if (l.seconds > 0) entries.push({ key: `P ${l.callsign}`, now: false, title: 'Relief', callsigns: [l.callsign], detail: `dans ${l.seconds} s, minimum ${formatLevel(l.minimum, ta)}` });
  }
  const shown = entries.slice(0, 5);
  for (const [key, { li }] of alertItems) {
    if (!shown.some((e) => e.key === key)) {
      li.remove();
      alertItems.delete(key);
    }
  }
  for (const e of shown) {
    let item = alertItems.get(e.key);
    if (!item) {
      const [li, focus, advice] = [document.createElement('li'), document.createElement('button'), document.createElement('button')];
      const [who, detail, title] = [document.createElement('b'), document.createElement('span'), document.createTextNode(e.title)];
      focus.type = advice.type = 'button';
      advice.className = 'advice';
      // Le compte à rebours change sans cesse : seule l'apparition de l'alerte est lue à voix haute.
      detail.setAttribute('aria-hidden', 'true');
      focus.append(title, who, detail);
      focus.addEventListener('click', () => {
        const next = e.callsigns.find((c) => c !== selected && sim.find(c)) ?? null;
        if (next) select(next);
      });
      advice.addEventListener('click', () => {
        const command = advice.textContent!;
        select(command.split(' ')[0]!);
        commandInput.value = command;
      });
      li.append(focus);
      item = { li, title, who, detail, advice };
      alertItems.set(e.key, item);
    }
    item.li.classList.toggle('now', e.now);
    item.who.textContent = e.callsigns.join(' / ');
    item.detail.textContent = e.detail;
    const command = e.advice ? `${e.advice.callsign} ${e.advice.command}` : '';
    if (item.advice.textContent !== command) item.advice.textContent = command;
    if (command) item.li.append(item.advice);
    else item.advice.remove();
    alertList.append(item.li);
  }
}

const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${Math.abs(n) > 1 ? many : word}`;

function renderScore(): void {
  $('score').textContent = `${plural(sim.landings.length, 'posé')}, ${plural(sim.report().total, 'pt')}`;
}

const minutes = (s: number): string => `${Math.floor(s / 60)} min ${String(Math.floor(s % 60)).padStart(2, '0')}`;

function describeIncident(i: Incident): string {
  const ta = sim.airport.data.transitionAltitude;
  switch (i.kind) {
    case 'separation':
      return `${i.callsigns.join(' et ')} à ${decimal(i.distance)} NM et ${Math.round(i.vertical / 100) * 100} ft${i.serious ? ', situation grave' : ''}`;
    case 'minimum':
      return `${i.callsign} à ${Math.round(i.altitude / 100) * 100} pieds, minimum ${formatLevel(i.minimum, ta)}`;
    case 'goAround':
      return `${i.callsign} remet les gaz : ${i.reason}`;
    case 'exit':
      return `${i.callsign} sort du secteur sans se poser`;
  }
}

function openReport(): void {
  const { total, lines, averageDelay } = sim.report();
  const landed = sim.landings.length;
  const { data } = sim.airport;
  $('report-title').textContent = `Bilan : ${plural(total, 'point')}`;
  $('report-summary').textContent =
    `${data.shortName}, niveau ${sim.level.label.toLowerCase()}, ${minutes(sim.time)} de trafic. ` +
    (landed === 0 ? "Aucun avion posé pour l'instant." : `Retard moyen des avions posés : ${averageDelay < 30 ? 'aucun' : minutes(averageDelay)}.`);
  const row = (cells: string[], className = ''): HTMLTableRowElement => {
    const tr = document.createElement('tr');
    tr.className = className;
    for (const text of cells) tr.insertCell().textContent = text;
    return tr;
  };
  $('report-lines').replaceChildren(
    ...lines.filter((l, i) => i === 0 || l.count > 0).map((l) => row([l.label, String(l.count), String(l.points)])),
    row(['Total', '', String(total)], 'total'),
  );
  const box = $('report-incidents');
  box.replaceChildren();
  if (sim.incidents.length > 0) {
    const title = document.createElement('h3');
    title.textContent = 'À revoir';
    const list = document.createElement('ol');
    for (const i of sim.incidents.slice(-12)) {
      const li = document.createElement('li');
      const time = document.createElement('time');
      time.textContent = minutes(i.time);
      li.append(time, ` ${describeIncident(i)}`);
      list.append(li);
    }
    box.append(title, list);
  }
  report.returnValue = '';
  report.showModal();
}

/* ---------- Boucle ---------- */

let previous = performance.now();
let shownClock = '';

function renderClock(): void {
  const t = Math.floor(sim.time);
  const clock = [t / 3600, (t / 60) % 60, t % 60].map((v) => String(Math.floor(v)).padStart(2, '0')).join(':');
  if (clock !== shownClock) $('clock').textContent = shownClock = clock;
}

function frame(now: number): void {
  // Onglet en arrière-plan : le temps s'arrête au lieu de rattraper son retard.
  const elapsed = Math.min(0.25, (now - previous) / 1000);
  previous = now;
  if (!paused && !help.open && !report.open) {
    sim.advance(elapsed * speed);
    if (sim.time - lastSweep >= SWEEP_SECONDS) {
      lastSweep = sim.time;
      sweep();
    }
    renderClock();
  }
  radar.draw();
  requestAnimationFrame(frame);
}

/* ---------- Événements ---------- */

airportSelect.addEventListener('change', () => {
  fillConfigs();
  leaveTutorial(shownChoice());
});
for (const s of [configSelect, levelSelect]) s.addEventListener('change', () => leaveTutorial(shownChoice()));
$('tutorial-open').addEventListener('click', () => {
  help.close();
  startTutorial();
});
// Fermeture, actualisation, ou téléphone qui passe à une autre application.
window.addEventListener('pagehide', saveGame);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveGame(); });
pauseButton.addEventListener('click', () => setPaused(!paused));
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) {
  button.addEventListener('click', () => setSpeed(Number(button.dataset.speed)));
}
$('zoom-in').addEventListener('click', () => radar.zoom(1.4));
$('zoom-out').addEventListener('click', () => radar.zoom(1 / 1.4));
$('recenter').addEventListener('click', () => radar.recenter());
$('help-open').addEventListener('click', () => openHelp());
$('finish').addEventListener('click', openReport);
report.addEventListener('close', () => {
  if (report.returnValue === 'restart') void openGame({ fresh: true });
});
for (const input of aidInputs) {
  input.addEventListener('change', () => {
    sim.setAid(input.dataset.aid as AidId, input.checked);
    radar.setMinimums(sim.aids.minimums);
    renderAlerts();
  });
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-turn]')) {
  button.addEventListener('click', () => {
    const ac = selected ? sim.find(selected) : undefined;
    if (!ac) return;
    const base = pendingHeading ?? Math.round((ac.heading - sim.airport.magVar) / 5) * 5;
    pendingHeading = norm360(base + Number(button.dataset.turn));
    headingOutput.textContent = magneticHeading(pendingHeading, 0);
    routeSelect.value = '';
    composeCommand();
  });
}
altitudeSelect.addEventListener('change', composeCommand);
speedSelect.addEventListener('change', composeCommand);
approachSelect.addEventListener('change', composeCommand);
routeSelect.addEventListener('change', () => {
  // Un cap et un direct s'excluent.
  pendingHeading = null;
  const ac = selected ? sim.find(selected) : undefined;
  if (ac) headingOutput.textContent = magneticHeading(ac.heading, sim.airport.magVar);
  composeCommand();
});
$<HTMLFormElement>('console').addEventListener('submit', (e) => {
  e.preventDefault();
  if (commandInput.value.trim()) send(commandInput.value);
});
commandInput.addEventListener('input', () => { if (tutorial) renderCoach(); });
commandInput.addEventListener('keydown', (e) => {
  const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
  if (!step || history.length === 0) return;
  e.preventDefault();
  historyIndex = Math.max(0, Math.min(history.length, historyIndex + step));
  commandInput.value = history[historyIndex] ?? '';
});
document.addEventListener('keydown', (e) => {
  if (help.open || report.open || e.ctrlKey || e.metaKey || e.altKey) return;
  const target = e.target as HTMLElement;
  if (e.key === 'Escape') {
    select(null);
  } else if (e.key === ' ' && (target === document.body || (target === commandInput && !commandInput.value))) {
    e.preventDefault();
    setPaused(!paused);
  } else if (/^[a-z0-9]$/i.test(e.key) && target === document.body) {
    commandInput.focus();
  }
});

/** Le navigateur vise le bouton « Fermer », tout en bas : on revient au début du texte. */
function openHelp(): void {
  help.showModal();
  help.scrollTop = 0;
}

/* ---------- Voix ---------- */

let talking = false;

function setTalking(on: boolean): void {
  talking = on;
  speaker.hold(on);
  talkButton.setAttribute('aria-pressed', String(on));
  talkButton.textContent = on ? 'Parlez…' : 'Parler';
}

/** Alternat enfoncé : la fréquence se tait et le navigateur écoute. */
function startTalking(): void {
  if (talking || !micEnabled.checked || help.open || report.open) return;
  feedback.textContent = '';
  heard.textContent = '';
  const started = microphone.start({
    onPartial: (text) => (heard.textContent = `« ${text} »`),
    onHeard: (candidates) => {
      setTalking(false);
      obey(candidates);
    },
    onError: (message) => {
      setTalking(false);
      feedback.textContent = message;
    },
  });
  if (started) setTalking(true);
}

function obey(candidates: string[]): void {
  const { airport, phraseology, landing, aircraft } = sim;
  const context = {
    aircraft: aircraft.filter((a) => !a.tower),
    fixes: [...airport.fixes.keys()].map((name) => ({ name, spoken: phraseology.fixName(name).speech })),
    landing,
    language: microphone.language,
  };
  const callsigns = aircraft.map((a) => a.callsign);
  const readings = candidates.map((text) => ({ text, result: interpretSpeech(text, context) }));
  // La transcription la plus probable qui donne un ordre valable, sinon la première.
  const best = readings.find(({ result }) => result.ok && parseCommand(result.command, callsigns).ok) ?? readings[0]!;
  if (!best.result.ok) {
    heard.textContent = `« ${best.text} »`;
    feedback.textContent = `Pas compris : ${best.result.error}.`;
    return;
  }
  send(best.result.command, true);
  heard.textContent = `« ${best.text} » : ${best.result.command}`;
}

function applyVoiceSettings(): void {
  speaker.pilots = pilotVoice.checked;
  speaker.controller = controllerVoice.checked;
  if (!speaker.pilots && !speaker.controller) speaker.clear();
  if (sim) sim.phraseology.language = radioLanguage.value as RadioLanguage;
  microphone.language = micLanguage.value as Language;
  talkButton.hidden = !micEnabled.checked;
  micLanguage.disabled = !micEnabled.checked;
}

for (const input of [pilotVoice, controllerVoice, radioLanguage, micEnabled, micLanguage]) {
  input.addEventListener('change', () => {
    if ((input === pilotVoice || input === controllerVoice) && (input as HTMLInputElement).checked) speaker.unlock();
    applyVoiceSettings();
    saveSettings();
  });
}
// Un navigateur ne laisse parler une page qu'après un premier geste.
document.addEventListener('pointerdown', () => { if (speaker.pilots || speaker.controller) speaker.unlock(); }, { once: true });

talkButton.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  talkButton.setPointerCapture(e.pointerId);
  startTalking();
});
for (const type of ['pointerup', 'pointercancel'] as const) talkButton.addEventListener(type, () => microphone.stop());
talkButton.addEventListener('contextmenu', (e) => e.preventDefault());
talkButton.addEventListener('keydown', (e) => {
  if (e.key !== ' ' && e.key !== 'Enter') return;
  e.preventDefault();
  if (!e.repeat) startTalking();
});
talkButton.addEventListener('keyup', (e) => {
  if (e.key === ' ' || e.key === 'Enter') microphone.stop();
});
// Ctrl droit (⌘ droit sur Mac) sert d'alternat ; suivi d'une autre touche, c'est un raccourci du navigateur.
const isTalkKey = (e: KeyboardEvent): boolean => e.code === 'ControlRight' || e.code === 'MetaRight';
document.addEventListener('keydown', (e) => {
  if (!isTalkKey(e)) { if (talking && e.target !== talkButton) microphone.cancel(); }
  else if (!e.repeat) startTalking();
});
document.addEventListener('keyup', (e) => { if (isTalkKey(e)) microphone.stop(); });
window.addEventListener('blur', () => microphone.stop());

const countries = new Map<string, HTMLOptGroupElement>();
for (const { icao, shortName, country } of AIRPORTS) {
  let group = countries.get(country);
  if (!group) {
    group = document.createElement('optgroup');
    group.label = country;
    countries.set(country, group);
  }
  group.append(option(icao, shortName));
}
airportSelect.replaceChildren(...countries.values());
levelSelect.replaceChildren(...LEVELS.map((l) => option(l.id, `${l.label}, ${l.arrivalsPerHour}/h`)));
const saved = read<Settings>(SETTINGS_KEY) ?? {};
showChoice(saved);
choice = shownChoice();
welcomed = saved.welcomed === true;
tutorial = saved.tutorial === true;
if (tutorial) showChoice({ airport: TUTORIAL.icao, config: TUTORIAL.configId, level: LEVELS[0]!.id });

pilotVoice.checked = speaker.supported && saved.pilots === true;
controllerVoice.checked = speaker.supported && saved.controller === true;
pilotVoice.disabled = controllerVoice.disabled = !speaker.supported;
$('no-voice').hidden = speaker.supported;
if (saved.radio === 'fr') radioLanguage.value = 'fr';
micEnabled.checked = microphone.supported && saved.mic === true;
micEnabled.disabled = !microphone.supported;
if (saved.micLanguage === 'en') micLanguage.value = 'en';
$('no-mic').hidden = microphone.supported;
$('mic-privacy').hidden = !microphone.supported;
applyVoiceSettings();

const airac = AIRPORTS[0]!.airac.split('-').reverse().join('/');
$('sources').innerHTML =
  `France : <a href="https://www.sia.aviation-civile.gouv.fr">Service de l'information aéronautique</a>, AIP du ${airac}. ` +
  `États-Unis : <a href="https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/cifp/">FAA, CIFP</a> et Minimum Vectoring Altitudes, cycle du ${airac}. ` +
  'Londres et Genève : pistes et balises d’<a href="https://ourairports.com/data/">OurAirports</a>, points voisins du SIA ; arrivées simplifiées et altitudes minimales calculées d’après le relief. ' +
  'Phraséologie : manuel de la DSNA, CAP 413 britannique, FAA JO 7110.65. ' +
  'Cours d’eau et lacs : IGN, BD CARTO ; Natural Earth. Relief et trait de côte : Terrain Tiles (Mapzen), à partir de SRTM, GMTED2010, ETOPO1 et EU-DEM (données Copernicus). ' +
  '<b>Ne pas utiliser pour la navigation réelle.</b>';

await openGame();
void Promise.all([document.fonts.load('700 13px "B612 Mono"'), document.fonts.load('13px "B612 Mono"'), document.fonts.load('italic 12px "B612"')]).then(() => radar.invalidate());
requestAnimationFrame(frame);
