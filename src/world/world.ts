import { TAU, clamp, lerp, mulberry32, smoothstep } from '../core/math.ts';
import { Noise2D } from '../core/noise.ts';

/** The island is a square grid of nodes. Terrain height, ground cover and fire state all live on the nodes. */
export const GRID = 320;
export const NODES = GRID + 1;
export const NODE_COUNT = NODES * NODES;
export const CELL = 20; // metres between nodes
export const WORLD_SIZE = GRID * CELL;
export const HALF = WORLD_SIZE / 2;
/** Sea and lake surface height. */
export const WATER_LEVEL = 0;
/** Water has to be at least this deep (terrain below this height) to skim it. */
export const SCOOP_DEPTH = -1.2;

export const WATER = 0;
export const SAND = 1;
export const GRASS = 2;
export const FOREST = 3;
export const ROCK = 4;
export const VILLAGE = 5;

export interface House {
  x: number;
  y: number;
  z: number;
  rot: number;
  node: number;
  church: boolean;
}

export interface World {
  seed: number;
  height: Float32Array;
  slope: Float32Array;
  biome: Uint8Array;
  lake: { x: number; z: number; axis: number };
  village: { x: number; y: number; z: number; radius: number };
  houses: House[];
  fireStart: { x: number; z: number; node: number };
  /** Direction the wind blows toward (unit vector) and its speed in m/s. */
  wind: { x: number; z: number; speed: number };
  start: { x: number; y: number; z: number; yaw: number };
}

export function nodeX(node: number): number {
  return -HALF + (node % NODES) * CELL;
}

export function nodeZ(node: number): number {
  return -HALF + Math.floor(node / NODES) * CELL;
}

export function nearestNode(x: number, z: number): number {
  const ix = clamp(Math.round((x + HALF) / CELL), 0, GRID);
  const iz = clamp(Math.round((z + HALF) / CELL), 0, GRID);
  return iz * NODES + ix;
}

/** Terrain height at any point, interpolated between nodes. Open sea floor outside the grid. */
export function heightAt(world: World, x: number, z: number): number {
  const fx = (x + HALF) / CELL;
  const fz = (z + HALF) / CELL;
  if (fx < 0 || fz < 0 || fx >= GRID || fz >= GRID) return -42;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const h = world.height;
  const i = iz * NODES + ix;
  const a = h[i] + (h[i + 1] - h[i]) * tx;
  const b = h[i + NODES] + (h[i + NODES + 1] - h[i + NODES]) * tx;
  return a + (b - a) * tz;
}

export function isBurnable(biome: number): boolean {
  return biome === GRASS || biome === FOREST || biome === VILLAGE;
}

