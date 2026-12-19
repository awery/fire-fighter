import type { Flyer, FlyerKind } from '../aircraft/flyer.ts';
import { TAU, clamp } from '../core/math.ts';
import { tintNode } from '../render/terrain.ts';
import { BURNING, type FireSim } from '../sim/fire.ts';
import { CELL, HALF, NODES, NODE_COUNT, nodeX, nodeZ, type World } from '../world/world.ts';
import { Instruments } from './instruments.ts';

/** Half-width of the area the minimap shows, in metres. */
const MAP_EXTENT = 2800;

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function toByte(linear: number): number {
  return Math.round(255 * Math.pow(clamp(linear, 0, 1), 1 / 2.2));
}

/** Show an element, playing the animation it comes in with from the start even if it was already showing. */
function bring(element: HTMLElement): void {
  element.hidden = true;
  void element.offsetWidth;
  element.hidden = false;
}

/** How a call-out is coloured: good news, bad news, or neither. */
export type Tone = 'good' | 'bad' | 'plain';

/** Everything on screen while flying: the mission, the clock, the messages, the instruments, the water and the map. */
export class Hud {
  private readonly root = el('hud');
  private readonly toastEl = el('toast');
  private readonly toastText = el('toast-text');
  private readonly popEl = el('pop');
  private readonly bannerEl = el('banner');
  private readonly bannerTitle = el('banner-title');
  private readonly bannerText = el('banner-text');
  private readonly warnEl = el('warning');
  private readonly instruments = new Instruments(el<HTMLCanvasElement>('gauges'));
  private readonly tank = el('tank');
  private readonly tankFill = el('t-fill');
  private readonly tankLitres = el('t-litres');
  private readonly tankState = el('t-state');
  private readonly clock = el('clock');
  /** The clock's figures: tens of minutes, minutes, tens of seconds, seconds. */
  private readonly figures: HTMLElement[] = [];
  /** One mark for each house in the village. */
  private readonly houseMarks: HTMLElement[] = [];
  private readonly mBurning = el('m-burning');
  private readonly mBurnt = el('m-burnt');
  private readonly mHouses = el('m-houses');
  private readonly map = el<HTMLCanvasElement>('minimap');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layer: HTMLCanvasElement;
  private readonly layerCtx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly mapBase: Float32Array;
  private readonly world: World;
  private readonly scratch = [0, 0, 0];
  private toastTime = 0;
  private popTime = 0;
  private bannerTime = 0;
  private textTimer = 0;
  private warning = '';
  private housesShown = '';
  private mapDirty = true;

  constructor(world: World, base: Float32Array) {
    this.world = world;
    this.ctx = this.map.getContext('2d') as CanvasRenderingContext2D;
    this.layer = document.createElement('canvas');
    this.layer.width = this.layer.height = NODES;
    this.layerCtx = this.layer.getContext('2d') as CanvasRenderingContext2D;
    this.image = this.layerCtx.createImageData(NODES, NODES);

    // The map shows water as flat blue rather than the seabed colour used in 3D.
    this.mapBase = new Float32Array(base);
    for (let n = 0; n < NODE_COUNT; n++) {
      const h = world.height[n];
      if (h >= 0) continue;
      const d = clamp(-h / 14, 0, 1);
      this.mapBase[n * 3] = 0.03 - 0.02 * d;
      this.mapBase[n * 3 + 1] = 0.2 - 0.1 * d;
      this.mapBase[n * 3 + 2] = 0.34 - 0.14 * d;
    }
    for (let n = 0; n < NODE_COUNT; n++) {
      this.image.data[n * 4] = toByte(this.mapBase[n * 3]);
      this.image.data[n * 4 + 1] = toByte(this.mapBase[n * 3 + 1]);
      this.image.data[n * 4 + 2] = toByte(this.mapBase[n * 3 + 2]);
      this.image.data[n * 4 + 3] = 255;
    }
    // The wind does not change during a mission. The map has north at the top, so its arrow turns once, here.
    el('wind-text').textContent = `${Math.round(world.wind.speed * 3.6)} km/h`;
    el('wind-arrow').style.rotate = `${Math.atan2(world.wind.z, world.wind.x)}rad`;

    for (let i = 0; i < world.houses.length; i++) {
      const mark = document.createElement('i');
      this.houseMarks.push(mark);
      el('m-village').append(mark);
    }
    for (const part of ['', '', ':', '', '']) {
      const span = document.createElement('span');
      if (part) {
        span.className = 'colon';
        span.textContent = part;
      } else {
        this.figures.push(span);
      }
      el('m-time').append(span);
    }
  }

