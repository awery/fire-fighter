import * as THREE from 'three';
import { clamp } from '../core/math.ts';
import {
  Cab,
  Parts,
  axle,
  ball,
  barrel,
  blurPaint,
  box,
  drum,
  hull,
  rod,
  slab,
  stretch,
  toyPaints,
  tube,
  wing,
  type CabFront,
  type Frame,
  type Outline,
} from './toyKit.ts';

/** Left and right, as the sign of the helicopter's X axis. */
const SIDES = [1, -1] as const;
const ACROSS = new THREE.Vector3(1, 0, 0);

const PAINT = {
  body: '#d8332a',
  white: '#f4f1e7',
  glass: '#1f3447',
  steel: '#5b6570',
  black: '#22262c',
  tip: '#f7c21b',
  bucket: '#f27a1d',
  portLamp: '#ff3b30',
  starboardLamp: '#35f26b',
  lamp: '#fff6d8',
};

/** The cabin's half width, its floor and its roof. */
const HALF = 1.62;
const FLOOR = -1.5;
const ROOF = 1.45;
/** Where the nose stops and the cabin starts. */
const NOSE_BACK = 5.3;
/** Where the fuselage ends: the tip of the tail. */
const TAIL = -8.2;
/**
 * The frames of the fuselage from the back of the nose to the tail: a long box. Behind the rear wheels
 * its belly sweeps up, steeper as it goes, where the loading ramp is, to a blunt tip just under the roof.
 */
const FRAMES: Frame[] = [
  { z: NOSE_BACK, w: HALF, lo: FLOOR, hi: ROOF },
  { z: -4.0, w: HALF, lo: FLOOR, hi: ROOF },
  { z: -5.4, w: 1.58, lo: -1.15, hi: 1.48 },
  { z: -6.8, w: 1.35, lo: -0.35, hi: 1.52 },
  { z: -7.9, w: 0.95, lo: 0.5, hi: 1.55 },
  { z: TAIL, w: 0.55, lo: 0.85, hi: 1.42 },
];
/** The fuselage's frame: a box with its corners cut. */
const BODY: Outline = [
  [1, 0.2],
  [1, 0.8],
  [0.78, 1],
  [-0.78, 1],
  [-1, 0.8],
  [-1, 0.2],
  [-0.74, 0],
  [0.74, 0],
];
/** A height on the cabin's frame, from how far up it is. */
const upCabin = (v: number) => FLOOR + v * (ROOF - FLOOR);
/** The top of the cabin's upright sides, where they start to lean in to the roof. */
const SHOULDER = upCabin(BODY[1][1]);
/**
 * The nose is a cab with the cabin's frame all the way up its sides. Seen from the side its front
 * runs down from the roof as a raked windscreen to the sill, on down a short upright band to
 * the belt, where the nose is longest, and then back under the chin to the floor.
 */
const SILL = 0;
const BELT = -0.6;
const NOSE_FRONTS: CabFront[] = [
  [FLOOR, 6.5, 0.55],
  [-1.2, 7.2, 0.8],
  [BELT, 7.7, 1.0],
  [SILL, 7.45, 1.05],
  [ROOF, 6.3, 0.8],
];
const NOSE_SIDES = [
  [FLOOR, BODY[7][0] * HALF],
  [upCabin(BODY[0][1]), HALF],
  [SHOULDER, HALF],
  [ROOF, BODY[2][0] * HALF],
] as const;
/** How far back each front corner of the nose is cut for every metre it is cut across. */
const NOSE_CUT = 1;
/** The heights the cockpit windows start and stop at: a low band of glass, with a deep brow over it. */
const GLASS = [SILL + 0.22, SILL + 0.98] as const;
/** The white belt along the sides, as how far up the cabin's frame it starts and stops. */
const BELT_LINE = [0.4, 0.49] as const;
/** A band right round the fuselage's upright sides, between two heights given as fractions of the way up. */
const band = (from: number, to: number): Outline => [
  [1, from],
  [1, to],
  [-1, to],
  [-1, from],
];
/** The rear rotor's tower in plan: a fin too fat to be one, cut off square behind. */
const TOWER: Outline = [
  [0, 0.28],
  [0.14, 0.5],
  [0.72, 0.5],
  [1, 0.3],
  [1, -0.3],
  [0.72, -0.5],
  [0.14, -0.5],
  [0, -0.28],
];
/** Where the two rotor heads are, and the length of a blade from the middle. The rear rotor is the higher, and the discs overlap. */
const FRONT_ROTOR = new THREE.Vector3(0, 2.95, 4.6);
const REAR_ROTOR = new THREE.Vector3(0, 4.8, -5.6);
const ROTOR_RADIUS = 7.4;
/** Bottom of the wheels, below the origin. */
const WHEEL_Y = -2.1;
/** The most a rotor disc tips away from square to its mast, in radians. More and the two discs would meet. */
const DISC_TILT = 0.07;
/** The beacon flashes twice, this often, in seconds. */
const BEACON_PERIOD = 1.4;

