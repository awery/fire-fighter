import * as THREE from 'three';
import { angleDelta, clamp, damp } from '../core/math.ts';
import type { Controls } from '../input.ts';
import { FOREST, SCOOP_DEPTH, heightAt, nearestNode, type World } from '../world/world.ts';
import type { Flyer } from './flyer.ts';

const G = 9.81;
/** Distance from the aircraft's reference point down to the bottom of the hull. */
export const HULL = 2.3;
/** Stall speed in m/s with empty tanks, and with full ones. */
export const STALL_SPEED = 34;
export const STALL_SPEED_FULL = 38;
/**
 * How much a full load of water (6 tonnes) weighs the aircraft down, as fractions lost
 * with full tanks. Everything scales with how full the tanks are.
 */
const LOADED = {
  rollRate: 0.25,
  pitchRate: 0.22,
  /** Controls also take longer to bite. */
  response: 0.28,
  turnRate: 0.18,
  thrust: 0.3,
  /** Top speed lost at full throttle, m/s. */
  topSpeed: 8,
};
/** Nose-up rotation while the load is leaving, in rad/s: lighter aircraft, same lift. */
const RELEASE_PITCH_UP = 0.075;
const MAX_ROLL = 1.05;
const MAX_PITCH = 0.8;
/** Banking turns the aircraft this much harder than real physics would. */
const TURN_GAIN = 1.8;
const SCOOP_RATE = 900; // litres per second
const DROP_RATE = 2600; // litres per second
const AREA_RADIUS = 5000;
const CEILING = 1400;

/**
 * Amphibious water bomber with arcade handling: bank to turn, the nose and wings
 * ease back to level when the controls are released.
 */
export class Aircraft implements Flyer {
  readonly kind = 'plane';
  readonly group = new THREE.Group();
  readonly solid = this.group;
  readonly pos = new THREE.Vector3();
  readonly forward = new THREE.Vector3(0, 0, 1);
  readonly vel = new THREE.Vector3();
  readonly dropPoint = new THREE.Vector3();
  readonly dropSpread = 20;
  readonly belly = HULL;
  readonly fillNote = '';
  yaw = 0;
  pitch = 0;
  roll = 0;
  speed = 62;
  throttle = 0.6;
  water = 6000;
  readonly capacity = 6000;
  /** Vertical speed in m/s. */
  vspeed = 0;
  /** Height of the hull above the ground or water surface. */
  clearance = 100;
  onWater = false;
  scooping = false;
  stalled = false;
  outOfArea = false;
  crashed = false;
  crashReason = '';
  /** Litres let go this frame. */
  released = 0;
  /** Set for one frame when the hull first touches the water. */
  touchdown = false;

  private pitchVel = 0;
  private rollVel = 0;
  private readonly props: THREE.Object3D[] = [];

  constructor() {
    this.buildModel();
  }

  /** Speed below which the aircraft stops flying. Rises with the weight of water aboard. */
  get stallSpeed(): number {
    return STALL_SPEED + (STALL_SPEED_FULL - STALL_SPEED) * (this.water / this.capacity);
  }

  place(x: number, y: number, z: number, yaw: number): void {
    this.pos.set(x, y, z);
    this.yaw = yaw;
    this.pitch = 0;
    this.roll = 0;
    this.forward.set(Math.sin(yaw), 0, Math.cos(yaw));
    this.vel.copy(this.forward).multiplyScalar(this.speed);
    this.dropPoint.copy(this.pos);
    this.syncModel(0);
  }

