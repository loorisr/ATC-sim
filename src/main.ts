import '@fontsource/b612/latin-400.css';
import '@fontsource/b612/latin-700.css';
import '@fontsource/b612/latin-400-italic.css';
import '@fontsource/b612-mono/latin-400.css';
import '@fontsource/b612-mono/latin-700.css';
import './styles.css';
import { norm360 } from './core/geo.ts';
import { loadAirport } from './core/airport.ts';
import { minimumIas, type Aircraft } from './core/aircraft.ts';
import { formatLevel } from './core/commands.ts';
import { LEVELS, magneticHeading, Simulation } from './core/simulation.ts';
import { AIRPORTS } from './data/index.ts';
import { lateralText, Radar } from './ui/radar.ts';

const SWEEP_SECONDS = 4;
const STORAGE_KEY = 'atc-sim.settings';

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
const commandInput = $<HTMLInputElement>('command');
const feedback = $('feedback');
const stripList = $('strips');
const radioList = $('radio');
const help = $<HTMLDialogElement>('help');

let sim: Simulation;
let selected: string | null = null;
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

function readSettings(): { airport?: string; config?: string; level?: string } {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

function saveSettings(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ airport: airportSelect.value, config: configSelect.value, level: levelSelect.value }));
  } catch {
    // Stockage indisponible (navigation privée) : on joue sans mémoriser.
  }
}

function currentAirport(): (typeof AIRPORTS)[number] {
  return AIRPORTS.find((a) => a.data.icao === airportSelect.value) ?? AIRPORTS[0]!;
}

function fillConfigs(): void {
  configSelect.replaceChildren(...currentAirport().data.configs.map((c) => option(c.id, c.label)));
}

function newGame(): void {
  const { data, map } = currentAirport();
  const airport = loadAirport(data);
  const level = LEVELS.find((l) => l.id === levelSelect.value) ?? LEVELS[0]!;
  sim = new Simulation({ airport, configId: configSelect.value, level, seed: (Math.random() * 2 ** 32) >>> 0 });
  lastSweep = 0;
  shownMessages = 0;
  strips.clear();
  stripList.replaceChildren();
  radioList.replaceChildren();
  $('frequency').textContent = data.frequency ? `${data.callsign}, ${data.frequency}` : data.callsign;
  radar.setScene(airport, map, sim.stars, sim.landing);
  select(null);
  setPaused(false);
  sweep();
  saveSettings();
}

function sweep(): void {
  radar.sweep(sim.aircraft);
  if (selected && !sim.find(selected)) select(null);
  renderStrips();
  renderRadio();
}

function setPaused(value: boolean): void {
  paused = value;
  pauseButton.setAttribute('aria-pressed', String(value));
  pauseButton.textContent = value ? 'Reprendre' : 'Pause';
}

/* ---------- Ordres ---------- */

function send(text: string): void {
  const result = sim.execute(text, selected);
  feedback.textContent = result.ok ? '' : result.error;
  if (result.ok) {
    history.push(text);
    historyIndex = history.length;
    select(result.callsign);
  }
  radar.invalidate();
  renderStrips();
  renderRadio();
}

function select(callsign: string | null): void {
  selected = callsign;
  radar.select(callsign);
  feedback.textContent = '';
  resetPanel();
  for (const [id, li] of strips) li.firstElementChild!.setAttribute('aria-pressed', String(id === callsign));
}

function resetPanel(): void {
  pendingHeading = null;
  commandInput.value = '';
  const ac = selected ? sim.find(selected) : undefined;
  controls.disabled = !ac;
  const title = $('selected');
  if (!ac) {
    title.textContent = 'Touchez un avion ou un strip pour lui parler.';
    headingOutput.textContent = '---';
    headingOutput.className = '';
    for (const s of [altitudeSelect, speedSelect, routeSelect]) s.replaceChildren(option('', '—'));
    return;
  }
  const name = document.createElement('b');
  name.textContent = ac.callsign;
  title.replaceChildren(name, ` ${ac.spoken}, ${ac.type.id}, arrivée ${ac.star}`);
  headingOutput.textContent = magneticHeading(ac.heading, sim.airport.magVar);

  const ta = sim.airport.data.transitionAltitude;
  const levels: number[] = [];
  for (let a = Math.min(24000, ac.type.ceiling); a > ta; a -= 1000) levels.push(a);
  for (let a = ta; a >= 2000; a -= 500) levels.push(a);
  altitudeSelect.replaceChildren(
    option('', `${formatLevel(ac.clearedAltitude, ta)}, autorisé`),
    ...levels.map((a) => option(`${a > ta ? 'F' : 'A'}${a > ta ? a / 100 : a}`, formatLevel(a, ta))),
  );

  const speeds: number[] = [];
  for (let v = Math.floor((ac.type.descentIas + 20) / 10) * 10; v >= minimumIas(ac); v -= 10) speeds.push(v);
  speedSelect.replaceChildren(
    option('', ac.clearedIas === null ? 'libre' : `${ac.clearedIas} kt, demandée`),
    ...(ac.clearedIas === null ? [] : [option('VL', 'libre')]),
    ...speeds.map((v) => option(`V${v}`, `${v} kt`)),
  );

  routeSelect.replaceChildren(option('', 'inchangée'), ...routeOptions(ac));
  markChanges();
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
  ].filter(Boolean);
  commandInput.value = parts.length > 0 && selected ? [selected, ...parts].join(' ') : '';
  feedback.textContent = '';
  markChanges();
}

