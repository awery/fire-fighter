import { STALL_SPEED, STALL_SPEED_FULL } from '../aircraft/aircraft.ts';
import type { Flyer, FlyerKind } from '../aircraft/flyer.ts';
import { TAU, clamp } from '../core/math.ts';

/** Layout, in CSS pixels: a 3 x 2 grid of round dials. */
const CELL = 110;
const COLS = 3;
const ROWS = 2;
const R = 48;
const DEG = Math.PI / 180;

const FACE = '#12161a';
const INK = '#f1eee6';
const DIM = '#9aa3a9';
const AMBER = '#ffa01e';
const RED = '#e2412e';
const GREEN = '#58c26a';
const SKY = '#3f8fd4';
const GROUND = '#7b5532';
const FONT = "'Segoe UI', system-ui, -apple-system, Roboto, sans-serif";

/** The airspeed, vertical speed and power dials are scaled to suit each aircraft. */
interface Scales {
  /** Airspeed dial, km/h. */
  speedMax: number;
  speedTick: number;
  speedLabel: number;
  /** Stall speed empty and with a full load, km/h; null for an aircraft that cannot stall. */
  stall: [number, number] | null;
  greenTo: number;
  /** Vertical speed dial, m/s either way. */
  climbMax: number;
  climbTick: number;
  climbLabel: number;
  powerTitle: string;
}
const SCALES: Record<FlyerKind, Scales> = {
  plane: {
    speedMax: 400,
    speedTick: 20,
    speedLabel: 100,
    stall: [STALL_SPEED * 3.6, STALL_SPEED_FULL * 3.6],
    greenTo: 340,
    climbMax: 40,
    climbTick: 5,
    climbLabel: 10,
    powerTitle: 'THROTTLE',
  },
  heli: {
    speedMax: 200,
    speedTick: 10,
    speedLabel: 50,
    stall: null,
    greenTo: 180,
    climbMax: 12,
    climbTick: 1,
    climbLabel: 4,
    powerTitle: 'POWER',
  },
};
/** Throttle dial: 0-100 % over 270 degrees. */
const powerAngle = (t: number) => -135 + clamp(t, 0, 1) * 270;
/** Artificial horizon: this many degrees of pitch move the horizon to the edge of the dial. */
const PITCH_SPAN = 28;

type Ctx = CanvasRenderingContext2D;

/** Angles are in degrees clockwise from 12 o'clock, as on a clock face. */
function at(cx: number, cy: number, r: number, deg: number): [number, number] {
  return [cx + r * Math.sin(deg * DEG), cy - r * Math.cos(deg * DEG)];
}

function tick(ctx: Ctx, cx: number, cy: number, deg: number, r0: number, r1: number, width: number, color = INK): void {
  const [x0, y0] = at(cx, cy, r0, deg);
  const [x1, y1] = at(cx, cy, r1, deg);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function text(ctx: Ctx, str: string, x: number, y: number, size: number, color = INK, weight = 600): void {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}

function band(ctx: Ctx, cx: number, cy: number, r: number, from: number, to: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, r, (from - 90) * DEG, (to - 90) * DEG);
  ctx.stroke();
}

function bezel(ctx: Ctx, cx: number, cy: number, fill: boolean): void {
  if (fill) {
    ctx.fillStyle = FACE;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.fill();
  }
  const g = ctx.createLinearGradient(cx, cy - R - 4, cx, cy + R + 4);
  g.addColorStop(0, '#7b838a');
  g.addColorStop(0.5, '#3a4046');
  g.addColorStop(1, '#1b1f23');
  ctx.strokeStyle = g;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, R + 2, 0, TAU);
  ctx.stroke();
}

function needle(ctx: Ctx, cx: number, cy: number, deg: number, length: number, width = 3, color = INK): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(deg * DEG);
  ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
  ctx.shadowBlur = 3;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-width / 2, 9);
  ctx.lineTo(width / 2, 9);
  ctx.lineTo(0.7, -length);
  ctx.lineTo(-0.7, -length);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function hub(ctx: Ctx, cx: number, cy: number): void {
  ctx.fillStyle = '#2a2f34';
  ctx.strokeStyle = '#8a9299';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, 4, 0, TAU);
  ctx.fill();
  ctx.stroke();
}