  update(dt: number, c: Controls, world: World): void {
    this.released = 0;
    this.touchdown = false;
    if (this.crashed) return;

    this.throttle = clamp(this.throttle + c.throttle * 0.55 * dt, 0, 1);

    // Controls lose bite as the aircraft slows down, and a loaded aircraft is slower to respond.
    const load = this.water / this.capacity;
    const authority = clamp((this.speed - 16) / 24, 0.2, 1);
    const response = 1 - LOADED.response * load;
    const rollTarget = c.roll !== 0 ? c.roll * 1.25 * authority * (1 - LOADED.rollRate * load) : -this.roll * 1.1;
    this.rollVel = damp(this.rollVel, rollTarget, 7 * response, dt);
    const pitchTarget = c.pitch !== 0 ? c.pitch * 0.5 * authority * (1 - LOADED.pitchRate * load) : -this.pitch * 0.22;
    this.pitchVel = damp(this.pitchVel, pitchTarget, 6 * response, dt);

    const q = this.pitchVel;
    const r = c.yaw * 0.32 * authority;
    const cr = Math.cos(this.roll);
    const sr = Math.sin(this.roll);
    const cp = Math.max(0.3, Math.cos(this.pitch));
    this.roll = clamp(this.roll + this.rollVel * dt, -MAX_ROLL, MAX_ROLL);
    this.pitch += (q * cr - r * sr) * dt;
    const bankTurn = (TURN_GAIN * (1 - LOADED.turnRate * load) * G * Math.tan(this.roll)) / Math.max(this.speed, 32);
    this.yaw -= (bankTurn + (q * sr + r * cr) / cp) * dt;

    // Keep the aircraft inside the mission area and under the ceiling.
    const dist = Math.hypot(this.pos.x, this.pos.z);
    this.outOfArea = dist > AREA_RADIUS - 600;
    if (dist > AREA_RADIUS) {
      const home = Math.atan2(-this.pos.x, -this.pos.z);
      this.yaw += clamp(angleDelta(this.yaw, home), -1, 1) * 0.6 * dt;
    }
    if (this.pos.y > CEILING && this.pitch > 0) this.pitch = damp(this.pitch, 0, 2, dt);
    this.pitch = clamp(this.pitch, -MAX_PITCH, MAX_PITCH);

    // Speed: thrust against drag, plus trading height for speed.
    const cruise = 28 + this.throttle * (68 - LOADED.topSpeed * load);
    let accel = (cruise - this.speed) * 0.24 * (1 - LOADED.thrust * load) - G * Math.sin(this.pitch);
    accel -= Math.abs(sr) * 2 * (this.speed / 60);
    if (this.onWater) accel -= Math.max(0, this.speed - 36) * 0.45 + 1.5;
    this.speed = Math.max(12, this.speed + accel * dt);

    // Stall: too slow to fly, the nose drops and the aircraft sinks.
    const stall = this.onWater ? 0 : clamp((this.stallSpeed - this.speed) / 9, 0, 1);
    this.stalled = stall > 0.05;
    if (stall > 0) this.pitch -= stall * 0.7 * dt;
    const sink = stall * 22;

    this.forward.set(
      Math.sin(this.yaw) * Math.cos(this.pitch),
      Math.sin(this.pitch),
      Math.cos(this.yaw) * Math.cos(this.pitch),
    );
    this.vel.copy(this.forward).multiplyScalar(this.speed);
    this.vel.y -= sink;
    this.pos.addScaledVector(this.vel, dt);
    this.vspeed = this.vel.y;

    this.resolveSurface(dt, world);

    // Release water.
    if (c.drop && this.water > 0 && !this.onWater && !this.crashed) {
      this.released = Math.min(this.water, DROP_RATE * dt);
      this.water -= this.released;
      // Shedding weight makes the aircraft balloon upward; hold the nose down to stay on the line.
      this.pitch += RELEASE_PITCH_UP * (this.released / (DROP_RATE * dt)) * dt;
    }

    this.dropPoint.set(this.pos.x, this.pos.y - 1.8, this.pos.z);
    this.syncModel(dt);
  }

  private resolveSurface(dt: number, world: World): void {
    const ground = heightAt(world, this.pos.x, this.pos.z);
    const deep = ground < SCOOP_DEPTH;
    let hullY = this.pos.y - HULL;
    this.scooping = false;

    if (deep) {
      this.clearance = hullY;
      // Close to the water the nose eases up, so a shallow descent settles onto the surface.
      if (hullY < 8 && this.pitch < 0) {
        this.pitch += -this.pitch * (1 - Math.max(hullY, 0) / 8) * 2.5 * dt;
      }
      if (hullY < 1.2 && hullY > 0.25 && this.pitch <= 0.02) this.pos.y -= 1.5 * dt;
      hullY = this.pos.y - HULL;
      if (hullY <= 0.25) {
        if (!this.onWater) {
          if (this.vspeed < -13 || this.pitch < -0.22 || Math.abs(this.roll) > 0.45) {
            this.crash('Hit the water too hard');
            return;
          }
          this.touchdown = true;
        }
        this.onWater = true;
        this.pos.y = Math.max(this.pos.y, HULL - 0.3);
        if (this.pitch < 0) this.pitch = damp(this.pitch, 0, 6, dt);
        this.roll = damp(this.roll, 0, 3, dt);
        if (this.speed > 22 && this.water < this.capacity) {
          this.scooping = true;
          this.water = Math.min(this.capacity, this.water + SCOOP_RATE * dt);
        }
      } else {
        this.onWater = false;
      }
      return;
    }

    this.onWater = false;
    const surface = Math.max(ground, 0);
    this.clearance = hullY - surface;
    const overTrees = ground > 0 && world.biome[nearestNode(this.pos.x, this.pos.z)] === FOREST;
    if (hullY < surface + (overTrees ? 4 : 0.6)) {
      this.crash(ground < 0 ? 'Ran aground in the shallows' : overTrees ? 'Hit the trees' : 'Hit the ground');
    }
  }