/**
 * The water bucket: how tall it is either way from its middle, its radius at the top and
 * at the foot, and how far above its middle its lines meet the cable.
 */
export const BUCKET = { half: 1.5, top: 1.7, foot: 1.25, apex: 4.3 };

/** Radius of the bucket at a height above its middle. */
export function bucketRadius(y: number): number {
  return BUCKET.foot + ((BUCKET.top - BUCKET.foot) * (y + BUCKET.half)) / (BUCKET.half * 2);
}

/**
 * What the helicopter looks like: a toy of a tandem-rotor heavy lifter. A long box of a
 * fuselage with a blunt glazed nose, a rotor on a hump over the cockpit and another on a tower
 * at the tail, turning opposite ways; an engine each side of the tower, a fuel pod along
 * each side and four fat wheels.
 *
 * The nose points along +Z and the left side along +X. Dimensions are in metres; the
 * wheels are 2.1 below the origin, and the cable hangs from a hook 1.6 below it.
 */
export class HeliModel {
  readonly root = new THREE.Group();
  /** Front then rear: each tips with the stick, and its rotor turns inside it. */
  private readonly discs: THREE.Group[] = [];
  private readonly rotors: THREE.Group[] = [];
  private readonly beacon = new THREE.MeshBasicMaterial();
  private readonly beaconOn = new THREE.Color(0xff4a3d);
  private readonly beaconOff = new THREE.Color(0x4d1512);
  private clock = 0;