/**
 * The flight instruments: airspeed, artificial horizon, altimeter on the top row;
 * throttle, compass and vertical speed below. Dial faces are painted once; each
 * frame only adds the moving parts.
 */
export class Instruments {
  private readonly ctx: Ctx;
  private faces: HTMLCanvasElement;
  private readonly card: HTMLCanvasElement;
  private readonly dpr: number;
  private scales = SCALES.plane;

  constructor(canvas: HTMLCanvasElement) {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = COLS * CELL * this.dpr;
    canvas.height = ROWS * CELL * this.dpr;
    this.ctx = canvas.getContext('2d') as Ctx;
    this.faces = this.layer(COLS * CELL, ROWS * CELL, (c) => this.paintFaces(c));
    this.card = this.layer(CELL, CELL, (c) => this.paintCompassCard(c));
  }

  /** Repaint the dial faces for the aircraft being flown. */
  configure(kind: FlyerKind): void {
    this.scales = SCALES[kind];
    this.faces = this.layer(COLS * CELL, ROWS * CELL, (c) => this.paintFaces(c));
  }

  /** Airspeed: 300 degrees of sweep, with the middle of the scale at the top. */
  private speedAngle(kmh: number): number {
    const max = this.scales.speedMax;
    return -150 + (clamp(kmh, 0, max) / max) * 300;
  }

  /** Vertical speed: zero at 9 o'clock, climbing clockwise over the top. */
  private climbAngle(ms: number): number {
    const max = this.scales.climbMax;
    return -90 + (clamp(ms, -max, max) / max) * 170;
  }

