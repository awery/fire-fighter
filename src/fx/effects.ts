import type * as THREE from 'three';
import type { Flyer } from '../aircraft/flyer.ts';
import type { FireSim } from '../sim/fire.ts';
import { FOREST, heightAt, nodeX, nodeZ, type World } from '../world/world.ts';
import { Particles } from './particles.ts';

/** Water falls with these settings; the aiming ring uses the same numbers to predict where it lands. */
export const WATER_FALL = { gravity: 9.81, drag: 0.5, dragY: 0.22 };
const LITRES_PER_PARTICLE = 18;

/** Flames, smoke, falling water and spray. */
export class Effects {
  /** Total litres that have reached the ground on flames or fuel. */
  litresOnTarget = 0;
  private readonly flames: Particles;
  private readonly smoke: Particles;
  private readonly water: Particles;
  private readonly world: World;
  private readonly fire: FireSim;
  private flameDebt = 0;
  private smokeDebt = 0;
  private dropDebt = 0;
  private readonly ground: (x: number, z: number) => number;

  constructor(scene: THREE.Scene, world: World, fire: FireSim) {
    this.world = world;
    this.fire = fire;
    this.ground = (x, z) => Math.max(heightAt(world, x, z), 0);
    this.flames = new Particles({
      max: 3500,
      additive: true,
      gravity: -3,
      drag: 0.4,
      dragY: 0.4,
      windPull: 0.6,
      fadeIn: 0.12,
      endTint: [1, 0.35, 0.2],
      fog: false,
      renderOrder: 5,
    });
    this.smoke = new Particles({
      max: 1400,
      additive: false,
      gravity: -0.6,
      drag: 0.1,
      dragY: 0.12,
      windPull: 0.35,
      fadeIn: 0.12,
      endTint: [1.9, 1.9, 1.9],
      fog: true,
      renderOrder: 4,
    });
    this.water = new Particles({
      max: 1600,
      additive: false,
      gravity: WATER_FALL.gravity,
      drag: WATER_FALL.drag,
      dragY: WATER_FALL.dragY,
      windPull: 0,
      fadeIn: 0.04,
      endTint: [1, 1, 1],
      fog: true,
      renderOrder: 6,
    });
    scene.add(this.smoke.mesh, this.flames.mesh, this.water.mesh);
  }

  update(dt: number, craft: Flyer | null): void {
    const { fire, world } = this;
    const wx = world.wind.x * world.wind.speed;
    const wz = world.wind.z * world.wind.speed;
    const burning = fire.burnCount;

    if (burning > 0) {
      // Flames: sample burning nodes at random, so the cost stays flat however big the fire gets.
      this.flameDebt += Math.min(burning * 7, 2400) * dt;
      const big = Math.min(1.6, 1 + burning / 600);
      while (this.flameDebt >= 1) {
        this.flameDebt -= 1;
        const n = fire.burning[(Math.random() * burning) | 0];
        const heat = fire.heat[n];
        if (Math.random() > 0.25 + heat * 0.75) continue;
        const x = nodeX(n) + (Math.random() - 0.5) * 22;
        const z = nodeZ(n) + (Math.random() - 0.5) * 22;
        const tall = world.biome[n] === FOREST ? 12 : 3;
        const y = heightAt(world, x, z) + Math.random() * tall;
        if (Math.random() < 0.22) {
          // Low, slow glow that reads as a bed of embers.
          this.flames.spawn(x, y + 2, z, 0, 1, 0, 1.4 + Math.random(), 30 * big, 22, 1, 0.3, 0.05, 0.3 * heat);
        } else {
          const up = 7 + Math.random() * 9;
          const s = (9 + Math.random() * 9) * big * (0.6 + 0.4 * heat);
          this.flames.spawn(x, y, z, wx * 0.3, up, wz * 0.3, 0.55 + Math.random() * 0.7, s, s * 0.3, 1, 0.55 + Math.random() * 0.2, 0.12, 0.85);
        }
      }

      // Fewer, denser puffs: the plume looks as thick, with far less overlap to draw.
      this.smokeDebt += Math.min(burning * 1.2, 65) * dt;
      const plume = 1 + Math.min(burning, 500) / 250;
      while (this.smokeDebt >= 1) {
        this.smokeDebt -= 1;
        const n = fire.burning[(Math.random() * burning) | 0];
        const x = nodeX(n) + (Math.random() - 0.5) * 24;
        const z = nodeZ(n) + (Math.random() - 0.5) * 24;
        const y = heightAt(world, x, z) + 10 + Math.random() * 14;
        const grey = 0.09 + Math.random() * 0.1;
        this.smoke.spawn(
          x,
          y,
          z,
          wx * 0.4,
          11 + Math.random() * 8,
          wz * 0.4,
          12 + Math.random() * 6,
          30,
          (85 + Math.random() * 60) * plume,
          grey * 1.08,
          grey,
          grey * 0.94,
          0.9,
        );
      }
    }

    if (craft) this.emitFromCraft(dt, craft);

    this.flames.update(dt, wx, wz);
    this.smoke.update(dt, wx, wz);
    this.water.update(dt, 0, 0, this.ground, (i) => this.waterLanded(i));
  }

