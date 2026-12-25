import { bearing, norm360, offset, type Point } from '../core/geo.ts';
import type { Airport, MapData, Star } from '../core/airport.ts';
import type { Aircraft } from '../core/aircraft.ts';
import { groundSpeed } from '../core/aircraft.ts';
import { magneticHeading } from '../core/simulation.ts';

/** Ce que le radar a vu au dernier tour d'antenne. */
interface Plot {
  pos: Point;
  altitude: number;
  verticalSpeed: number;
  groundSpeed: number;
  heading: number;
  trail: Point[];
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Gesture =
  | { kind: 'pan'; last: Point }
  | { kind: 'vector'; callsign: string; start: Point; at: Point; active: boolean };

const COLORS = {
  sea: '#1b323c', land: '#333a3b', relief: ['#40463f', '#4f5046', '#626052'], coast: '#6d7d7c', river: '#28454f',
  ring: 'rgba(243,242,236,.09)', faint: 'rgba(243,242,236,.42)', star: 'rgba(243,242,236,.2)', runway: '#f3f2ec', ink: '#f3f2ec',
  given: '#7fdcf5', alert: '#ffa36b', minimum: 'rgba(243,242,236,.3)', paper: '#f3f2ec', paperInk: '#1d2122', paperGiven: '#00596f',
};
const TRAIL = 6;
const FONT = '"B612 Mono", ui-monospace, monospace';
const MAX_SCALE = 80;
/** Demi-largeur du fond de carte : la vue n'en sort jamais. Voir tools/airports.mjs. */
const MAP_HALF_NM = 120;
const DRAG_THRESHOLD = 14;

/** Ce que la surveillance fait ressortir sur l'écran. */
export interface RadarAlerts {
  /** Avions en faute en ce moment. */
  faulty: ReadonlySet<string>;
  /** Paires à relier : séparation perdue (`lost`) ou seulement menacée. */
  pairs: readonly { callsigns: readonly [string, string]; lost: boolean }[];
}

export interface RadarCallbacks {
  onSelect(callsign: string | null): void;
  /** Cap magnétique, arrondi à 5°. */
  onHeading(callsign: string, heading: string): void;
}

export class Radar {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: RadarCallbacks;
  private airport!: Airport;
  private stars: Star[] = [];
  private landing: string[] = [];
  private paths: { land: Path2D | null; relief: Path2D[]; rivers: Path2D; sectors: Path2D[] } | null = null;
  private alerts: RadarAlerts = { faulty: new Set(), pairs: [] };
  private showMinimums = false;
  /** Ce que le tutoriel montre du doigt. */
  private pointed: { fix: string | null; callsign: string | null } = { fix: null, callsign: null };
  /** Calque où l'on découpe les zones trop basses pour l'avion choisi. */
  private readonly mask = document.createElement('canvas');
  private plots = new Map<string, Plot>();
  private labels = new Map<string, Box & { slot: number }>();
  private aircraft: readonly Aircraft[] = [];
  private selected: string | null = null;
  private center: Point = { x: 0, y: 0 };
  private scale = 8;
  private width = 0;
  private height = 0;
  private dirty = true;
  /** Tant que l'utilisateur n'a pas bougé la carte, on garde le cadrage d'origine lors d'un redimensionnement. */
  private framed = true;
  private pointers = new Map<number, Point>();
  private gesture: Gesture | null = null;

