import * as THREE from 'three';
import { clamp, damp, smoothstep } from '../core/math.ts';
import type { Controls } from '../input.ts';
import { FOREST, SCOOP_DEPTH, heightAt, nearestNode, type World } from '../world/world.ts';
import type { Flyer } from './flyer.ts';

const G = 9.81;
/** Distance from the helicopter's reference point down to the bottom of the skids. */
const SKIDS = 2.1;
/** Cable length from the helicopter to the middle of the bucket. */
const LINE = 13;
const BUCKET_HALF = 1.2;
/** Where the bucket's suspension lines meet the cable, measured up from the middle of the bucket. */
const BUCKET_APEX = 3.5;
/** The furthest the bucket can swing out sideways, in metres (about 45 degrees). */
const MAX_SWING = 9.2;
/**
 * How far the airflow pushes the bucket back. An empty bucket is light, so it trails
 * about 35 degrees behind at full speed; a full one hangs within 10 degrees of straight down.
 */
const TRAIL = 0.0012;
const TRAIL_EMPTY_WEIGHT = 0.32;
const MAX_TILT = 0.45;
const MAX_BANK = 0.42;
const CLIMB = 9; // m/s
const DESCEND = 11;
const FILL_RATE = 700; // litres per second
const DROP_RATE = 1000;
/** The bucket only fills when the helicopter is slower than this, in m/s. */
const FILL_MAX_SPEED = 10;
/** Air drag: tops out around 180 km/h empty and 135 km/h with a full bucket. */
const DRAG = 0.035;
const DRAG_SQUARED = 0.0012;
const LOAD_DRAG = 0.6;
/** Height of the forest canopy above the ground. */
const TREE_TOPS = 9;
const AREA_RADIUS = 5000;
const CEILING = 1400;

/**
 * Helicopter with a water bucket slung underneath, arcade handling: tilt to move,
 * it brakes to a hover and holds its height when the controls are released.
 */
export class Helicopter implements Flyer {
  readonly kind = 'heli';
  readonly group = new THREE.Group();
  readonly solid = new THREE.Group();
  readonly pos = new THREE.Vector3();
  readonly forward = new THREE.Vector3(0, 0, 1);
  readonly vel = new THREE.Vector3();
  readonly dropPoint = new THREE.Vector3();
  readonly dropSpread = 16;
  readonly belly = SKIDS;
  yaw = 0;
  pitch = 0;
  roll = 0;
  speed = 0;
  throttle = 0.55;
  water = 4000;
  readonly capacity = 4000;
  vspeed = 0;
  clearance = 100;
  readonly onWater = false;
  scooping = false;
  readonly stalled = false;
  outOfArea = false;
  crashed = false;
  crashReason = '';
  released = 0;
  fillNote = '';
  /** Resting on its skids. */
  landed = false;

  private yawVel = 0;
  /** Ground height below the bucket. */
  private groundUnderBucket = 0;
  /** Sideways offset of the bucket from straight below, and how fast it is swinging. */
  private readonly swing = new THREE.Vector2();
  private readonly swingVel = new THREE.Vector2();
  private readonly rotor = new THREE.Group();
  private readonly tailRotor = new THREE.Group();
  private readonly cable: THREE.Mesh;
  private readonly bucket = new THREE.Group();
  /** Surface of the water in the bucket; sinks as it empties. */
  private readonly waterSurface: THREE.Mesh;
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly tmp = new THREE.Vector3();