  /** Set the instruments up for the aircraft being flown. */
  setAircraft(kind: FlyerKind): void {
    this.instruments.configure(kind);
  }

  show(visible: boolean): void {
    this.root.hidden = !visible;
  }

  /** A message over the radio: a hint, or news that takes a sentence to tell. */
  toast(text: string, seconds = 6): void {
    this.toastText.textContent = text;
    bring(this.toastEl);
    this.toastTime = seconds;
  }

  /** A few words in big letters about what just happened. */
  pop(text: string, tone: Tone = 'good', seconds = 2.4): void {
    this.popEl.textContent = text;
    this.popEl.className = tone;
    bring(this.popEl);
    this.popTime = seconds;
  }

  /** A band across the screen, for the start and the end of a mission. */
  banner(title: string, text: string, tone: Tone, seconds: number): void {
    this.bannerTitle.textContent = title;
    this.bannerText.textContent = text;
    this.bannerEl.className = tone;
    bring(this.bannerEl);
    this.bannerTime = seconds;
    // It has the place where the call-outs go.
    this.popEl.hidden = true;
    this.popTime = 0;
  }

  /** Take every message off the screen. */
  clearMessages(): void {
    this.toastEl.hidden = this.popEl.hidden = this.bannerEl.hidden = true;
    this.toastTime = this.popTime = this.bannerTime = 0;
    this.setWarning('');
  }

  setWarning(text: string): void {
    if (text === this.warning) return;
    this.warning = text;
    this.warnEl.textContent = text;
    this.warnEl.hidden = text === '';
  }

  /** Repaint map pixels for nodes whose fire state changed. */
  refreshMap(nodes: number[], fire: FireSim): void {
    if (nodes.length === 0) return;
    const data = this.image.data;
    const c = this.scratch;
    for (const n of nodes) {
      if (fire.state[n] === BURNING) {
        data[n * 4] = 255;
        data[n * 4 + 1] = 150;
        data[n * 4 + 2] = 30;
      } else {
        tintNode(c, 0, n, this.mapBase, fire);
        data[n * 4] = toByte(c[0]);
        data[n * 4 + 1] = toByte(c[1]);
        data[n * 4 + 2] = toByte(c[2]);
      }
    }
    this.mapDirty = true;
  }