function markChanges(): void {
  headingOutput.classList.toggle('changed', pendingHeading !== null);
  for (const s of [altitudeSelect, speedSelect, routeSelect]) s.classList.toggle('changed', s.value !== '');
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
    set(4, ac.clearedAltitude === ac.altitude ? '' : `${ac.clearedAltitude < ac.altitude ? '↓' : '↑'}${hundreds(ac.clearedAltitude)}`, true);
    set(5, ac.clearedIas === null ? `${Math.round(ac.ias)} kt` : `V${ac.clearedIas}`, ac.clearedIas !== null);
  }
  $('count').textContent = String(sim.aircraft.length);
  const current = selected && pendingHeading === null ? sim.find(selected) : undefined;
  if (current) headingOutput.textContent = magneticHeading(current.heading, magVar);
}

function renderRadio(): void {
  const fresh = sim.messageCount - shownMessages;
  if (fresh <= 0) return;
  shownMessages = sim.messageCount;
  for (const m of sim.radio.slice(-fresh)) {
    const li = document.createElement('li');
    li.className = m.from;
    li.textContent = m.text;
    radioList.append(li);
  }
  while (radioList.childElementCount > 60) radioList.firstElementChild!.remove();
  radioList.scrollTop = radioList.scrollHeight;
}

/* ---------- Boucle ---------- */

let previous = performance.now();
let shownClock = '';

function frame(now: number): void {
  // Onglet en arrière-plan : le temps s'arrête au lieu de rattraper son retard.
  const elapsed = Math.min(0.25, (now - previous) / 1000);
  previous = now;
  if (!paused && !help.open) {
    sim.advance(elapsed * speed);
    if (sim.time - lastSweep >= SWEEP_SECONDS) {
      lastSweep = sim.time;
      sweep();
    }
    const t = Math.floor(sim.time);
    const clock = [t / 3600, (t / 60) % 60, t % 60].map((v) => String(Math.floor(v)).padStart(2, '0')).join(':');
    if (clock !== shownClock) $('clock').textContent = shownClock = clock;
  }
  radar.draw();
  requestAnimationFrame(frame);
}

/* ---------- Événements ---------- */

airportSelect.addEventListener('change', () => {
  fillConfigs();
  newGame();
});
configSelect.addEventListener('change', newGame);
levelSelect.addEventListener('change', newGame);
pauseButton.addEventListener('click', () => setPaused(!paused));
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) {
  button.addEventListener('click', () => {
    speed = Number(button.dataset.speed);
    for (const b of document.querySelectorAll('[data-speed]')) b.setAttribute('aria-pressed', String(b === button));
  });
}
$('zoom-in').addEventListener('click', () => radar.zoom(1.4));
$('zoom-out').addEventListener('click', () => radar.zoom(1 / 1.4));
$('recenter').addEventListener('click', () => radar.recenter());
$('help-open').addEventListener('click', () => help.showModal());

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
commandInput.addEventListener('keydown', (e) => {
  const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
  if (!step || history.length === 0) return;
  e.preventDefault();
  historyIndex = Math.max(0, Math.min(history.length, historyIndex + step));
  commandInput.value = history[historyIndex] ?? '';
});
document.addEventListener('keydown', (e) => {
  if (help.open || e.ctrlKey || e.metaKey || e.altKey) return;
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

airportSelect.replaceChildren(...AIRPORTS.map(({ data }) => option(data.icao, data.shortName)));
levelSelect.replaceChildren(...LEVELS.map((l) => option(l.id, `${l.label}, ${l.arrivalsPerHour}/h`)));
const saved = readSettings();
if (AIRPORTS.some((a) => a.data.icao === saved.airport)) airportSelect.value = saved.airport!;
fillConfigs();
if (currentAirport().data.configs.some((c) => c.id === saved.config)) configSelect.value = saved.config!;
if (LEVELS.some((l) => l.id === saved.level)) levelSelect.value = saved.level!;

const airac = AIRPORTS[0]!.data.airac.split('-').reverse().join('/');
$('sources').innerHTML =
  `Pistes, points et arrivées : <a href="https://www.sia.aviation-civile.gouv.fr">Service de l'information aéronautique</a>, AIP France du ${airac}. ` +
  'Cours d’eau : IGN, BD CARTO. Relief et trait de côte : Terrain Tiles (Mapzen), à partir de SRTM, GMTED2010, ETOPO1 et EU-DEM (données Copernicus). ' +
  '<b>Ne pas utiliser pour la navigation réelle.</b>';

newGame();
void Promise.all([document.fonts.load('700 13px "B612 Mono"'), document.fonts.load('13px "B612 Mono"'), document.fonts.load('italic 12px "B612"')]).then(() => radar.invalidate());
requestAnimationFrame(frame);
