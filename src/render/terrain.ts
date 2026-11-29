import * as THREE from 'three';
import { clamp, lerp, mulberry32 } from '../core/math.ts';
import { BURNING, type FireSim } from '../sim/fire.ts';
import { CELL, FOREST, GRASS, GRID, HALF, NODES, NODE_COUNT, ROCK, SAND, VILLAGE, WATER, type World } from '../world/world.ts';

const CHAR = [0.03, 0.026, 0.024];
const EMBER = [1.0, 0.24, 0.02];

/** Ground colour of every node before any fire, as linear RGB triples. */
export function computeBaseColors(world: World): Float32Array {
  const rand = mulberry32(world.seed * 31 + 5);
  const out = new Float32Array(NODE_COUNT * 3);
  const c = new THREE.Color();
  const sand = new THREE.Color(0xd9c58c);
  const deep = new THREE.Color(0x12485c);
  const grass = new THREE.Color(0x93a552);
  const dryGrass = new THREE.Color(0xb7a85c);
  const forest = new THREE.Color(0x3a5f2c);
  const rock = new THREE.Color(0x8d8578);
  const village = new THREE.Color(0xa3ad62);
  for (let i = 0; i < NODE_COUNT; i++) {
    const h = world.height[i];
    switch (world.biome[i]) {
      case WATER:
        c.copy(sand).lerp(deep, clamp(-h / 12, 0, 1));
        break;
      case SAND:
        c.copy(sand);
        break;
      case GRASS:
        c.copy(grass).lerp(dryGrass, rand());
        break;
      case FOREST:
        c.copy(forest);
        break;
      case ROCK:
        c.copy(rock).lerp(grass, clamp(1 - world.slope[i] / 0.62, 0, 0.5));
        break;
      case VILLAGE:
        c.copy(village);
        break;
    }
    const shade = 0.92 + rand() * 0.16;
    out[i * 3] = c.r * shade;
    out[i * 3 + 1] = c.g * shade;
    out[i * 3 + 2] = c.b * shade;
  }
  return out;
}

/** Colour of a node given its fire state: scorched, glowing, or darkened by water. */
export function tintNode(out: Float32Array | number[], o: number, node: number, base: Float32Array, fire: FireSim): void {
  let r = base[node * 3];
  let g = base[node * 3 + 1];
  let b = base[node * 3 + 2];
  const char = Math.min(1, fire.charAt(node) * 1.4);
  if (char > 0) {
    r = lerp(r, CHAR[0], char);
    g = lerp(g, CHAR[1], char);
    b = lerp(b, CHAR[2], char);
  }
  if (fire.state[node] === BURNING) {
    const glow = 0.35 + 0.65 * fire.heat[node];
    r = lerp(r, EMBER[0], glow);
    g = lerp(g, EMBER[1], glow);
    b = lerp(b, EMBER[2], glow);
  } else {
    const wet = Math.min(1, fire.wet[node] / 0.5) * 0.6;
    if (wet > 0) {
      r = lerp(r, r * 0.42, wet);
      g = lerp(g, g * 0.5 + 0.01, wet);
      b = lerp(b, b * 0.62 + 0.05, wet);
    }
  }
  out[o] = r;
  out[o + 1] = g;
  out[o + 2] = b;
}

export class TerrainView {
  readonly mesh: THREE.Mesh;
  private readonly colors: THREE.BufferAttribute;
  private readonly base: Float32Array;

  constructor(world: World, base: Float32Array) {
    this.base = base;
    const positions = new Float32Array(NODE_COUNT * 3);
    for (let iz = 0; iz < NODES; iz++) {
      for (let ix = 0; ix < NODES; ix++) {
        const i = iz * NODES + ix;
        positions[i * 3] = -HALF + ix * CELL;
        positions[i * 3 + 1] = world.height[i];
        positions[i * 3 + 2] = -HALF + iz * CELL;
      }
    }
    const index = new Uint32Array(GRID * GRID * 6);
    let k = 0;
    for (let iz = 0; iz < GRID; iz++) {
      for (let ix = 0; ix < GRID; ix++) {
        const a = iz * NODES + ix;
        const b = a + 1;
        const c = a + NODES;
        const d = c + 1;
        index[k++] = a;
        index[k++] = c;
        index[k++] = b;
        index[k++] = b;
        index[k++] = c;
        index[k++] = d;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.colors = new THREE.BufferAttribute(new Float32Array(base), 3);
    this.colors.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('color', this.colors);
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    this.mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
    this.mesh.receiveShadow = true;
  }

  refresh(nodes: number[], fire: FireSim): void {
    if (nodes.length === 0) return;
    const arr = this.colors.array as Float32Array;
    for (const n of nodes) tintNode(arr, n * 3, n, this.base, fire);
    this.colors.needsUpdate = true;
  }
}
