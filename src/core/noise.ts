const GRAD_X = [1, -1, 1, -1, 1, -1, 0, 0];
const GRAD_Y = [1, 1, -1, -1, 0, 0, 1, -1];

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Seeded 2D gradient noise. `noise` and `fbm` return values in roughly [-1, 1]. */
export class Noise2D {
  private readonly p = new Uint8Array(512);

  constructor(rand: () => number) {
    const perm = new Uint8Array(256);
    for (let i = 0; i < 256; i++) perm[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = perm[i];
      perm[i] = perm[j];
      perm[j] = t;
    }
    for (let i = 0; i < 512; i++) this.p[i] = perm[i & 255];
  }

  noise(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const X = xi & 255;
    const Y = yi & 255;
    const p = this.p;
    const g00 = p[p[X] + Y] & 7;
    const g10 = p[p[X + 1] + Y] & 7;
    const g01 = p[p[X] + Y + 1] & 7;
    const g11 = p[p[X + 1] + Y + 1] & 7;
    const n00 = GRAD_X[g00] * xf + GRAD_Y[g00] * yf;
    const n10 = GRAD_X[g10] * (xf - 1) + GRAD_Y[g10] * yf;
    const n01 = GRAD_X[g01] * xf + GRAD_Y[g01] * (yf - 1);
    const n11 = GRAD_X[g11] * (xf - 1) + GRAD_Y[g11] * (yf - 1);
    const u = fade(xf);
    const v = fade(yf);
    const a = n00 + (n10 - n00) * u;
    const b = n01 + (n11 - n01) * u;
    return a + (b - a) * v;
  }

  fbm(x: number, y: number, octaves: number): number {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let f = 1;
    for (let o = 0; o < octaves; o++) {
      sum += amp * this.noise(x * f + o * 17.3, y * f - o * 9.1);
      norm += amp;
      amp *= 0.5;
      f *= 2;
    }
    return sum / norm;
  }
}
