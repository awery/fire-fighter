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

export class Hud {
  private readonly root = el('hud');
  private readonly toastEl = el('toast');
  private readonly warnEl = el('warning');
  private readonly instruments = new Instruments(el<HTMLCanvasElement>('gauges'));
  private readonly tankFill = el('t-fill');
  private readonly tankLitres = el('t-litres');
  private readonly tankState = el('t-state');
  private readonly mTime = el('m-time');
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
  private textTimer = 0;
  private warning = '';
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
    const kmh = Math.round(world.wind.speed * 3.6);
    el('wind-text').textContent = `Wind ${kmh} km/h · arrow shows where it blows`;
  }

  /** Set the instruments up for the aircraft being flown. */
  setAircraft(kind: FlyerKind): void {
    this.instruments.configure(kind);
  }

  show(visible: boolean): void {
    this.root.hidden = !visible;
  }

  toast(text: string, seconds = 6): void {
    this.toastEl.textContent = text;
    this.toastEl.hidden = false;
    this.toastTime = seconds;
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

  update(dt: number, plane: Flyer, fire: FireSim, housesLeft: number, housesTotal: number, timeLeft: number): void {
    if (this.toastTime > 0) {
      this.toastTime -= dt;
      if (this.toastTime <= 0) this.toastEl.hidden = true;
    }
    // Needles move every frame; the text panels and the map only need ten updates a second.
    this.instruments.draw(plane);
    this.textTimer -= dt;
    if (this.textTimer > 0) return;
    this.textTimer = 0.1;

    const frac = plane.water / plane.capacity;
    this.tankFill.style.width = `${(frac * 100).toFixed(1)}%`;
    this.tankLitres.textContent = `${Math.round(plane.water / 10) * 10} L`;
    let state = '';
    if (plane.scooping) state = plane.kind === 'heli' ? 'FILLING' : 'SCOOPING';
    else if (plane.fillNote) state = plane.fillNote;
    else if (plane.released > 0) state = 'DROPPING';
    else if (frac >= 1) state = 'FULL';
    else if (frac <= 0) state = 'EMPTY';
    this.tankState.textContent = state;
    this.tankState.classList.toggle('empty', state === 'EMPTY');

    const t = Math.max(0, Math.ceil(timeLeft));
    this.mTime.textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    this.mBurning.textContent = `${((fire.burnCount * CELL * CELL) / 10000).toFixed(1)} ha`;
    this.mBurnt.textContent = `${((fire.scorched * CELL * CELL) / 10000).toFixed(1)} ha`;
    this.mHouses.textContent = `${housesLeft} / ${housesTotal}`;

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

    // Wind arrow, top left.
    const w = this.world.wind;
    ctx.save();
    ctx.translate(S * 0.11, S * 0.11);
    ctx.fillStyle = 'rgba(10,16,20,0.6)';
    ctx.beginPath();
    ctx.arc(0, 0, S * 0.085, 0, TAU);
    ctx.fill();
    ctx.rotate(Math.atan2(w.z, w.x));
    ctx.strokeStyle = ctx.fillStyle = '#e9f3f7';
    ctx.lineWidth = S / 110;
    ctx.beginPath();
    ctx.moveTo(-S * 0.055, 0);
    ctx.lineTo(S * 0.03, 0);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(S * 0.06, 0);
    ctx.lineTo(S * 0.022, -S * 0.028);
    ctx.lineTo(S * 0.022, S * 0.028);
    ctx.fill();
    ctx.restore();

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
