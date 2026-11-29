import { clamp } from '../core/math.ts';
import { CELL, FOREST, GRASS, HALF, NODES, NODE_COUNT, VILLAGE, type World } from '../world/world.ts';

export const UNBURNT = 0;
export const BURNING = 1;
export const BURNT = 2;

/** Tuning for how the fire behaves. Rates are per second; water is measured in litres per square metre. */
export const FIRE = {
  tick: 0.25,
  /** Chance per second that a fully burning node lights one neighbour, in calm air on flat ground. */
  spread: 0.005,
  /** How strongly wind stretches the fire: spread is multiplied by exp(windGain * windSpeed * alignment). */
  windGain: 0.24,
  slopeGain: 1.5,
  /** Fuel consumed per second at full heat. Forest holds 1.0, so it burns for about 50 s. */
  burnRate: 0.02,
  heatRamp: 0.12,
  /** Heat removed by each litre per square metre of water. */
  quench: 3,
  /** Wetness at which a node cannot be lit at all. */
  wetBlock: 0.22,
  wetDecay: 0.002,
  wetMax: 1.2,
  /** How fast a burning neighbour dries out wet ground. */
  dryByHeat: 0.002,
  /** Fuel load per ground cover (how long it burns) and how easily it catches. */
  fuelForest: 1,
  fuelGrass: 0.6,
  fuelVillage: 0.6,
  fuelHouse: 1,
  easeForest: 1,
  easeGrass: 1.2,
  easeVillage: 1,
  easeHouse: 1,
};

const NB_DX = [1, 1, 0, -1, -1, -1, 0, 1];
const NB_DZ = [0, 1, 1, 1, 0, -1, -1, -1];

export class FireSim {
  readonly fuel = new Float32Array(NODE_COUNT);
  readonly fuel0 = new Float32Array(NODE_COUNT);
  readonly wet = new Float32Array(NODE_COUNT);
  readonly heat = new Float32Array(NODE_COUNT);
  readonly state = new Uint8Array(NODE_COUNT);
  /** Nodes currently on fire: the first `burnCount` entries. */
  readonly burning = new Int32Array(NODE_COUNT);
  burnCount = 0;
  /** Number of nodes that have burned at some point. Each covers CELL x CELL metres. */
  scorched = 0;
  /** Number of times water has put a burning node out. */
  quenched = 0;

  private readonly ease = new Float32Array(NODE_COUNT);
  private readonly slot = new Int32Array(NODE_COUNT).fill(-1);
  private readonly everBurned = new Uint8Array(NODE_COUNT);
  private readonly isWet = new Uint8Array(NODE_COUNT);
  private wetNodes: number[] = [];
  private changed: number[] = [];
  private spare: number[] = [];
  private readonly offset = new Int32Array(8);
  private readonly windFactor = new Float32Array(8);
  private readonly invDist = new Float32Array(8);
  private acc = 0;
  private ticks = 0;
  private readonly height: Float32Array;
  private readonly rand: () => number;

  constructor(world: World, rand: () => number) {
    this.height = world.height;
    this.rand = rand;
    for (let i = 0; i < NODE_COUNT; i++) {
      const b = world.biome[i];
      let f = 0;
      let e = 0;
      if (b === FOREST) {
        f = FIRE.fuelForest;
        e = FIRE.easeForest;
      } else if (b === GRASS) {
        f = FIRE.fuelGrass;
        e = FIRE.easeGrass;
      } else if (b === VILLAGE) {
        f = FIRE.fuelVillage;
        e = FIRE.easeVillage;
      }
      this.fuel[i] = f;
      this.ease[i] = e;
    }
    for (const house of world.houses) {
      this.fuel[house.node] = FIRE.fuelHouse;
      this.ease[house.node] = FIRE.easeHouse;
    }
    this.fuel0.set(this.fuel);
    for (let d = 0; d < 8; d++) {
      const dist = Math.hypot(NB_DX[d], NB_DZ[d]);
      this.offset[d] = NB_DZ[d] * NODES + NB_DX[d];
      this.invDist[d] = 1 / dist;
      const align = (NB_DX[d] * world.wind.x + NB_DZ[d] * world.wind.z) / dist;
      this.windFactor[d] = Math.exp(FIRE.windGain * world.wind.speed * align) / dist;
    }
  }

  ignite(node: number): void {
    if (this.state[node] !== UNBURNT || this.fuel[node] <= 0.05) return;
    this.state[node] = BURNING;
    this.heat[node] = 0.2;
    this.slot[node] = this.burnCount;
    this.burning[this.burnCount++] = node;
    if (!this.everBurned[node]) {
      this.everBurned[node] = 1;
      this.scorched++;
    }
    this.changed.push(node);
  }