  /**
   * `housesLeft` of the `housesTotal` houses still stand, `housesAlight` of them burning but not yet lost.
   * `timeLeft` is in seconds.
   */
  update(
    dt: number,
    plane: Flyer,
    fire: FireSim,
    housesLeft: number,
    housesAlight: number,
    housesTotal: number,
    timeLeft: number,
  ): void {
    if (this.toastTime > 0 && (this.toastTime -= dt) <= 0) this.toastEl.hidden = true;
    if (this.popTime > 0 && (this.popTime -= dt) <= 0) this.popEl.hidden = true;
    if (this.bannerTime > 0 && (this.bannerTime -= dt) <= 0) this.bannerEl.hidden = true;
    // Needles move every frame; the text panels and the map only need ten updates a second.
    this.instruments.draw(plane);
    this.textTimer -= dt;
    if (this.textTimer > 0) return;
    this.textTimer = 0.1;

    const frac = plane.water / plane.capacity;
    this.tankFill.style.width = `${(frac * 100).toFixed(1)}%`;
    this.tankLitres.textContent = `${(Math.round(plane.water / 10) * 10).toLocaleString('en-US')} L`;
    let state = '';
    let look = '';
    if (plane.scooping) [state, look] = [plane.kind === 'heli' ? 'FILLING' : 'SCOOPING', 'filling'];
    else if (plane.fillNote) [state, look] = [plane.fillNote, 'note'];
    else if (plane.released > 0) [state, look] = ['DROPPING', 'dropping'];
    else if (frac >= 1) [state, look] = ['FULL', 'full'];
    else if (frac <= 0) [state, look] = ['EMPTY', 'empty'];
    this.tankState.textContent = state;
    this.tank.className = `plate ${look}`;

    const t = Math.max(0, Math.ceil(timeLeft));
    const figures = [Math.floor(t / 600), Math.floor(t / 60) % 10, Math.floor((t % 60) / 10), t % 10];
    figures.forEach((figure, i) => (this.figures[i].textContent = String(figure)));
    this.figures[0].hidden = figures[0] === 0;
    this.clock.classList.toggle('ending', t <= 60);

    this.mBurning.textContent = `${((fire.burnCount * CELL * CELL) / 10000).toFixed(1)} ha`;
    this.mBurnt.textContent = `${((fire.scorched * CELL * CELL) / 10000).toFixed(1)} ha`;
    // The village as a row of houses: standing, then alight, then lost.
    const houses = `${housesLeft} / ${housesTotal}`;
    if (houses !== this.housesShown) {
      this.mHouses.textContent = houses;
      this.mHouses.classList.remove('bump');
      if (this.housesShown) {
        void this.mHouses.offsetWidth;
        this.mHouses.classList.add('bump');
      }
      this.housesShown = houses;
    }
    this.houseMarks.forEach((mark, i) => {
      mark.className = i >= housesLeft ? 'lost' : i >= housesLeft - housesAlight ? 'alight' : '';
    });

    this.drawMap(plane, fire);
  }

  private drawMap(plane: Flyer, fire: FireSim): void {
    const ctx = this.ctx;
    const S = this.map.width;
    if (this.mapDirty) {
      this.layerCtx.putImageData(this.image, 0, 0);
      this.mapDirty = false;
    }
    const src0 = (HALF - MAP_EXTENT) / CELL;
    const srcSize = (MAP_EXTENT * 2) / CELL;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.layer, src0, src0, srcSize, srcSize, 0, 0, S, S);
    const toMap = (v: number) => ((v + MAP_EXTENT) / (MAP_EXTENT * 2)) * S;

    // Flames are drawn as dots so a small fire is still easy to spot.
    ctx.fillStyle = '#ffb030';
    const step = Math.max(1, Math.floor(fire.burnCount / 350));
    for (let k = 0; k < fire.burnCount; k += step) {
      const n = fire.burning[k];
      ctx.beginPath();
      ctx.arc(toMap(nodeX(n)), toMap(nodeZ(n)), S / 130, 0, TAU);
      ctx.fill();
    }

    // Village.
    const vx = toMap(this.world.village.x);
    const vz = toMap(this.world.village.z);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = S / 150;
    ctx.beginPath();
    ctx.arc(vx, vz, (this.world.village.radius / (MAP_EXTENT * 2)) * S, 0, TAU);
    ctx.stroke();

    // Aircraft.
    const px = clamp(toMap(plane.pos.x), S * 0.03, S * 0.97);
    const pz = clamp(toMap(plane.pos.z), S * 0.03, S * 0.97);
    ctx.save();
    ctx.translate(px, pz);
    ctx.rotate(Math.PI - plane.yaw);
    ctx.fillStyle = '#ffe14a';
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = S / 260;
    const a = S / 32;
    ctx.beginPath();
    ctx.moveTo(0, -a);
    ctx.lineTo(a * 0.72, a * 0.8);
    ctx.lineTo(0, a * 0.38);
    ctx.lineTo(-a * 0.72, a * 0.8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