  constructor() {
    const { root } = this;
    const parts = new Parts();
    const { body, white, glass, steel, black, tip } = PAINT;

    // --- Fuselage -------------------------------------------------------------
    parts.add(root, body, hull(FRAMES, BODY));
    // The nose, glazed as the real thing is: three panes in the windscreen with the narrow one in the
    // middle, a quarter window on each corner and a window in each cockpit door.
    const nose = new Cab(NOSE_FRONTS, NOSE_SIDES, NOSE_BACK, NOSE_CUT);
    parts.add(root, body, nose.solid());
    const [sill, head] = GLASS;
    for (const [from, to] of [
      [0, 0.37],
      [0.37, 0.63],
      [0.63, 1],
    ]) {
      parts.add(
        root,
        glass,
        nose.pane('front', [
          [from, sill],
          [to, sill],
          [to, head],
          [from, head],
        ]),
      );
    }
    // The white belt along the cabin carries on right round the nose, under the windows.
    const belt = [upCabin(BELT_LINE[0]), upCabin(BELT_LINE[1])];
    const across: [number, number][] = [
      [0, belt[0]],
      [1, belt[0]],
      [1, belt[1]],
      [0, belt[1]],
    ];
    parts.add(root, white, nose.pane('front', across, 1, 0, 0.035));
    for (const side of SIDES) {
      parts.add(
        root,
        glass,
        nose.pane(
          'corner',
          [
            [0, sill],
            [1, sill],
            [1, SHOULDER],
            [1, head],
            [0, head],
          ],
          side,
        ),
        // The door windows stop at the shoulder, where the side starts to lean in.
        nose.pane(
          'side',
          [
            [99, sill],
            [NOSE_BACK + 0.25, sill],
            [NOSE_BACK + 0.25, SHOULDER],
            [99, SHOULDER],
          ],
          side,
        ),
      );
      parts.add(
        root,
        white,
        nose.pane('corner', across, side, 0, 0.035),
        nose.pane(
          'side',
          [
            [99, belt[0]],
            [NOSE_BACK, belt[0]],
            [NOSE_BACK, belt[1]],
            [99, belt[1]],
          ],
          side,
          0,
          0.035,
        ),
      );
      // A pitot tube each side of the nose, under the belt.
      parts.add(root, steel, tube(0.045, 0.55, side * 0.22, BELT + 0.14, 7.78));
    }
    // A white belt along the sides, as far as a white band round the tail where the loading ramp starts.
    parts.add(root, white, hull(stretch(FRAMES, NOSE_BACK, -4.5), band(...BELT_LINE), 0.035));
    parts.add(root, white, hull(stretch(FRAMES, -4.5, -5.0), BODY, 0.035));
    // Round windows along the cabin.
    for (const z of [3.4, 1.7, 0, -1.7, -3.4]) parts.add(root, glass, axle(0.32, HALF * 2 + 0.07, 0, 0.42, z));
    // Searchlight under the chin, and the hook the bucket hangs from.
    parts.add(root, steel, drum(0.3, 0.3, 0, -1.5, 5.6));
    parts.glow(root, PAINT.lamp, drum(0.22, 0.06, 0, -1.67, 5.6));
    parts.add(root, black, box(0.4, 0.3, 0.4, 0, -1.6, 0));

    // --- Rotor mounts ---------------------------------------------------------
    // A hump over the cockpit for the front rotor, a tower at the tail for the rear one,
    // and the cover of the shaft that joins them along the roof.
    parts.add(root, body, slab(2.0, 1.05, 3.4, 0, 1.4, FRONT_ROTOR.z - 0.1, [0.6, 0.66], 0.1, 0.2));
    parts.add(root, white, slab(1.0, 0.3, 7.6, 0, 1.43, -0.6, [0.8, 1]));
    // Seen from the side the tower narrows as it goes up: its front leans back, and its back, which
    // starts over the end of the tail, leans forward.
    const towerFront = (y: number) => -3.0 - 0.5 * (y - 1.4);
    const towerBack = (y: number) => -7.9 + 0.3 * (y - 1.3);
    const towerRib = (y: number, scale = 1) => ({
      at: new THREE.Vector3(0, y, towerFront(y) - (1 - scale) * 0.4),
      chord: (towerFront(y) - towerBack(y)) * scale,
      thick: (2.05 - 0.2 * (y - 1.4)) * scale,
    });
    const towerTop = 4.1;
    parts.add(root, body, wing([towerRib(1.3), towerRib(3.2)], ACROSS, TOWER));
    parts.add(root, white, wing([towerRib(3.2), towerRib(3.6)], ACROSS, TOWER));
    parts.add(root, body, wing([towerRib(3.6), towerRib(towerTop), towerRib(towerTop + 0.22, 0.8)], ACROSS, TOWER));
    // The beacon on the tower's top corner, and a white lamp on the tip of the tail.
    root.add(new THREE.Mesh(ball(0.2, 0, towerTop + 0.1, towerBack(towerTop) + 0.08), this.beacon));
    parts.glow(root, PAINT.lamp, ball(0.15, 0, 1.13, TAIL - 0.02));

    // --- Rotors ---------------------------------------------------------------
    // Each a thick mast, a hub with a yellow cap and three fat blades with yellow tips.
    [FRONT_ROTOR, REAR_ROTOR].forEach((head, index) => {
      const mastFoot = index === 0 ? 2.4 : towerTop + 0.2;
      parts.add(
        root,
        steel,
        drum(0.4, 0.16, 0, mastFoot + 0.1, head.z),
        drum(0.22, head.y - mastFoot, 0, (head.y + mastFoot) / 2, head.z),
      );
      const disc = new THREE.Group();
      const rotor = new THREE.Group();
      disc.position.copy(head);
      disc.add(rotor);
      root.add(disc);
      parts.add(rotor, steel, drum(0.5, 0.26, 0, 0, 0));
      parts.add(rotor, tip, drum(0.3, 0.22, 0, 0.22, 0, 0.7));
      for (let i = 0; i < 3; i++) {
        // The rear rotor starts half a blade's spacing round from the front one, so their blades mesh.
        const turn = ((i + index / 2) * Math.PI * 2) / 3;
        parts.add(rotor, steel, box(0.28, 0.18, 1.0, 0, 0, 0.8).rotateY(turn));
        parts.add(rotor, black, box(0.6, 0.11, ROTOR_RADIUS - 2.0, 0, 0, (ROTOR_RADIUS + 0.2) / 2).rotateY(turn));
        parts.add(rotor, tip, box(0.6, 0.11, 0.9, 0, 0, ROTOR_RADIUS - 0.45).rotateY(turn));
      }
      const flat = (geometry: THREE.BufferGeometry, paint: THREE.Material) => {
        const mesh = new THREE.Mesh(geometry.rotateX(-Math.PI / 2), paint);
        mesh.position.y = 0.02;
        rotor.add(mesh);
      };
      flat(new THREE.CircleGeometry(ROTOR_RADIUS, 32), blurPaint(0xd7dde2, 0.11));
      flat(new THREE.RingGeometry(ROTOR_RADIUS - 0.9, ROTOR_RADIUS, 32), blurPaint(0xf7c21b, 0.17));
      this.discs.push(disc);
      this.rotors.push(rotor);
    });

    // --- Engines, fuel pods and wheels ------------------------------------------
    for (const side of SIDES) {
      // A turbine on a stub each side of the tower: dark intake in front, steel exhaust behind.
      const engineX = side * 1.52;
      const engineY = 2.05;
      parts.add(
        root,
        white,
        barrel(engineX, [
          [-3.35, 0.38, engineY],
          [-3.7, 0.54, engineY],
          [-5.5, 0.54, engineY],
          [-6.1, 0.4, engineY],
        ]),
      );
      parts.add(root, body, box(0.7, 0.5, 1.3, side * 1.1, engineY - 0.3, -4.6));
      parts.add(root, black, tube(0.3, 0.08, engineX, engineY, -3.33));
      parts.add(root, steel, tube(0.34, 0.4, engineX, engineY, -6.2, 0.87));
      parts.add(root, black, tube(0.27, 0.04, engineX, engineY, -6.41));

      // A long white pod along the bottom of each side, with a lamp on its shoulder and a wheel under each end.
      const podX = side * 1.8;
      const podY = -0.98;
      parts.add(
        root,
        white,
        barrel(podX, [
          [4.5, 0.3, podY],
          [3.9, 0.64, podY],
          [-4.0, 0.64, podY],
          [-4.7, 0.3, podY],
        ]),
      );
      parts.glow(root, side > 0 ? PAINT.portLamp : PAINT.starboardLamp, ball(0.16, side * 2.42, podY + 0.2, 3.6));
      const wheelX = side * 2.0;
      const radius = 0.46;
      for (const z of [3.2, -3.4]) {
        parts.add(root, steel, box(0.22, 0.6, 0.36, wheelX - side * 0.1, WHEEL_Y + radius + 0.3, z));
        parts.add(root, black, axle(radius, 0.4, wheelX, WHEEL_Y + radius, z));
        parts.add(root, white, axle(radius * 0.5, 0.46, wheelX, WHEEL_Y + radius, z));
      }
    }

    const paints = toyPaints();
    parts.build(paints.lit, paints.glow);
    this.animate(0, 0, 0);
  }

