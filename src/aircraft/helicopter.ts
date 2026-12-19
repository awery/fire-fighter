import * as THREE from 'three';
import { clamp, damp, smoothstep } from '../core/math.ts';
import type { Controls } from '../input.ts';
import { FOREST, SCOOP_DEPTH, heightAt, nearestNode, type World } from '../world/world.ts';
import type { Flyer } from './flyer.ts';
import { BUCKET, HeliModel, bucketRadius, buildBucket } from './heliModel.ts';

const G = 9.81;
/** Distance from the helicopter's reference point down to the bottom of the wheels. */
const WHEELS = 2.1;
/** Cable length from the helicopter to the middle of the bucket. */
const LINE = 13;
/** Litres the bucket holds: a third more than the water bomber's tanks, to make up for being slower. */
const CAPACITY = 8000;
/** How far to the side the bucket lies when it is set down on the ground, clear of the fuel pods and wheels. */
const TIPPED_ASIDE = 5.2;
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
const FILL_RATE = 1400; // litres per second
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
 * Tandem-rotor heavy-lift helicopter with a big water bucket slung underneath, arcade
 * handling: tilt to move, it brakes to a hover and holds its height when the controls are released.
 */
export class Helicopter implements Flyer {
  readonly kind = 'heli';
  readonly group = new THREE.Group();
  private readonly model = new HeliModel();
  private readonly airframe = this.model.root;
  readonly solids: THREE.Object3D[];
  readonly pos = new THREE.Vector3();
  readonly forward = new THREE.Vector3(0, 0, 1);
  readonly vel = new THREE.Vector3();
  readonly dropPoint = new THREE.Vector3();
  readonly dropSpread = 16;
  readonly belly = WHEELS;
  yaw = 0;
  pitch = 0;
  roll = 0;
  speed = 0;
  throttle = 0.55;
  water = CAPACITY;
  readonly capacity = CAPACITY;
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
  /** Resting on its wheels. */
  landed = false;

  private yawVel = 0;
  /** Ground height below the bucket. */
  private groundUnderBucket = 0;
  /** Sideways offset of the bucket from straight below, and how fast it is swinging. */
  private readonly swing = new THREE.Vector2();
  private readonly swingVel = new THREE.Vector2();
  /** How far the stick asks the helicopter to tilt, in radians: nose up, and to the right. */
  private wantPitch = 0;
  private wantRoll = 0;
  private readonly cable: THREE.Mesh;
  private readonly bucket: THREE.Group;
  /** Surface of the water in the bucket; sinks as it empties. */
  private readonly waterSurface: THREE.Mesh;
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly tmp = new THREE.Vector3();
  private showClock = 0;

  constructor() {
    const { bucket, water } = buildBucket();
    this.bucket = bucket;
    this.waterSurface = water;
    this.cable = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.08, 1, 5),
      new THREE.MeshLambertMaterial({ color: 0x22262c }),
    );
    this.group.add(this.airframe, this.cable, this.bucket);
    this.solids = [this.airframe, this.cable, this.bucket];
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

  show(dt: number): void {
    this.showClock += dt;
    const nod = 0.03 + Math.sin(this.showClock * 0.8) * 0.02;
    const sway = Math.sin(this.showClock * 0.55) * 0.03;
    this.airframe.rotation.set(nod, this.yaw, sway, 'YXZ');
    this.model.animate(dt, 0, 0);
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
    this.wantPitch = c.pitch * MAX_TILT;
    this.wantRoll = c.roll * MAX_BANK;
    this.pitch = damp(this.pitch, this.wantPitch, response, dt);
    this.roll = damp(this.roll, this.wantRoll, response, dt);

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
    const dipped = deep && this.pos.y - hang - BUCKET.half < -0.5;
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
    const wheels = this.pos.y - WHEELS;
    this.landed = false;
    if (ground < 0) {
      this.clearance = wheels;
      if (wheels < 0.4) this.crash('Ditched in the water');
      return;
    }
    this.clearance = wheels - ground;
    if (world.biome[nearestNode(this.pos.x, this.pos.z)] === FOREST) {
      if (wheels < ground + TREE_TOPS) this.crash('Hit the trees');
      return;
    }
    if (wheels > ground) return;
    if (this.speed > 8 || this.vel.y < -5) {
      this.crash('Hit the ground');
      return;
    }
    // A gentle touchdown: sit on the wheels.
    this.landed = true;
    this.pos.y = ground + WHEELS;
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
    this.airframe.position.copy(this.pos);
    this.airframe.rotation.set(-this.pitch, this.yaw, this.roll, 'YXZ');
    this.model.animate(dt, this.wantPitch - this.pitch, this.wantRoll - this.roll);

    // Bucket: straight down from the hook plus the swing, resting on whatever is underneath.
    const hookY = this.pos.y - 1.6;
    const b = this.bucket.position;
    b.set(this.pos.x + this.swing.x, this.pos.y - (hang || LINE), this.pos.z + this.swing.y);
    // In water it sinks until it is just under; on the ground it lies on its side.
    const floor = deep ? -(BUCKET.half + 0.4) : Math.max(this.groundUnderBucket, 0) + BUCKET.top;
    if (b.y < floor) {
      if (!deep) {
        // On the ground with the cable slack, it tips over beside the helicopter instead of sitting under the cabin.
        const aside = Math.min((floor - b.y) * 0.5, TIPPED_ASIDE);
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
    const length = Math.max(reach - BUCKET.apex, 0.01);
    this.cable.scale.set(1, length, 1);
    this.cable.position.set(this.pos.x, hookY, this.pos.z).addScaledVector(this.tmp, -length / 2);

    // The water's surface climbs the bucket as it fills, to a little short of the rim.
    const load = this.water / this.capacity;
    const level = -BUCKET.half + 0.1 + (BUCKET.half * 2 - 0.3) * load;
    this.waterSurface.visible = load > 0 && this.tmp.y > 0.6; // not when tipped over on the ground
    this.waterSurface.position.y = level;
    this.waterSurface.scale.setScalar(bucketRadius(level) - 0.02);
  }
}