export function generateWorld(seed: number): World {
  const rand = mulberry32(seed);
  const nWarp = new Noise2D(rand);
  const nHill = new Noise2D(rand);
  const nRidge = new Noise2D(rand);
  const nDetail = new Noise2D(rand);
  const nForest = new Noise2D(rand);

  const lakeAngle = rand() * TAU;
  const lakeDist = 750 + rand() * 250;
  const lake = {
    x: Math.cos(lakeAngle) * lakeDist,
    z: Math.sin(lakeAngle) * lakeDist,
    axis: rand() * Math.PI,
  };
  const villageAngle = lakeAngle + Math.PI * (0.75 + rand() * 0.5);
  const villageDist = 1150 + rand() * 250;
  const village = {
    x: Math.cos(villageAngle) * villageDist,
    y: 0,
    z: Math.sin(villageAngle) * villageDist,
    radius: 190,
  };

  const baseHeight = (x: number, z: number): number => {
    const wx = x + 380 * nWarp.fbm(x * 0.0005 + 31.7, z * 0.0005 + 4.1, 3);
    const wz = z + 380 * nWarp.fbm(x * 0.0005 - 12.3, z * 0.0005 + 57.9, 3);
    const r = Math.hypot(wx, wz) / HALF;
    const mask = smoothstep(0.9, 0.42, r);
    const hills = clamp(0.5 + 0.95 * nHill.fbm(x * 0.00042, z * 0.00042, 5), 0, 1);
    const ridge = clamp(1 - Math.abs(nRidge.fbm(x * 0.0011, z * 0.0011, 4)) * 1.6, 0, 1);
    const detail = nDetail.fbm(x * 0.006, z * 0.006, 3);
    return mask * (16 + Math.pow(hills, 1.5) * 340 + ridge * hills * 70 + detail * 7) - (1 - mask) * 42;
  };

  const lakeCos = Math.cos(lake.axis);
  const lakeSin = Math.sin(lake.axis);
  village.y = clamp(baseHeight(village.x, village.z) * 0.5, 14, 60);

  const height = new Float32Array(NODE_COUNT);
  for (let iz = 0; iz < NODES; iz++) {
    for (let ix = 0; ix < NODES; ix++) {
      const x = -HALF + ix * CELL;
      const z = -HALF + iz * CELL;
      let h = baseHeight(x, z);

      // Lake: a long basin with the surrounding hills eased down toward it.
      const dx = x - lake.x;
      const dz = z - lake.z;
      const u = dx * lakeCos + dz * lakeSin;
      const v = -dx * lakeSin + dz * lakeCos;
      const e = Math.hypot(u / 850, v / 330);
      h = lerp(h, h * 0.35, smoothstep(3.0, 1.2, e));
      h = lerp(h, -14, smoothstep(1.6, 0.9, e));

      // Village: a levelled shelf.
      const dv = Math.hypot(x - village.x, z - village.z);
      h = lerp(h, village.y, smoothstep(480, 200, dv));

      height[iz * NODES + ix] = h;
    }
  }

  const slope = new Float32Array(NODE_COUNT);
  const biome = new Uint8Array(NODE_COUNT);
  for (let iz = 0; iz < NODES; iz++) {
    for (let ix = 0; ix < NODES; ix++) {
      const i = iz * NODES + ix;
      const x = -HALF + ix * CELL;
      const z = -HALF + iz * CELL;
      const h = height[i];
      const hx = height[iz * NODES + Math.min(ix + 1, GRID)] - height[iz * NODES + Math.max(ix - 1, 0)];
      const hz = height[Math.min(iz + 1, GRID) * NODES + ix] - height[Math.max(iz - 1, 0) * NODES + ix];
      const s = Math.hypot(hx, hz) / (2 * CELL);
      slope[i] = s;
      const dv = Math.hypot(x - village.x, z - village.z);
      let b: number;
      if (h < WATER_LEVEL) b = WATER;
      else if (h < 3) b = SAND;
      else if (dv < village.radius + 40) b = VILLAGE;
      else if (s > 0.62 || h > 300) b = ROCK;
      else if (h > 6 && nForest.fbm(x * 0.0013, z * 0.0013, 4) + 0.17 - s * 0.3 > 0) b = FOREST;
      else b = GRASS;
      biome[i] = b;
    }
  }

  const world: World = {
    seed,
    height,
    slope,
    biome,
    lake,
    village,
    houses: [],
    fireStart: { x: 0, z: 0, node: 0 },
    wind: { x: 1, z: 0, speed: 7 },
    start: { x: 0, y: 300, z: 0, yaw: 0 },
  };

  // Wind: pick the direction that gives the fire the most continuous fuel on its way to the village.
  const FIRE_DISTANCE = 950;
  let bestScore = -1;
  let bestAngle = 0;
  const firstAngle = Math.floor(rand() * 24);
  for (let k = 0; k < 24; k++) {
    const ang = ((firstAngle + k) / 24) * TAU;
    const ux = Math.cos(ang);
    const uz = Math.sin(ang);
    let fuel = 0;
    let samples = 0;
    for (let d = 0; d <= FIRE_DISTANCE; d += CELL) {
      const b = biome[nearestNode(village.x + ux * d, village.z + uz * d)];
      if (b === FOREST) fuel += 1;
      else if (isBurnable(b)) fuel += 0.8;
      samples++;
    }
    const startBiome = biome[nearestNode(village.x + ux * FIRE_DISTANCE, village.z + uz * FIRE_DISTANCE)];
    const score = fuel / samples + (startBiome === FOREST ? 0.2 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestAngle = ang;
    }
  }
  world.wind.x = -Math.cos(bestAngle);
  world.wind.z = -Math.sin(bestAngle);

  // Fire starts in the nearest patch of forest to the upwind point.
  const fx = village.x + Math.cos(bestAngle) * FIRE_DISTANCE;
  const fz = village.z + Math.sin(bestAngle) * FIRE_DISTANCE;
  let fireNode = nearestNode(fx, fz);
  let bestD = Infinity;
  for (let dz = -10; dz <= 10; dz++) {
    for (let dx = -10; dx <= 10; dx++) {
      const n = nearestNode(fx + dx * CELL, fz + dz * CELL);
      if (biome[n] !== FOREST) continue;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        fireNode = n;
      }
    }
  }
  world.fireStart = { x: nodeX(fireNode), z: nodeZ(fireNode), node: fireNode };

  // Houses scattered on the village shelf, one per node, with a church in the middle.
  const taken = new Set<number>();
  const centre = nearestNode(village.x, village.z);
  taken.add(centre);
  world.houses.push({
    x: nodeX(centre),
    y: height[centre],
    z: nodeZ(centre),
    rot: rand() * TAU,
    node: centre,
    church: true,
  });
  for (let tries = 0; tries < 600 && world.houses.length < 14; tries++) {
    const r = 40 + Math.sqrt(rand()) * (village.radius - 40);
    const a = rand() * TAU;
    const n = nearestNode(village.x + Math.cos(a) * r, village.z + Math.sin(a) * r);
    if (biome[n] !== VILLAGE || taken.has(n)) continue;
    const x = nodeX(n);
    const z = nodeZ(n);
    if (world.houses.some((h) => Math.hypot(h.x - x, h.z - z) < 44)) continue;
    taken.add(n);
    world.houses.push({ x, y: height[n], z, rot: rand() * TAU, node: n, church: false });
  }

  // The aircraft starts over the lake, pointed at the fire, clear of the hills in between.
  const sx = lake.x;
  const sz = lake.z;
  let highest = 0;
  for (let t = 0; t <= 1; t += 0.02) {
    highest = Math.max(highest, heightAt(world, lerp(sx, world.fireStart.x, t), lerp(sz, world.fireStart.z, t)));
  }
  world.start = {
    x: sx,
    y: Math.max(220, highest + 110),
    z: sz,
    yaw: Math.atan2(world.fireStart.x - sx, world.fireStart.z - sz),
  };

  return world;
}