  /**
   * Turn the rotors, one each way. The rotor discs tip ahead of the helicopter when the stick moves:
   * `noseUp` and `rollRight` are how far the helicopter still has to tilt to do as it is told, in radians.
   */
  animate(dt: number, noseUp: number, rollRight: number): void {
    this.rotors[0].rotation.y += 26 * dt;
    this.rotors[1].rotation.y -= 26 * dt;
    const tip = (lead: number) => clamp(lead * 0.5, -DISC_TILT, DISC_TILT);
    for (const disc of this.discs) disc.rotation.set(-tip(noseUp), 0, tip(rollRight));

    this.clock = (this.clock + dt) % BEACON_PERIOD;
    const lit = this.clock < 0.08 || (this.clock > 0.2 && this.clock < 0.28);
    this.beacon.color.copy(lit ? this.beaconOn : this.beaconOff);
  }
}

/**
 * The water bucket and the four lines it hangs from: an open orange cone with a dark rim
 * and two white bands. Its origin is the middle of the bucket. `water` is the surface of what is in it.
 */
export function buildBucket(): { bucket: THREE.Group; water: THREE.Mesh } {
  const bucket = new THREE.Group();
  const parts = new Parts();
  const { half, top, apex } = BUCKET;
  const sides = 12;
  /** A ring round the bucket between two heights, standing `proud` of it. */
  const ring = (from: number, to: number, proud: number) =>
    new THREE.CylinderGeometry(bucketRadius(to) + proud, bucketRadius(from) + proud, to - from, sides, 1, true).translate(
      0,
      (from + to) / 2,
      0,
    );
  parts.add(
    bucket,
    PAINT.bucket,
    ring(-half, half, 0),
    new THREE.CircleGeometry(BUCKET.foot, sides).rotateX(Math.PI / 2).translate(0, -half, 0),
  );
  parts.add(bucket, PAINT.black, ring(half - 0.22, half, 0.05), ring(-half, -half + 0.16, 0.04));
  parts.add(bucket, PAINT.white, ring(0.25, 0.6, 0.03), ring(-0.7, -0.35, 0.03));
  const meet = new THREE.Vector3(0, apex, 0);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    parts.add(bucket, PAINT.black, rod(new THREE.Vector3(Math.cos(a) * top, half, Math.sin(a) * top), meet, 0.045, 1, 4));
  }
  parts.add(bucket, PAINT.steel, ball(0.16, 0, apex, 0));
  const paints = toyPaints();
  // The bucket is open, so its inside shows.
  paints.lit.side = THREE.DoubleSide;
  parts.build(paints.lit, paints.glow);
  const water = new THREE.Mesh(
    new THREE.CircleGeometry(1, sides).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x4d9fd6 }),
  );
  bucket.add(water);
  return { bucket, water };
}