  igniteArea(x: number, z: number, radius: number): void {
    const r = Math.ceil(radius / CELL);
    const cx = Math.round((x + HALF) / CELL);
    const cz = Math.round((z + HALF) / CELL);
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.hypot(dx, dz) * CELL > radius) continue;
        const ix = cx + dx;
        const iz = cz + dz;
        if (ix < 1 || iz < 1 || ix >= NODES - 1 || iz >= NODES - 1) continue;
        this.ignite(iz * NODES + ix);
      }
    }
  }

  private stopBurning(node: number): void {
    const k = this.slot[node];
    const last = this.burning[--this.burnCount];
    this.burning[k] = last;
    this.slot[last] = k;
    this.slot[node] = -1;
    this.heat[node] = 0;
    this.changed.push(node);
  }

  /** Advance the fire. Call every frame; the simulation itself runs in fixed ticks. */
  step(dt: number): void {
    this.acc += dt;
    while (this.acc >= FIRE.tick) {
      this.acc -= FIRE.tick;
      this.tick(FIRE.tick);
    }
  }

  tick(dt: number): void {
    const { fuel, fuel0, wet, heat, state, burning, height, offset, windFactor, invDist, ease, rand } = this;
    for (let k = this.burnCount - 1; k >= 0; k--) {
      const i = burning[k];
      const h = Math.min(1, heat[i] + FIRE.heatRamp * dt);
      heat[i] = h;
      const f = fuel[i] - FIRE.burnRate * h * dt;
      if (f <= 0) {
        fuel[i] = 0;
        state[i] = BURNT;
        this.stopBurning(i);
        continue;
      }
      fuel[i] = f;
      // A node spreads less as it runs out of fuel.
      const vigour = h * Math.min(1, f / (0.3 * fuel0[i]));
      const ix = i % NODES;
      const iz = (i / NODES) | 0;
      if (ix < 1 || iz < 1 || ix >= NODES - 1 || iz >= NODES - 1) continue;
      const hi = height[i];
      for (let d = 0; d < 8; d++) {
        const j = i + offset[d];
        if (state[j] !== UNBURNT || fuel[j] <= 0.05) continue;
        let w = wet[j];
        if (w > 0) {
          w = Math.max(0, w - FIRE.dryByHeat * h * dt);
          wet[j] = w;
          if (w >= FIRE.wetBlock) continue;
        }
        const grade = (height[j] - hi) * invDist[d] * (1 / CELL);
        const p =
          FIRE.spread *
          vigour *
          windFactor[d] *
          ease[j] *
          Math.exp(clamp(grade * FIRE.slopeGain, -0.8, 0.8)) *
          (1 - w / FIRE.wetBlock) *
          dt;
        if (rand() < p) this.ignite(j);
      }
    }

    // Wet ground dries out over time.
    this.ticks++;
    const report = this.ticks % 6 === 0;
    const wetNodes = this.wetNodes;
    for (let k = wetNodes.length - 1; k >= 0; k--) {
      const n = wetNodes[k];
      const w = wet[n] - FIRE.wetDecay * dt;
      if (w <= 0) {
        wet[n] = 0;
        this.isWet[n] = 0;
        wetNodes[k] = wetNodes[wetNodes.length - 1];
        wetNodes.pop();
        this.changed.push(n);
      } else {
        wet[n] = w;
        if (report) this.changed.push(n);
      }
    }
  }

  /** Land `litres` of water at a point. Returns true if it landed on flames. */
  applyWater(x: number, z: number, litres: number): boolean {
    const fx = (x + HALF) / CELL;
    const fz = (z + HALF) / CELL;
    const cx = Math.round(fx);
    const cz = Math.round(fz);
    let sum = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const ddx = cx + dx - fx;
        const ddz = cz + dz - fz;
        sum += Math.exp(-(ddx * ddx + ddz * ddz));
      }
    }
    let hitFlames = false;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const ix = cx + dx;
        const iz = cz + dz;
        if (ix < 0 || iz < 0 || ix >= NODES || iz >= NODES) continue;
        const ddx = ix - fx;
        const ddz = iz - fz;
        const perM2 = (litres * Math.exp(-(ddx * ddx + ddz * ddz))) / sum / (CELL * CELL);
        const n = iz * NODES + ix;
        if (this.fuel0[n] <= 0) continue;
        this.wet[n] = Math.min(FIRE.wetMax, this.wet[n] + perM2);
        if (!this.isWet[n]) {
          this.isWet[n] = 1;
          this.wetNodes.push(n);
        }
        if (this.state[n] === BURNING) {
          hitFlames = true;
          this.heat[n] -= perM2 * FIRE.quench;
          if (this.heat[n] <= 0) {
            this.state[n] = UNBURNT;
            this.stopBurning(n);
            this.quenched++;
          }
        }
        this.changed.push(n);
      }
    }
    return hitFlames;
  }

  /** Put out everything still burning (ground crews finishing the job). */
  extinguishAll(): void {
    while (this.burnCount > 0) {
      const n = this.burning[this.burnCount - 1];
      this.state[n] = UNBURNT;
      this.stopBurning(n);
    }
  }

  /** Nodes whose look changed since the last call. The returned list is only valid until the next call. */
  takeChanged(): number[] {
    const out = this.changed;
    this.spare.length = 0;
    this.changed = this.spare;
    this.spare = out;
    return out;
  }

  /** How burned a node is, 0 (untouched) to 1 (ash). */
  charAt(node: number): number {
    const f0 = this.fuel0[node];
    return f0 > 0 ? 1 - this.fuel[node] / f0 : 0;
  }
}