  private crash(reason: string): void {
    this.crashed = true;
    this.crashReason = reason;
    this.group.visible = false;
  }

  private syncModel(dt: number): void {
    this.group.position.copy(this.pos);
    this.group.rotation.set(-this.pitch, this.yaw, this.roll, 'YXZ');
    const spin = (18 + this.throttle * 30) * dt;
    for (const p of this.props) p.rotation.z += spin;
  }

  /** Nose points along +Z, the left wing along +X. Dimensions are in metres. */
  private buildModel(): void {
    const yellow = new THREE.MeshLambertMaterial({ color: 0xf0bd0f, flatShading: true });
    const red = new THREE.MeshLambertMaterial({ color: 0xc4261d, flatShading: true });
    const dark = new THREE.MeshLambertMaterial({ color: 0x1d2630, flatShading: true });
    const grey = new THREE.MeshLambertMaterial({ color: 0x8b9196, flatShading: true });
    const disc = new THREE.MeshBasicMaterial({ color: 0xcfd6dc, transparent: true, opacity: 0.16, depthWrite: false });
    const g = this.group;

    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = g) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      parent.add(m);
      return m;
    };
    const along = (geo: THREE.BufferGeometry) => geo.rotateX(Math.PI / 2); // cylinder axis -> Z

    // Fuselage: boat hull with a red keel, tapering up to the tail.
    add(along(new THREE.CylinderGeometry(1.35, 1.35, 11, 10)), yellow, 0, 0, 1).scale.set(1, 1.15, 1);
    add(new THREE.SphereGeometry(1.35, 10, 8), yellow, 0, 0, 6.5).scale.set(1, 1.15, 1.9);
    add(along(new THREE.CylinderGeometry(1.35, 0.45, 7.5, 10)), yellow, 0, 0.55, -8.2).scale.set(1, 1.05, 1);
    add(new THREE.BoxGeometry(2.3, 0.9, 12.5), red, 0, -1.25, 1.2);
    add(new THREE.BoxGeometry(1.5, 0.7, 2.2), red, 0, -1.05, 7.6);
    add(new THREE.BoxGeometry(2.1, 0.75, 1.9), dark, 0, 0.95, 7.2); // cockpit glazing

    // High wing with red tips, engines on top, floats underneath.
    add(new THREE.BoxGeometry(1.1, 1.3, 3), yellow, 0, 1.75, 0.6);
    add(new THREE.BoxGeometry(25, 0.38, 3.3), yellow, 0, 2.3, 0.6);
    for (const side of [-1, 1]) {
      add(new THREE.BoxGeometry(2.2, 0.4, 3.3), red, side * 13.4, 2.3, 0.6);
      add(along(new THREE.CylinderGeometry(0.72, 0.5, 4.2, 8)), yellow, side * 4.3, 3.05, 1.2);
      add(along(new THREE.CylinderGeometry(0.74, 0.74, 0.5, 8)), grey, side * 4.3, 3.05, 3.3);
      const prop = new THREE.Group();
      prop.position.set(side * 4.3, 3.05, 3.75);
      add(new THREE.BoxGeometry(4.3, 0.34, 0.1), dark, 0, 0, 0, prop);
      add(new THREE.BoxGeometry(0.34, 4.3, 0.1), dark, 0, 0, 0, prop);
      add(new THREE.CircleGeometry(2.2, 20), disc, 0, 0, 0.05, prop).castShadow = false;
      add(new THREE.ConeGeometry(0.34, 0.8, 8).rotateX(Math.PI / 2), grey, 0, 0, 0.35, prop);
      g.add(prop);
      this.props.push(prop);
      add(new THREE.BoxGeometry(0.22, 1.9, 0.6), yellow, side * 11.2, 1.25, 0.6);
      add(along(new THREE.CapsuleGeometry(0.42, 2.2, 3, 8)), red, side * 11.2, 0.15, 0.6);
    }

    // Tail: fin with the tailplane set part-way up.
    add(new THREE.BoxGeometry(0.32, 4.4, 2.7), yellow, 0, 3.1, -10.4);
    add(new THREE.BoxGeometry(0.34, 1.1, 2.7), red, 0, 5.3, -10.4);
    add(new THREE.BoxGeometry(9.5, 0.26, 2), yellow, 0, 3.7, -10.5);
  }
}