  private layer(w: number, h: number, paint: (ctx: Ctx) => void): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = w * this.dpr;
    canvas.height = h * this.dpr;
    const ctx = canvas.getContext('2d') as Ctx;
    ctx.scale(this.dpr, this.dpr);
    paint(ctx);
    return canvas;
  }

  private centre(col: number, row: number): [number, number] {
    return [col * CELL + CELL / 2, row * CELL + CELL / 2];
  }

  private paintFaces(ctx: Ctx): void {
    ctx.lineCap = 'butt';
    const sc = this.scales;

    // Airspeed.
    let [cx, cy] = this.centre(0, 0);
    bezel(ctx, cx, cy, true);
    // Red: stalled whatever the load. Amber: stalled with water aboard, flying when empty.
    if (sc.stall) {
      const [stall, stallFull] = sc.stall;
      band(ctx, cx, cy, R - 3, this.speedAngle(0), this.speedAngle(stall), RED);
      band(ctx, cx, cy, R - 3, this.speedAngle(stall), this.speedAngle(stallFull), AMBER);
      band(ctx, cx, cy, R - 3, this.speedAngle(stallFull), this.speedAngle(sc.greenTo), GREEN);
    } else {
      band(ctx, cx, cy, R - 3, this.speedAngle(0), this.speedAngle(sc.greenTo), GREEN);
    }
    for (let v = 0; v <= sc.speedMax; v += sc.speedTick) {
      const major = v % sc.speedLabel === 0;
      tick(ctx, cx, cy, this.speedAngle(v), R - (major ? 14 : 10), R - 6, major ? 2 : 1);
      if (major) {
        const [x, y] = at(cx, cy, R - 23, this.speedAngle(v));
        text(ctx, String(v), x, y, 10.5);
      }
    }
    text(ctx, 'SPEED', cx, cy - 13, 8, DIM);
    text(ctx, 'km/h', cx, cy + 14, 8, DIM, 500);

    // Artificial horizon: only the rim and the bank scale are fixed.
    [cx, cy] = this.centre(1, 0);
    bezel(ctx, cx, cy, false);
    for (const b of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
      const big = b === 0 || Math.abs(b) === 30 || Math.abs(b) === 60;
      tick(ctx, cx, cy, b, R - (big ? 9 : 6), R - 1, big ? 2 : 1.2);
    }

    // Altimeter: the long hand goes round once per 1000 m, the short hand once per 10 000 m.
    [cx, cy] = this.centre(2, 0);
    bezel(ctx, cx, cy, true);
    for (let i = 0; i < 50; i++) {
      const major = i % 5 === 0;
      tick(ctx, cx, cy, i * 7.2, R - (major ? 9 : 5), R - 1, major ? 2 : 1);
      if (major) {
        const [x, y] = at(cx, cy, R - 17, i * 7.2);
        text(ctx, String(i / 5), x, y, 10.5);
      }
    }
    text(ctx, 'HEIGHT', cx, cy - 18, 8, DIM);
    text(ctx, '× 100 m', cx, cy - 9, 7.5, DIM, 500);

    // Throttle.
    [cx, cy] = this.centre(0, 1);
    bezel(ctx, cx, cy, true);
    for (let p = 0; p <= 100; p += 10) {
      const major = p % 50 === 0;
      tick(ctx, cx, cy, powerAngle(p / 100), R - (major ? 10 : 6), R - 1, major ? 2 : 1);
      if (major) {
        const [x, y] = at(cx, cy, R - 19, powerAngle(p / 100));
        text(ctx, String(p), x, y, 10.5);
      }
    }
    text(ctx, sc.powerTitle, cx, cy - 13, 8, DIM);
    text(ctx, '%', cx, cy + 27, 9, DIM, 500);

    // Compass: the rotating card is painted separately.
    [cx, cy] = this.centre(1, 1);
    bezel(ctx, cx, cy, true);

    // Vertical speed.
    [cx, cy] = this.centre(2, 1);
    bezel(ctx, cx, cy, true);
    for (let v = -sc.climbMax; v <= sc.climbMax; v += sc.climbTick) {
      const major = v % sc.climbLabel === 0;
      tick(ctx, cx, cy, this.climbAngle(v), R - (major ? 9 : 5), R - 1, major ? 2 : 1);
      if (major && Math.abs(v) < sc.climbMax) {
        const [x, y] = at(cx, cy, R - 17, this.climbAngle(v));
        text(ctx, String(Math.abs(v)), x, y, 10.5);
      }
    }
    text(ctx, 'UP', cx - 13, cy - 14, 7.5, DIM);
    text(ctx, 'DOWN', cx - 9, cy + 14, 7.5, DIM);
    text(ctx, 'CLIMB', cx + 18, cy - 5, 8, DIM);
    text(ctx, 'm/s', cx + 18, cy + 5, 8, DIM, 500);
  }

  private paintCompassCard(ctx: Ctx): void {
    const c = CELL / 2;
    const names: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
    for (let d = 0; d < 360; d += 10) {
      const major = d % 30 === 0;
      tick(ctx, c, c, d, R - (major ? 9 : 5), R - 1, major ? 2 : 1);
      if (!major) continue;
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate(d * DEG);
      const name = names[d];
      text(ctx, name ?? String(d / 10), 0, -(R - 18), name ? 12 : 9.5, name === 'N' ? AMBER : INK);
      ctx.restore();
    }
  }

  draw(plane: Flyer): void {
    const ctx = this.ctx;
    const W = COLS * CELL;
    const H = ROWS * CELL;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // The horizon ball goes underneath its rim and bank scale.
    let [cx, cy] = this.centre(1, 0);
    this.drawHorizonBall(ctx, cx, cy, plane.pitch, plane.roll);
    ctx.drawImage(this.faces, 0, 0, W, H);
    this.drawHorizonFixed(ctx, cx, cy, plane.roll);

    // Airspeed.
    [cx, cy] = this.centre(0, 0);
    needle(ctx, cx, cy, this.speedAngle(plane.speed * 3.6), R - 9);
    hub(ctx, cx, cy);

    // Altimeter, with an exact read-out for low flying.
    [cx, cy] = this.centre(2, 0);
    const height = Math.max(0, plane.clearance);
    const low = plane.clearance < 25 && !plane.onWater;
    ctx.fillStyle = '#05080a';
    ctx.strokeStyle = low ? AMBER : '#59616a';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(cx - 20, cy + 5, 40, 15);
    ctx.fill();
    ctx.stroke();
    text(ctx, `${Math.round(height)} m`, cx, cy + 13, 10.5, low ? AMBER : INK);
    needle(ctx, cx, cy, (height / 10000) * 360, R - 26, 5);
    needle(ctx, cx, cy, ((height % 1000) / 1000) * 360, R - 8);
    hub(ctx, cx, cy);

    // Throttle.
    [cx, cy] = this.centre(0, 1);
    needle(ctx, cx, cy, powerAngle(plane.throttle), R - 9);
    hub(ctx, cx, cy);

    // Compass: the card turns under a fixed aircraft, so the heading reads at the top.
    [cx, cy] = this.centre(1, 1);
    const heading = Math.atan2(plane.forward.x, -plane.forward.z);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-heading);
    ctx.drawImage(this.card, -CELL / 2, -CELL / 2, CELL, CELL);
    ctx.restore();
    ctx.fillStyle = AMBER;
    ctx.beginPath();
    ctx.moveTo(cx, cy - R + 9);
    ctx.lineTo(cx - 4.5, cy - R - 1);
    ctx.lineTo(cx + 4.5, cy - R - 1);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = AMBER;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 11);
    ctx.lineTo(cx, cy + 10);
    ctx.moveTo(cx - 11, cy - 1);
    ctx.lineTo(cx + 11, cy - 1);
    ctx.moveTo(cx - 4.5, cy + 9);
    ctx.lineTo(cx + 4.5, cy + 9);
    ctx.stroke();
    ctx.lineCap = 'butt';

    // Vertical speed.
    [cx, cy] = this.centre(2, 1);
    needle(ctx, cx, cy, this.climbAngle(plane.vspeed), R - 9);
    hub(ctx, cx, cy);
  }

  /** Sky and ground, tilted against the bank and shifted by the pitch, as seen from the cockpit. */
  private drawHorizonBall(ctx: Ctx, cx: number, cy: number, pitch: number, roll: number): void {
    const perDegree = R / PITCH_SPAN;
    const shift = (pitch / DEG) * perDegree;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.rotate(-roll);
    ctx.fillStyle = SKY;
    ctx.fillRect(-2 * R, shift - 5 * R, 4 * R, 5 * R);
    ctx.fillStyle = GROUND;
    ctx.fillRect(-2 * R, shift, 4 * R, 5 * R);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-2 * R, shift);
    ctx.lineTo(2 * R, shift);
    ctx.stroke();
    // Pitch ladder, kept clear of the bank scale around the rim.
    ctx.lineWidth = 1;
    for (let d = -40; d <= 40; d += 5) {
      if (d === 0) continue;
      const y = shift - d * perDegree;
      if (Math.abs(y) > R * 0.6) continue;
      const half = d % 10 === 0 ? 13 : 6;
      ctx.beginPath();
      ctx.moveTo(-half, y);
      ctx.lineTo(half, y);
      ctx.stroke();
      if (d % 10 === 0) {
        text(ctx, String(Math.abs(d)), -half - 7, y, 7.5);
        text(ctx, String(Math.abs(d)), half + 7, y, 7.5);
      }
    }
    ctx.restore();
  }

  private drawHorizonFixed(ctx: Ctx, cx: number, cy: number, roll: number): void {
    // Bank pointer: moves with the horizon and reads against the scale on the rim.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-roll);
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.moveTo(0, -(R - 10));
    ctx.lineTo(-4, -(R - 17));
    ctx.lineTo(4, -(R - 17));
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // The aircraft itself: fixed wings and a centre dot.
    ctx.lineCap = 'round';
    for (const [width, color] of [
      [5, '#1a1205'],
      [3, AMBER],
    ] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(cx - 27, cy);
      ctx.lineTo(cx - 10, cy);
      ctx.lineTo(cx - 10, cy + 4);
      ctx.moveTo(cx + 27, cy);
      ctx.lineTo(cx + 10, cy);
      ctx.lineTo(cx + 10, cy + 4);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx, cy, width / 2 + 0.5, 0, TAU);
      ctx.fill();
    }
    ctx.lineCap = 'butt';
  }
}