  constructor() {
    this.buildBody();
    // Open-topped bucket hanging from four lines that meet at the cable.
    const orange = new THREE.MeshLambertMaterial({ color: 0xf07a1c, flatShading: true, side: THREE.DoubleSide });
    const rope = new THREE.MeshLambertMaterial({ color: 0x22262a });
    const shell = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 0.95, BUCKET_HALF * 2, 12, 1, true), orange);
    shell.castShadow = true;
    const base = new THREE.Mesh(new THREE.CircleGeometry(0.95, 12).rotateX(Math.PI / 2), orange);
    base.position.y = -BUCKET_HALF;
    this.waterSurface = new THREE.Mesh(
      new THREE.CircleGeometry(1, 12).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x4d9fd6 }),
    );
    this.bucket.add(shell, base, this.waterSurface);
    const apex = new THREE.Vector3(0, BUCKET_APEX, 0);
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + (i * Math.PI) / 2;
      const rim = new THREE.Vector3(Math.cos(a) * 1.3, BUCKET_HALF, Math.sin(a) * 1.3);
      const line = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, rim.distanceTo(apex), 4), rope);
      line.position.copy(rim).lerp(apex, 0.5);
      line.quaternion.setFromUnitVectors(this.up, apex.clone().sub(rim).normalize());
      this.bucket.add(line);
    }
    this.cable = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1, 5), rope);
    this.group.add(this.solid, this.cable, this.bucket);
  }

  place(x: number, y: number, z: number, yaw: number): void {
    this.pos.set(x, y, z);
    this.yaw = yaw;
    this.pitch = 0;
    this.roll = 0;
    this.forward.set(Math.sin(yaw), 0, Math.cos(yaw));
    this.vel.copy(this.forward).multiplyScalar(25);
    this.speed = 25;
    this.swing.set(0, 0);
    this.swingVel.set(0, 0);
    this.syncModel(0, 0, false);
  }

  update(dt: number, c: Controls, world: World): void {
    this.released = 0;
    this.scooping = false;
    this.fillNote = '';
    if (this.crashed) return;

    const load = this.water / this.capacity;
    const vel = this.vel;

    // Attitude follows the stick; a loaded helicopter answers more slowly.
    const response = 3.5 * (1 - 0.25 * load);
    this.pitch = damp(this.pitch, c.pitch * MAX_TILT, response, dt);
    this.roll = damp(this.roll, c.roll * MAX_BANK, response, dt);

    // Velocity split into along-the-nose and sideways parts.
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = -fz;
    const rz = fx;
    const along = vel.x * fx + vel.z * fz;
    const across = vel.x * rx + vel.z * rz;
    const hSpeed = Math.hypot(vel.x, vel.z);
    // 0 in the hover, 1 in forward flight. In forward flight a bank turns the helicopter
    // like an aeroplane and the nose leads; in the hover a bank just slides it sideways.
    const flying = smoothstep(4, 18, along);

    this.yawVel = damp(this.yawVel, c.yaw * 1.1, 5, dt);
    const bankTurn = (flying * 2.6 * G * Math.tan(this.roll)) / Math.max(along, 12);
    this.yaw -= (this.yawVel + bankTurn) * dt;

    const thrustAlong = -G * Math.tan(this.pitch); // nose down pulls it forward
    const thrustAcross = G * Math.tan(this.roll) * 0.8 * (1 - 0.7 * flying) - across * (0.3 + 1.6 * flying);
    let drag = (DRAG + DRAG_SQUARED * hSpeed) * (1 + LOAD_DRAG * load);
    if (c.pitch === 0 && c.roll === 0) drag += 0.45; // hands off: brake to a hover
    let ax = fx * thrustAlong + rx * thrustAcross - vel.x * drag;
    let az = fz * thrustAlong + rz * thrustAcross - vel.z * drag;

    // Keep the helicopter inside the mission area.
    const dist = Math.hypot(this.pos.x, this.pos.z);
    this.outOfArea = dist > AREA_RADIUS - 600;
    if (dist > AREA_RADIUS) {
      ax -= (this.pos.x / dist) * 8;
      az -= (this.pos.z / dist) * 8;
    }

    // Climb and descent. Height holds when the keys are released, and the descent slows
    // to a stop just above water and treetops, and to a gentle touchdown on open ground.
    const ground = heightAt(world, this.pos.x, this.pos.z);
    const overTrees = ground > 0 && world.biome[nearestNode(this.pos.x, this.pos.z)] === FOREST;
    let climb = c.throttle > 0 ? c.throttle * CLIMB * (1 - 0.3 * load) : c.throttle * DESCEND;
    if (this.pos.y > CEILING) climb = Math.min(climb, 0);
    if (climb < 0) {
      const room = this.clearance - (ground < 0 ? 4 : overTrees ? TREE_TOPS + 3 : 0);
      const gentlest = ground < 0 || overTrees ? 0 : 1.5;
      climb = Math.max(climb, -(gentlest + Math.max(room, 0) * 0.65));
    }
    vel.y = damp(vel.y, climb, 2.2, dt);

    vel.x += ax * dt;
    vel.z += az * dt;
    this.pos.addScaledVector(vel, dt);
    this.forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.speed = Math.hypot(vel.x, vel.z);
    this.vspeed = vel.y;
    // Shown on the power dial: hovering takes a bit over half, more when loaded, climbing or fast.
    const power = 0.55 + 0.15 * load + 0.3 * (vel.y / CLIMB) + 0.1 * (this.speed / 50);
    this.throttle = damp(this.throttle, clamp(power, 0.05, 1), 4, dt);

    this.resolveSurface(dt, world);
    if (this.crashed) return;

    // The bucket hangs on its cable: it swings against the helicopter's acceleration and trails
    // behind at speed, far more when it is empty and light than when it is full.
    const k = G / LINE;
    const trail = (TRAIL * this.speed) / (TRAIL_EMPTY_WEIGHT + this.water / this.capacity);
    this.swingVel.x += (-k * this.swing.x - ax * 0.8 - vel.x * trail - 1.4 * this.swingVel.x) * dt;
    this.swingVel.y += (-k * this.swing.y - az * 0.8 - vel.z * trail - 1.4 * this.swingVel.y) * dt;
    this.swing.addScaledVector(this.swingVel, dt);
    this.swing.clampLength(0, MAX_SWING);
    const hang = Math.sqrt(LINE * LINE - this.swing.lengthSq());

    // Refill: hover with the bucket under water.
    this.groundUnderBucket = heightAt(world, this.pos.x + this.swing.x, this.pos.z + this.swing.y);
    const deep = this.groundUnderBucket < SCOOP_DEPTH;
    const dipped = deep && this.pos.y - hang - BUCKET_HALF < -0.5;
    if (deep && this.water < this.capacity) {
      if (dipped && this.speed < FILL_MAX_SPEED) {
        this.scooping = true;
        this.water = Math.min(this.capacity, this.water + FILL_RATE * dt);
      } else if (dipped) {
        this.fillNote = 'SLOW DOWN';
      } else if (this.clearance < 45 && this.speed < FILL_MAX_SPEED * 2) {
        this.fillNote = 'LOWER';
      }
    }
    if (dipped) {
      // A bucket dragged through the water is a sea anchor.
      const slow = Math.exp(-0.9 * dt);
      vel.x *= slow;
      vel.z *= slow;
    }

    // Release water. The helicopter rises a little as the weight comes off.
    if (c.drop && this.water > 0 && !this.scooping) {
      this.released = Math.min(this.water, DROP_RATE * dt);
      this.water -= this.released;
      vel.y += 1.5 * dt;
    }

    this.syncModel(dt, hang, deep);
  }

  private resolveSurface(dt: number, world: World): void {
    const ground = heightAt(world, this.pos.x, this.pos.z);
    const skids = this.pos.y - SKIDS;
    this.landed = false;
    if (ground < 0) {
      this.clearance = skids;
      if (skids < 0.4) this.crash('Ditched in the water');
      return;
    }
    this.clearance = skids - ground;
    if (world.biome[nearestNode(this.pos.x, this.pos.z)] === FOREST) {
      if (skids < ground + TREE_TOPS) this.crash('Hit the trees');
      return;
    }
    if (skids > ground) return;
    if (this.speed > 8 || this.vel.y < -5) {
      this.crash('Hit the ground');
      return;
    }
    // A gentle touchdown: sit on the skids.
    this.landed = true;
    this.pos.y = ground + SKIDS;
    this.vel.y = Math.max(this.vel.y, 0);
    const grip = Math.exp(-4 * dt);
    this.vel.x *= grip;
    this.vel.z *= grip;
  }

  private crash(reason: string): void {
    this.crashed = true;
    this.crashReason = reason;
    this.group.visible = false;
  }

  private syncModel(dt: number, hang: number, deep: boolean): void {
    this.solid.position.copy(this.pos);
    this.solid.rotation.set(-this.pitch, this.yaw, this.roll, 'YXZ');
    this.rotor.rotation.y += 34 * dt;
    this.tailRotor.rotation.x += 60 * dt;

    // Bucket: straight down from the hook plus the swing, resting on whatever is underneath.
    const hookY = this.pos.y - 1.6;
    const b = this.bucket.position;
    b.set(this.pos.x + this.swing.x, this.pos.y - (hang || LINE), this.pos.z + this.swing.y);
    const floor = deep ? -1.6 : Math.max(this.groundUnderBucket, 0) + 1.3;
    if (b.y < floor) {
      if (!deep) {
        // On the ground with the cable slack, it tips over beside the helicopter instead of sitting under the cabin.
        const aside = Math.min((floor - b.y) * 0.5, 3.8);
        b.x -= Math.cos(this.yaw) * aside;
        b.z += Math.sin(this.yaw) * aside;
      }
      b.y = floor;
    }
    this.dropPoint.copy(b);

    // The bucket lines up with the cable, so it tilts as it swings and trails.
    this.tmp.set(this.pos.x - b.x, hookY - b.y, this.pos.z - b.z);
    const reach = this.tmp.length();
    this.tmp.divideScalar(reach || 1);
    this.bucket.quaternion.setFromUnitVectors(this.up, this.tmp);
    this.cable.quaternion.copy(this.bucket.quaternion);
    const length = Math.max(reach - BUCKET_APEX, 0.01);
    this.cable.scale.set(1, length, 1);
    this.cable.position.set(this.pos.x, hookY, this.pos.z).addScaledVector(this.tmp, -length / 2);

    const load = this.water / this.capacity;
    const level = -BUCKET_HALF + 0.1 + 2.1 * load;
    this.waterSurface.visible = load > 0 && this.tmp.y > 0.6; // not when tipped over on the ground
    this.waterSurface.position.y = level;
    this.waterSurface.scale.setScalar(0.95 + (0.35 * (level + BUCKET_HALF)) / (BUCKET_HALF * 2) - 0.02);
  }

  /** Nose points along +Z. Dimensions are in metres. */
  private buildBody(): void {
    const red = new THREE.MeshLambertMaterial({ color: 0xc4261d, flatShading: true });
    const white = new THREE.MeshLambertMaterial({ color: 0xeeece4, flatShading: true });
    const dark = new THREE.MeshLambertMaterial({ color: 0x1d2630, flatShading: true });
    const grey = new THREE.MeshLambertMaterial({ color: 0x6f767c, flatShading: true });
    const disc = new THREE.MeshBasicMaterial({
      color: 0xcfd6dc,
      transparent: true,
      opacity: 0.13,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = this.solid) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      parent.add(m);
      return m;
    };
    const along = (geo: THREE.BufferGeometry) => geo.rotateX(Math.PI / 2); // cylinder axis -> Z

    // Cabin, glazed nose, engine cowling.
    add(new THREE.BoxGeometry(2.5, 2.3, 5), red, 0, 0, 0.4);
    add(new THREE.BoxGeometry(2.52, 0.5, 5.02), white, 0, -0.35, 0.4);
    add(new THREE.SphereGeometry(1.25, 10, 8), red, 0, -0.1, 2.9).scale.set(1, 0.92, 1.25);
    add(new THREE.BoxGeometry(2.2, 1.05, 1.5), dark, 0, 0.5, 3.0);
    add(new THREE.BoxGeometry(1.7, 0.8, 3.4), white, 0, 1.5, -0.3);

    // Tail boom, fin and tail rotor.
    add(along(new THREE.CylinderGeometry(0.5, 0.24, 6.6, 8)), red, 0, 0.6, -5.3);
    add(new THREE.BoxGeometry(0.25, 2.6, 1.3), white, 0, 1.5, -8.4);
    add(new THREE.BoxGeometry(2.6, 0.14, 0.9), red, 0, 0.75, -7.2);
    this.tailRotor.position.set(0.3, 1.9, -8.5);
    add(new THREE.BoxGeometry(0.08, 2.7, 0.24), dark, 0, 0, 0, this.tailRotor);
    add(new THREE.BoxGeometry(0.08, 0.24, 2.7), dark, 0, 0, 0, this.tailRotor);
    this.solid.add(this.tailRotor);

    // Main rotor: mast, four blades and a faint disc.
    add(new THREE.CylinderGeometry(0.16, 0.16, 0.8, 6), grey, 0, 2.2, 0);
    this.rotor.position.set(0, 2.65, 0);
    add(new THREE.BoxGeometry(14, 0.08, 0.42), dark, 0, 0, 0, this.rotor);
    add(new THREE.BoxGeometry(0.42, 0.08, 14), dark, 0, 0, 0, this.rotor);
    add(new THREE.CircleGeometry(7, 28).rotateX(-Math.PI / 2), disc, 0, 0.02, 0, this.rotor).castShadow = false;
    this.solid.add(this.rotor);

    // Skids.
    for (const side of [-1, 1]) {
      add(along(new THREE.CylinderGeometry(0.1, 0.1, 5.2, 6)), grey, side * 1.35, -SKIDS + 0.1, 0.5);
      add(new THREE.BoxGeometry(0.12, 1, 0.12), grey, side * 1.3, -1.55, 1.9);
      add(new THREE.BoxGeometry(0.12, 1, 0.12), grey, side * 1.3, -1.55, -0.9);
    }
  }
}