  constructor(canvas: HTMLCanvasElement, callbacks: RadarCallbacks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.callbacks = callbacks;
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('pointerdown', (e) => this.pointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.pointerMove(e));
    canvas.addEventListener('pointerup', (e) => this.pointerUp(e, true));
    canvas.addEventListener('pointercancel', (e) => this.pointerUp(e, false));
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomAt(Math.exp(-e.deltaY * 0.0015), this.local(e));
    }, { passive: false });
  }

  setScene(airport: Airport, map: MapData, stars: Star[], landing: string[]): void {
    this.airport = airport;
    this.stars = stars;
    this.landing = landing;
    const path = (lines: number[][], close: boolean): Path2D => {
      const p = new Path2D();
      for (const line of lines) {
        p.moveTo(line[0]!, line[1]!);
        for (let i = 2; i < line.length; i += 2) p.lineTo(line[i]!, line[i + 1]!);
        if (close) p.closePath();
      }
      return p;
    };
    this.paths = {
      land: map.land && path(map.land, true),
      relief: map.relief.map((r) => path(r.rings, true)),
      rivers: path(map.rivers, false),
      sectors: airport.minimums.data.sectors.map((s) => path([s.ring], true)),
    };
    this.plots.clear();
    this.labels.clear();
    this.recenter();
  }

  recenter(): void {
    this.center = { x: 0, y: 0 };
    this.framed = true;
    this.scale = Math.min(this.width, this.height) / (2 * this.airport.data.range.handover * 0.92) || 8;
    this.dirty = true;
  }

  zoom(factor: number): void {
    this.zoomAt(factor, { x: this.width / 2, y: this.height / 2 });
  }

  /** Un tour d'antenne : les positions affichées ne changent qu'ici. */
  sweep(aircraft: readonly Aircraft[]): void {
    this.aircraft = aircraft;
    const seen = new Set(aircraft.map((a) => a.callsign));
    for (const callsign of this.plots.keys()) if (!seen.has(callsign)) { this.plots.delete(callsign); this.labels.delete(callsign); }
    for (const a of aircraft) {
      const previous = this.plots.get(a.callsign);
      const trail = previous ? [previous.pos, ...previous.trail].slice(0, TRAIL) : [];
      this.plots.set(a.callsign, {
        pos: { ...a.pos }, altitude: a.altitude, verticalSpeed: a.verticalSpeed, groundSpeed: groundSpeed(a), heading: a.heading, trail,
      });
    }
    this.dirty = true;
  }

  select(callsign: string | null): void {
    this.selected = callsign;
    this.dirty = true;
  }

  setAlerts(alerts: RadarAlerts): void {
    this.alerts = alerts;
    this.dirty = true;
  }

  setMinimums(visible: boolean): void {
    this.showMinimums = visible;
    this.dirty = true;
  }

  point(fix: string | null, callsign: string | null): void {
    this.pointed = { fix, callsign };
    this.dirty = true;
  }

  invalidate(): void {
    this.dirty = true;
  }

  /* ---------- Vue et pointeur ---------- */

  private resize(): void {
    const ratio = window.devicePixelRatio || 1;
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    if (this.framed && this.airport) this.recenter();
    this.dirty = true;
    this.draw();
  }

  private toScreen(p: Point): Point {
    return { x: this.width / 2 + (p.x - this.center.x) * this.scale, y: this.height / 2 - (p.y - this.center.y) * this.scale };
  }

  private toWorld(s: Point): Point {
    return { x: this.center.x + (s.x - this.width / 2) / this.scale, y: this.center.y - (s.y - this.height / 2) / this.scale };
  }

  private local(e: MouseEvent): Point {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private zoomAt(factor: number, at: Point): void {
    const before = this.toWorld(at);
    const min = Math.max(this.width, this.height) / (2 * MAP_HALF_NM);
    this.scale = Math.max(min, Math.min(MAX_SCALE, this.scale * factor));
    const after = this.toWorld(at);
    this.moveTo(this.center.x + before.x - after.x, this.center.y + before.y - after.y);
    this.framed = false;
    this.dirty = true;
  }

  private moveTo(x: number, y: number): void {
    const clamp = (v: number, size: number): number => {
      const room = Math.max(0, MAP_HALF_NM - size / 2 / this.scale);
      return Math.max(-room, Math.min(room, v));
    };
    this.center = { x: clamp(x, this.width), y: clamp(y, this.height) };
  }

  private hit(s: Point): string | null {
    let best: string | null = null;
    let bestDist = 24;
    for (const [callsign, plot] of this.plots) {
      const p = this.toScreen(plot.pos);
      const d = Math.hypot(p.x - s.x, p.y - s.y);
      if (d < bestDist) [best, bestDist] = [callsign, d];
    }
    if (best) return best;
    for (const [callsign, b] of this.labels) if (s.x >= b.x && s.x <= b.x + b.w && s.y >= b.y && s.y <= b.y + b.h) return callsign;
    return null;
  }

  private pointerDown(e: PointerEvent): void {
    const at = this.local(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, at);
    if (this.pointers.size > 1) {
      this.gesture = null;
      return;
    }
    const callsign = this.hit(at);
    if (callsign) {
      this.callbacks.onSelect(callsign);
      this.gesture = { kind: 'vector', callsign, start: at, at, active: false };
    } else {
      this.gesture = { kind: 'pan', last: at };
    }
  }

  private pointerMove(e: PointerEvent): void {
    const at = this.local(e);
    const previous = this.pointers.get(e.pointerId);
    if (!previous) {
      this.canvas.style.cursor = this.hit(at) ? 'crosshair' : 'grab';
      return;
    }
    if (this.pointers.size === 2) {
      const other = [...this.pointers].find(([id]) => id !== e.pointerId)![1];
      const spread = (p: Point): number => Math.max(10, Math.hypot(p.x - other.x, p.y - other.y));
      this.zoomAt(spread(at) / spread(previous), { x: (at.x + other.x) / 2, y: (at.y + other.y) / 2 });
      this.pan((at.x - previous.x) / 2, (at.y - previous.y) / 2);
    } else if (this.gesture?.kind === 'pan') {
      this.pan(at.x - this.gesture.last.x, at.y - this.gesture.last.y);
      this.gesture.last = at;
    } else if (this.gesture?.kind === 'vector') {
      this.gesture.at = at;
      if (Math.hypot(at.x - this.gesture.start.x, at.y - this.gesture.start.y) > DRAG_THRESHOLD) this.gesture.active = true;
      this.dirty = true;
    }
    this.pointers.set(e.pointerId, at);
  }

  private pan(dx: number, dy: number): void {
    this.moveTo(this.center.x - dx / this.scale, this.center.y + dy / this.scale);
    this.framed = false;
    this.dirty = true;
  }

  private pointerUp(e: PointerEvent, commit: boolean): void {
    if (!this.pointers.delete(e.pointerId)) return;
    const gesture = this.gesture;
    this.gesture = null;
    this.dirty = true;
    if (!commit || gesture?.kind !== 'vector' || !gesture.active) return;
    const heading = this.vectorHeading(gesture);
    if (heading) this.callbacks.onHeading(gesture.callsign, heading);
  }

  private vectorHeading(g: Extract<Gesture, { kind: 'vector' }>): string | null {
    const plot = this.plots.get(g.callsign);
    if (!plot) return null;
    const magnetic = norm360(bearing(plot.pos, this.toWorld(g.at)) - this.airport.magVar);
    return magneticHeading(Math.round(magnetic / 5) * 5, 0);
  }

  /* ---------- Dessin ---------- */

  draw(): void {
    if (!this.dirty || !this.paths || this.width === 0) return;
    this.dirty = false;
    const { ctx } = this;
    const ratio = this.canvas.width / this.width;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.drawMap(ratio);
    if (this.showMinimums) this.drawMinimums(ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.drawAids();
    this.drawTraffic();
    this.drawPointed();
  }

  private drawPointed(): void {
    const { ctx } = this;
    const fix = this.pointed.fix && this.airport.fixes.get(this.pointed.fix)?.pos;
    const plot = this.pointed.callsign && this.plots.get(this.pointed.callsign)?.pos;
    ctx.strokeStyle = COLORS.ink;
    ctx.lineWidth = 2;
    for (const p of [fix, plot]) {
      if (!p) continue;
      const { x, y } = this.toScreen(p);
      ctx.beginPath();
      ctx.arc(x, y, 20, 0, 2 * Math.PI);
      ctx.stroke();
    }
  }

  private drawMap(ratio: number): void {
    const { ctx } = this;
    const paths = this.paths!;
    ctx.fillStyle = paths.land ? COLORS.sea : COLORS.land;
    ctx.fillRect(0, 0, this.width, this.height);
    const k = this.scale / 100;
    const o = this.toScreen({ x: 0, y: 0 });
    ctx.setTransform(ratio * k, 0, 0, -ratio * k, ratio * o.x, ratio * o.y);
    if (paths.land) {
      ctx.fillStyle = COLORS.land;
      ctx.fill(paths.land, 'evenodd');
    }
    paths.relief.forEach((p, i) => {
      ctx.fillStyle = COLORS.relief[i]!;
      ctx.fill(p, 'evenodd');
    });
    ctx.lineJoin = 'round';
    ctx.strokeStyle = COLORS.river;
    ctx.lineWidth = 2 / k;
    ctx.stroke(paths.rivers);
    if (paths.land) {
      ctx.strokeStyle = COLORS.coast;
      ctx.lineWidth = 1 / k;
      ctx.stroke(paths.land);
    }
  }

  /** Secteurs d'altitude minimale ; ceux où l'avion choisi ne doit pas aller à son niveau autorisé sont teintés. */
  private drawMinimums(ratio: number): void {
    const { ctx } = this;
    const { sectors, fallback } = this.airport.minimums.data;
    const paths = this.paths!.sectors;
    const k = this.scale / 100;
    const o = this.toScreen({ x: 0, y: 0 });
    const ac = this.aircraft.find((a) => a.callsign === this.selected);
    if (ac && ac.nav.mode !== 'localizer' && ac.nav.mode !== 'missed') {
      const level = ac.clearedAltitude;
      this.mask.width = this.canvas.width;
      this.mask.height = this.canvas.height;
      const m = this.mask.getContext('2d')!;
      m.setTransform(ratio * k, 0, 0, -ratio * k, ratio * o.x, ratio * o.y);
      m.fillStyle = COLORS.alert;
      const [half, step] = [fallback.half * 100, fallback.step * 100];
      const columns = (2 * half) / step;
      fallback.values.forEach((v, i) => {
        if (v * 100 > level) m.fillRect(-half + (i % columns) * step, half - (Math.floor(i / columns) + 1) * step, step + 1, step + 1);
      });
      // Du plus grand au plus petit : un secteur imbriqué remplace celui qui l'entoure.
      for (let i = sectors.length - 1; i >= 0; i--) {
        m.globalCompositeOperation = sectors[i]!.altitude > level ? 'source-over' : 'destination-out';
        m.fill(paths[i]!);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 0.17;
      ctx.drawImage(this.mask, 0, 0);
      ctx.globalAlpha = 1;
    }
    ctx.setTransform(ratio * k, 0, 0, -ratio * k, ratio * o.x, ratio * o.y);
    ctx.strokeStyle = COLORS.minimum;
    ctx.lineWidth = 1 / k;
    ctx.setLineDash([2 / k, 4 / k]);
    for (const p of paths) ctx.stroke(p);
    ctx.setLineDash([]);
  }

  private line(a: Point, b: Point): void {
    const [p, q] = [this.toScreen(a), this.toScreen(b)];
    this.ctx.beginPath();
    this.ctx.moveTo(p.x, p.y);
    this.ctx.lineTo(q.x, q.y);
    this.ctx.stroke();
  }

  private drawAids(): void {
    const { ctx, airport } = this;
    const o = this.toScreen({ x: 0, y: 0 });
    ctx.font = `11px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;
    ctx.strokeStyle = COLORS.ring;
    for (let r = 10; r <= airport.data.range.handover; r += 10) {
      ctx.beginPath();
      ctx.arc(o.x, o.y, r * this.scale, 0, 2 * Math.PI);
      ctx.stroke();
    }

    ctx.strokeStyle = COLORS.star;
    for (const star of this.stars) {
      ctx.beginPath();
      star.legs.forEach((leg, i) => {
        const p = this.toScreen(airport.fixes.get(leg.fix)!.pos);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    }

    ctx.lineCap = 'butt';
    const width = (metres: number): number => Math.max(2, (metres / 1852) * this.scale);
    ctx.strokeStyle = COLORS.faint;
    ctx.lineWidth = width(45);
    for (const [a, b] of airport.neighbours) this.line(a, b);

    // Axes d'approche : un trait par mille, plus long tous les cinq.
    ctx.lineWidth = 1;
    for (const id of this.landing) {
      const rwy = airport.runways.get(id)!;
      const back = rwy.course + 180;
      this.line(rwy.threshold, offset(rwy.threshold, back, 15));
      for (let d = 1; d <= 15; d++) {
        const p = offset(rwy.threshold, back, d);
        const half = (d % 5 === 0 ? 6 : 3) / this.scale;
        if (this.scale > 5 || d % 5 === 0) this.line(offset(p, rwy.course + 90, half), offset(p, rwy.course - 90, half));
      }
    }
    ctx.strokeStyle = COLORS.runway;
    ctx.lineWidth = width(60);
    for (const [a, b] of airport.strips) this.line(a, b);

    this.drawNames();
  }

  private drawNames(): void {
    const { ctx, airport } = this;
    const taken: Box[] = [];
    const place = (text: string, p: Point, dy: number): void => {
      const w = ctx.measureText(text).width + 6;
      const box = { x: p.x - w / 2, y: p.y + dy - 7, w, h: 14 };
      if (p.x < -40 || p.y < -20 || p.x > this.width + 40 || p.y > this.height + 20 || taken.some((t) => overlap(t, box) > 0)) return;
      taken.push(box);
      ctx.fillText(text, p.x, p.y + dy);
    };
    // Les derniers points des arrivées passent en premier : ce sont ceux dont on se sert.
    const names = new Set(this.stars.map((s) => s.legs[s.legs.length - 1]!.fix));
    for (const s of this.stars) for (const l of s.legs) names.add(l.fix);
    ctx.fillStyle = 'rgba(243,242,236,.62)';
    for (const name of names) {
      const p = this.toScreen(airport.fixes.get(name)!.pos);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 5);
      ctx.lineTo(p.x + 4.5, p.y + 3);
      ctx.lineTo(p.x - 4.5, p.y + 3);
      ctx.fill();
      place(name, p, 12);
    }
    if (this.showMinimums) {
      // Centaines de pieds, comme sur les étiquettes.
      ctx.fillStyle = 'rgba(243,242,236,.55)';
      for (const { altitude, label } of airport.minimums.data.sectors) {
        place(String(altitude / 100).padStart(3, '0'), this.toScreen({ x: label[0]! / 100, y: label[1]! / 100 }), 0);
      }
    }
    ctx.fillStyle = COLORS.faint;
    ctx.font = 'italic 12px "B612", sans-serif';
    for (const c of airport.cities) place(c.name, this.toScreen(c.pos), 0);
  }

  private drawTraffic(): void {
    const { ctx } = this;
    const selected = this.aircraft.find((a) => a.callsign === this.selected);
    if (selected) this.drawIntent(selected);
    ctx.strokeStyle = COLORS.alert;
    for (const { callsigns, lost } of this.alerts.pairs) {
      const [a, b] = callsigns.map((c) => this.plots.get(c)?.pos);
      if (!a || !b) continue;
      ctx.lineWidth = lost ? 2 : 1.5;
      ctx.setLineDash(lost ? [] : [3, 5]);
      this.line(a, b);
    }
    ctx.setLineDash([]);

    for (const [callsign, plot] of this.plots) {
      const chosen = callsign === this.selected;
      ctx.fillStyle = COLORS.ink;
      plot.trail.forEach((t, i) => {
        const p = this.toScreen(t);
        ctx.globalAlpha = 0.55 - i * 0.08;
        ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
      });
      ctx.globalAlpha = 1;
      const p = this.toScreen(plot.pos);
      // Vecteur : où sera l'avion dans une minute.
      ctx.strokeStyle = COLORS.ink;
      ctx.lineWidth = 1;
      this.line(plot.pos, offset(plot.pos, plot.heading, plot.groundSpeed / 60));
      const faulty = this.alerts.faulty.has(callsign);
      ctx.fillStyle = faulty ? COLORS.alert : COLORS.ink;
      ctx.fillRect(p.x - 4, p.y - 4, 8, 8);
      if (faulty) {
        ctx.strokeStyle = COLORS.alert;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 14, 0, 2 * Math.PI);
        ctx.stroke();
      }
      if (chosen) {
        ctx.strokeStyle = COLORS.given;
        ctx.lineWidth = 2;
        ctx.strokeRect(p.x - 9, p.y - 9, 18, 18);
      }
    }
    this.drawLabels();

    const g = this.gesture;
    if (g?.kind === 'vector' && g.active) {
      const plot = this.plots.get(g.callsign);
      const heading = this.vectorHeading(g);
      if (!plot || !heading) return;
      const p = this.toScreen(plot.pos);
      ctx.strokeStyle = COLORS.given;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(g.at.x, g.at.y);
      ctx.stroke();
      ctx.font = `700 16px ${FONT}`;
      ctx.textAlign = 'center';
      const y = g.at.y < 50 ? g.at.y + 34 : g.at.y - 24;
      const x = Math.max(34, Math.min(this.width - 34, g.at.x));
      ctx.fillStyle = COLORS.given;
      ctx.fillRect(x - 28, y - 13, 56, 26);
      ctx.fillStyle = '#082029';
      ctx.fillText(`C${heading}`, x, y + 1);
    }
  }

  /** Ce que l'avion choisi compte faire : sa route restante ou son cap. */
  private drawIntent(ac: Aircraft): void {
    const { ctx } = this;
    const from = this.plots.get(ac.callsign)?.pos;
    if (!from) return;
    ctx.strokeStyle = COLORS.given;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 5]);
    if (ac.nav.mode === 'heading') this.line(from, offset(from, ac.nav.heading, 12));
    if (ac.nav.mode === 'localizer') this.line(from, ac.nav.ils.threshold);
    if (ac.nav.mode === 'missed') this.line(from, offset(from, ac.nav.ils.missed.heading ?? ac.nav.ils.course, 12));
    if (ac.nav.mode === 'hold') this.line(from, ac.nav.pos);
    if (ac.nav.mode === 'route') {
      let last = from;
      for (const leg of ac.route) {
        this.line(last, leg.pos);
        last = leg.pos;
      }
    }
    ctx.setLineDash([]);
  }

  private drawLabels(): void {
    const { ctx } = this;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 13px ${FONT}`;
    const char = ctx.measureText('0').width;
    const obstacles: Box[] = [...this.plots.values()].map(({ pos }) => {
      const p = this.toScreen(pos);
      return { x: p.x - 8, y: p.y - 8, w: 16, h: 16 };
    });
    const placed: Box[] = [];

    for (const ac of this.aircraft) {
      const plot = this.plots.get(ac.callsign);
      if (!plot) continue;
      const chosen = ac.callsign === this.selected;
      const lines = tagLines(ac, plot, this.airport.magVar);
      const w = Math.max(...lines.map((l) => l.reduce((n, [t]) => n + t.length, 0))) * char + 8;
      const h = lines.length * 15 + 4;
      const p = this.toScreen(plot.pos);

      // Huit places autour du plot ; on garde la précédente si elle reste à peu près aussi bonne.
      const previous = this.labels.get(ac.callsign)?.slot ?? -1;
      let best = { cost: Infinity, slot: 0, box: { x: 0, y: 0, w, h } };
      for (let slot = 0; slot < 8; slot++) {
        const a = (slot * Math.PI) / 4 + Math.PI / 4;
        const [sx, sy] = [Math.sin(a), -Math.cos(a)];
        const box = { x: p.x + sx * 20 + (sx > 0.1 ? 0 : sx < -0.1 ? -w : -w / 2), y: p.y + sy * 20 + (sy > 0.1 ? 0 : sy < -0.1 ? -h : -h / 2), w, h };
        let cost = slot * 0.5 - (slot === previous ? 60 : 0);
        for (const other of placed) cost += 3 * overlap(box, other);
        for (const other of obstacles) cost += 2 * overlap(box, other);
        cost += 2 * (w * h - overlap(box, { x: 0, y: 0, w: this.width, h: this.height }));
        if (cost < best.cost) best = { cost, slot, box };
      }
      const { box } = best;
      placed.push(box);
      this.labels.set(ac.callsign, { ...box, slot: best.slot });

      ctx.strokeStyle = COLORS.faint;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(Math.max(box.x, Math.min(box.x + w, p.x)), Math.max(box.y, Math.min(box.y + h, p.y)));
      ctx.stroke();
      ctx.fillStyle = chosen ? COLORS.paper : 'rgba(34,40,42,.88)';
      ctx.fillRect(box.x, box.y, w, h);
      if (this.alerts.faulty.has(ac.callsign)) {
        ctx.fillStyle = COLORS.alert;
        ctx.fillRect(box.x, box.y, 3, h);
      }
      lines.forEach((parts, row) => {
        let x = box.x + 4;
        ctx.font = `${row === 0 ? 700 : 400} 13px ${FONT}`;
        for (const [text, given] of parts) {
          ctx.fillStyle = chosen ? (given ? COLORS.paperGiven : COLORS.paperInk) : given ? COLORS.given : COLORS.ink;
          ctx.fillText(text, x, box.y + 10 + row * 15);
          x += text.length * char;
        }
      });
    }
  }
}

/** Lignes de l'étiquette ; `true` marque une valeur autorisée par le contrôleur. */
function tagLines(ac: Aircraft, plot: Plot, magVar: number): [string, boolean][][] {
  const hundreds = (ft: number): string => String(Math.round(ft / 100)).padStart(3, '0');
  const level: [string, boolean][] = [[hundreds(plot.altitude), false]];
  if (!onGlide(ac) && Math.abs(ac.clearedAltitude - plot.altitude) >= 50) {
    level.push([ac.clearedAltitude < plot.altitude ? '↓' : '↑', false], [hundreds(ac.clearedAltitude), true]);
  }
  level.push([` ${Math.round(plot.groundSpeed / 10)}`, false]);
  const lines: [string, boolean][][] = [[[ac.callsign, false]], level];
  const given = lateralText(ac, magVar) + (ac.clearedIas === null ? '' : ` V${ac.clearedIas}`);
  lines.push([[given, true]]);
  return lines;
}

/** Sur le plan de descente, l'altitude autorisée n'a plus cours. */
export const onGlide = (ac: Aircraft): boolean => ac.nav.mode === 'localizer' && ac.nav.glide;

export function lateralText(ac: Aircraft, magVar: number): string {
  if (ac.nav.mode === 'localizer') return `${ac.tower ? 'TWR' : 'ILS'} ${ac.nav.ils.runway}`;
  if (ac.nav.mode === 'missed') return 'REMISE GAZ';
  return routeText(ac, magVar) + (ac.armed ? ' ILS' : '');
}

function routeText(ac: Aircraft, magVar: number): string {
  if (ac.nav.mode === 'heading') return `C${magneticHeading(ac.nav.heading, magVar)}`;
  if (ac.nav.mode === 'hold') return `ATT ${ac.nav.fix}`;
  return ac.route[0]?.fix ?? '';
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}