  private emitFromCraft(dt: number, craft: Flyer): void {
    const v = craft.vel;
    const hSpeed = Math.hypot(v.x, v.z);
    // Direction of travel, or where the nose points when hovering.
    const f = craft.forward;
    const flat = Math.hypot(f.x, f.z) || 1;
    const dx = hSpeed > 3 ? v.x / hSpeed : f.x / flat;
    const dz = hSpeed > 3 ? v.z / hSpeed : f.z / flat;

    if (craft.released > 0) {
      const from = craft.dropPoint;
      this.dropDebt += craft.released;
      while (this.dropDebt >= LITRES_PER_PARTICLE) {
        this.dropDebt -= LITRES_PER_PARTICLE;
        const back = Math.random() * hSpeed * dt;
        // The load fans out sideways as it falls: a higher drop wets a wider, thinner strip.
        const side = (Math.random() - 0.5) * craft.dropSpread;
        const fore = hSpeed + (Math.random() - 0.5) * 8;
        this.water.spawn(
          from.x - dx * back + (Math.random() - 0.5) * 3,
          from.y,
          from.z - dz * back + (Math.random() - 0.5) * 3,
          dx * fore - dz * side,
          v.y - 4 + (Math.random() - 0.5) * 4,
          dz * fore + dx * side,
          20,
          3.5,
          26,
          0.82,
          0.9,
          0.97,
          0.95,
          LITRES_PER_PARTICLE,
        );
      }
    }

    if (craft.kind === 'plane' && craft.onWater && hSpeed > 14) {
      // Spray thrown up behind the hull while skimming.
      const n = Math.floor((craft.scooping ? 130 : 60) * dt + Math.random());
      for (let k = 0; k < n; k++) {
        const side = (Math.random() - 0.5) * 2;
        this.water.spawn(
          craft.pos.x - dx * (2 + Math.random() * 6) - dz * side * 1.5,
          0.5,
          craft.pos.z - dz * (2 + Math.random() * 6) + dx * side * 1.5,
          dx * hSpeed * 0.55 - dz * side * 9,
          5 + Math.random() * 9,
          dz * hSpeed * 0.55 + dx * side * 9,
          0.9 + Math.random() * 0.7,
          2,
          6.5,
          0.92,
          0.96,
          1,
          0.5,
          0,
        );
      }
    }

    if (craft.kind === 'heli' && craft.clearance < 30 && heightAt(this.world, craft.pos.x, craft.pos.z) < 0) {
      // Rotor wash: a ring of spray blown outward across the water, stronger the lower the helicopter is.
      const n = Math.floor(90 * (1 - craft.clearance / 30) * dt + Math.random());
      for (let k = 0; k < n; k++) {
        const a = Math.random() * Math.PI * 2;
        const r = 7 + Math.random() * 8;
        const out = 8 + Math.random() * 8;
        this.water.spawn(
          craft.pos.x + Math.cos(a) * r,
          0.4,
          craft.pos.z + Math.sin(a) * r,
          Math.cos(a) * out + v.x * 0.5,
          2 + Math.random() * 4,
          Math.sin(a) * out + v.z * 0.5,
          0.8 + Math.random() * 0.6,
          2,
          6,
          0.92,
          0.96,
          1,
          0.4,
          0,
        );
      }
    }
  }

  private waterLanded(i: number): void {
    const w = this.water;
    const litres = w.payload[i];
    if (litres <= 0) return;
    // Water dropped from high up thins out before it reaches the ground.
    const kept = Math.min(1, Math.max(0.45, 1 - 0.07 * Math.max(0, w.age[i] - 3)));
    const x = w.px[i];
    const z = w.pz[i];
    if (heightAt(this.world, x, z) < 0) return;
    this.litresOnTarget += litres * kept;
    if (this.fire.applyWater(x, z, litres * kept) && Math.random() < 0.5) {
      const y = w.py[i] + 4;
      const wind = this.world.wind;
      this.smoke.spawn(x, y, z, wind.x * 3, 7 + Math.random() * 5, wind.z * 3, 3 + Math.random() * 2, 14, 46, 0.85, 0.85, 0.85, 0.45);
    }
  }

  /** How thick the smoke is around a point, 0 (clear air) to 1. */
  smokeAt(p: THREE.Vector3): number {
    return 1 - Math.exp(-0.6 * this.smoke.densityAt(p.x, p.y, p.z));
  }

  explode(pos: THREE.Vector3): void {
    for (let k = 0; k < 160; k++) {
      const a = Math.random() * Math.PI * 2;
      const sp = Math.random() * 26;
      this.flames.spawn(pos.x, pos.y + 2, pos.z, Math.cos(a) * sp, Math.random() * 30, Math.sin(a) * sp, 0.8 + Math.random() * 1.4, 10 + Math.random() * 16, 4, 1, 0.6, 0.15, 0.9);
    }
    for (let k = 0; k < 60; k++) {
      const a = Math.random() * Math.PI * 2;
      const sp = Math.random() * 12;
      this.smoke.spawn(pos.x, pos.y + 4, pos.z, Math.cos(a) * sp, 6 + Math.random() * 14, Math.sin(a) * sp, 5 + Math.random() * 5, 12, 60, 0.07, 0.07, 0.07, 0.7);
    }
  }
}
