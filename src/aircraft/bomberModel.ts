import * as THREE from 'three';
import { clamp, damp } from '../core/math.ts';
import {
  Cab,
  FLAP,
  Parts,
  WING_BOX,
  axle,
  ball,
  barrel,
  blurPaint,
  box,
  frameAt,
  hull,
  shade,
  skin,
  slab,
  spike,
  stretch,
  toyPaints,
  tube,
  wing,
  type CabFront,
  type Frame,
  type Outline,
} from './toyKit.ts';

/** Left and right, as the sign of the aircraft's X axis. */
const SIDES = [1, -1] as const;
const UP = new THREE.Vector3(0, 1, 0);
const ACROSS = new THREE.Vector3(1, 0, 0);

const PAINT = {
  body: '#f7c21b',
  trim: '#d8332a',
  white: '#f4f1e7',
  glass: '#1f3447',
  steel: '#5b6570',
  black: '#22262c',
  portLamp: '#ff3b30',
  starboardLamp: '#35f26b',
  tailLamp: '#fff6d8',
};

/** The frames of the fuselage from the nose back: `[z, half width, roof, chine, keel]`. */
const FRAMES: [z: number, w: number, roof: number, chine: number, keel: number][] = [
  [9.45, 0.42, -0.02, -0.62, -0.84],
  [9.0, 0.95, 0.45, -0.86, -1.3],
  // The nose stays low as far as the cockpit, and comes up to the cabin roof inside it.
  [7.9, 1.42, 0.72, -1.06, -1.9],
  [6.9, 1.64, 0.9, -1.14, -2.15],
  [6.4, 1.69, 1.72, -1.15, -2.21],
  [4.6, 1.75, 1.75, -1.15, -2.3],
  [-1.2, 1.75, 1.75, -1.15, -2.3],
  // The step in the planing bottom, which lets the hull unstick from the water.
  [-1.26, 1.75, 1.75, -1.15, -1.82],
  [-4.5, 1.5, 1.75, -0.75, -1.25],
  [-7.5, 1.0, 1.78, 0.05, -0.25],
  [-10.5, 0.42, 1.8, 0.95, 0.8],
];
/** The fuselage above the chine: upright sides that lean in to a flat roof. */
const UPPER: Outline = [
  [1, 0],
  [1, 0.52],
  [0.74, 0.86],
  [0.36, 1],
  [-0.36, 1],
  [-0.74, 0.86],
  [-1, 0.52],
  [-1, 0],
];
/** The planing bottom: a V from chine to chine. */
const BOTTOM: Outline = [
  [1, 1],
  [0.5, 0.38],
  [0, 0],
  [-0.5, 0.38],
  [-1, 1],
];
/**
 * The cockpit is a cab let into the nose. Its walls lean in from its foot to its eaves and carry
 * the windows. Above the eaves it has no roof of its own: a brow slopes back and in to the top of
 * the fuselage, which carries straight on behind.
 */
const CAB_FOOT = 0.1;
const CAB_EAVES = 1.52;
const CAB_TOP = 1.76;
/** The cab's front edge at each of those heights: where it is, and its half width. */
const CAB_FRONTS: CabFront[] = [
  [CAB_FOOT, 8.0, 1.0],
  [CAB_EAVES, 7.12, 0.82],
  [CAB_TOP, 6.55, 0.45],
];
/** Its half width at each. At the top it is as wide as the flat of the fuselage's roof. */
const CAB_SIDES = [
  [CAB_FOOT, 1.8],
  [CAB_EAVES, 1.32],
  [CAB_TOP, 0.61],
] as const;
const CAB_BACK = 5.2;
/** How far back a front corner of the cab is cut for each metre it is cut across. */
const CAB_CUT = 1.375;
/** The heights the windows start and stop at. */
const SILL = 0.8;
const HEAD = 1.47;
/** How far the painted band round the fuselage stands out from it, and the white line that crosses that band. */
const BAND_PROUD = 0.035;
const LINE_PROUD = 0.06;
/** Height of the wing, and where its leading edge, flap hinge and trailing edge are. */
const WING_Y = 2.24;
const WING_FRONT = 2.8;
const WING_HINGE = -0.25;
const WING_BACK = -1.55;
/** Half span of the wing without its tips, and the width of the white band next to each tip. */
const WING_REACH = 11.4;
const BAND = 0.8;
const ENGINE_X = 4.3;
const ENGINE_Y = 3.02;
const PROP_RADIUS = 2.45;
const FLOAT_X = 10.2;
/** Where the rudder and the elevators are hinged, and the height of the tailplane. */
const TAIL_HINGE = -9.3;
const TAIL_Y = 4.05;
/** How far the control surfaces swing at full stick, in radians. */
const AILERON_SWING = 0.42;
const ELEVATOR_SWING = 0.42;
const RUDDER_SWING = 0.36;
/** The beacon on the fin flashes twice, this often, in seconds. */
const BEACON_PERIOD = 1.4;

/**
 * What the water bomber looks like: a toy of a flying boat. A fat yellow hull with a
 * red planing bottom, a thick plank of a wing on top with two big engines, floats under
 * the tips and a tall tail. The ailerons, elevators and rudder follow the stick.
 *
 * The nose points along +Z and the left wing along +X. Dimensions are in metres; the
 * keel is 2.3 below the origin.
 */
export class BomberModel {
  readonly root = new THREE.Group();
  private readonly props: THREE.Group[] = [];
  /** Left then right. */
  private readonly ailerons: THREE.Group[] = [];
  private readonly elevators = new THREE.Group();
  private readonly rudder = new THREE.Group();
  private readonly beacon = new THREE.MeshBasicMaterial();
  private readonly beaconOn = new THREE.Color(0xff4a3d);
  private readonly beaconOff = new THREE.Color(0x4d1512);
  private clock = 0;
  private rudderAt = 0;

  constructor() {
    const { root } = this;
    const parts = new Parts();
    const { body, trim, white, glass, steel, black } = PAINT;
    /** The paint of the flaps and control surfaces: the body's, a shade darker, so they read as separate parts. */
    const hinged = shade(body, 0.84);
    const upper: Frame[] = FRAMES.map(([z, w, roof, chine]) => ({ z, w, lo: chine, hi: roof }));
    const bottom: Frame[] = FRAMES.map(([z, w, , chine, keel]) => ({ z, w, lo: keel, hi: chine }));

    // --- Hull -----------------------------------------------------------------
    parts.add(root, body, hull(upper, UPPER));
    parts.add(root, trim, hull(bottom, BOTTOM));
    // A white line along the chine, between the yellow and the red.
    parts.add(
      root,
      white,
      hull(
        stretch(upper, 9.2, -10.3),
        [
          [1, 0],
          [1, 0.11],
          [-1, 0.11],
          [-1, 0],
        ],
        LINE_PROUD,
      ),
    );

    // A red band round the fuselage behind the wing. The white line crosses it, and stands
    // further out than it does: two skins at the same depth would flicker where they overlap.
    parts.add(root, trim, hull(stretch(upper, -4.7, -5.6), UPPER, BAND_PROUD));

    // Cockpit: a cab let into the nose, with glass in every wall: two panes in the windscreen,
    // one in each front corner and one each side.
    const cab = new Cab(CAB_FRONTS, CAB_SIDES, CAB_BACK, CAB_CUT);
    parts.add(root, body, cab.solid());
    // Behind the cab, its shoulders run out into the fuselage's, ending just under the skin.
    const behind = frameAt(upper, CAB_BACK - 1.1);
    const rise = behind.hi - behind.lo;
    const sunk = 0.03;
    const [, , shoulder, roofEdge] = UPPER;
    const section = (points: [x: number, y: number][]) => [
      ...points.map(([x, y]) => new THREE.Vector3(x, y, 0)),
      ...points.map(([x, y]) => new THREE.Vector3(-x, y, 0)).reverse(),
    ];
    parts.add(
      root,
      body,
      skin([
        section(CAB_SIDES.map(([y, half]) => [half, y])).map((p) => p.setZ(CAB_BACK)),
        section([
          [behind.w - sunk, CAB_FOOT],
          [shoulder[0] * behind.w - sunk, behind.lo + shoulder[1] * rise - sunk],
          [roofEdge[0] * behind.w, behind.hi - sunk],
        ]).map((p) => p.setZ(behind.z)),
      ]),
    );
    for (const side of SIDES) {
      const half = side > 0 ? 0.5 : 0;
      parts.add(
        root,
        glass,
        cab.pane('front', [
          [half, SILL],
          [half + 0.5, SILL],
          [half + 0.5, HEAD],
          [half, HEAD],
        ]),
        cab.pane(
          'corner',
          [
            [0, SILL],
            [1, SILL],
            [1, HEAD],
            [0, HEAD],
          ],
          side,
        ),
        // The side windows start at the corner and stop short of the back of the cab.
        cab.pane(
          'side',
          [
            [99, SILL],
            [5.55, SILL],
            [5.55, HEAD],
            [99, HEAD],
          ],
          side,
        ),
      );
    }
    // Round windows along the cabin.
    for (const z of [3.4, 1.8, 0.2]) parts.add(root, glass, axle(0.34, 1.75 * 2 + 0.07, 0, -0.1, z));

    // --- Wing -----------------------------------------------------------------
    // A thick plank on a low pylon, thinner towards the tips. Behind the hinge line the
    // trailing edge is separate panels: fixed flaps inboard, ailerons outboard.
    const thick = (x: number) => 0.84 - 0.24 * (Math.abs(x) / WING_REACH);
    const rib = (x: number, chord: number, front = WING_FRONT, scale = 1) => ({
      at: new THREE.Vector3(x, WING_Y, front),
      chord,
      thick: thick(x) * scale,
    });
    parts.add(root, body, slab(2.1, 0.5, 4.3, 0, 1.6, 0.65, [0.82, 0.9]));
    const plank = (...across: number[]) => wing(across.map((x) => rib(x, WING_FRONT - WING_HINGE)), UP, WING_BOX);
    parts.add(root, body, plank(-WING_REACH + BAND, 0, WING_REACH - BAND));
    const flap = (from: number, to: number, y = WING_Y, z = WING_HINGE) =>
      wing(
        [from, to].map((x) => ({ at: new THREE.Vector3(x, y, z), chord: WING_HINGE - WING_BACK, thick: thick(x) })),
        UP,
        FLAP,
      );
    for (const side of SIDES) {
      parts.add(root, hinged, flap(side * 1.9, side * 6.35));
      const aileron = new THREE.Group();
      aileron.position.set(0, WING_Y, WING_HINGE);
      parts.add(aileron, hinged, flap(side * 6.55, side * (WING_REACH - BAND - 0.1), 0, 0));
      root.add(aileron);
      this.ailerons.push(aileron);

      // A white band, then a red tip, rounded off, with a lamp on its corner: red to port, green to starboard.
      const full = WING_FRONT - WING_BACK;
      const band = [side * (WING_REACH - BAND), side * WING_REACH] as const;
      parts.add(root, white, plank(...band), flap(...band));
      parts.add(
        root,
        trim,
        wing(
          [
            rib(side * (WING_REACH - 0.02), full, WING_FRONT, 1.1),
            rib(side * 12.6, full * 0.94, WING_FRONT - 0.1, 1.1),
            rib(side * 13.1, full * 0.62, WING_FRONT - 0.75, 0.7),
          ],
          UP,
        ),
      );
      parts.glow(root, side > 0 ? PAINT.portLamp : PAINT.starboardLamp, ball(0.2, side * 12.95, WING_Y, WING_FRONT - 0.5));
    }

    // --- Engines --------------------------------------------------------------
    // Fat nacelles sitting on the wing, each with a steel cowl ring, a stub exhaust and
    // a four-bladed paddle propeller with yellow tips.
    for (const side of SIDES) {
      const x = side * ENGINE_X;
      parts.add(
        root,
        body,
        barrel(x, [
          [4.75, 0.84, ENGINE_Y],
          [4.3, 1.0, ENGINE_Y],
          [1.5, 1.0, ENGINE_Y],
          [-0.5, 0.62, ENGINE_Y - 0.12],
          [-1.7, 0.26, ENGINE_Y - 0.3],
        ]),
      );
      parts.add(root, steel, tube(0.88, 0.34, x, ENGINE_Y, 4.9, 0.9));
      parts.add(root, black, tube(0.62, 0.1, x, ENGINE_Y, 5.05));
      parts.add(root, steel, tube(0.2, 1.2, x + side * 0.9, ENGINE_Y + 0.42, 1.4));
      parts.add(root, black, tube(0.14, 0.04, x + side * 0.9, ENGINE_Y + 0.42, 0.79));

      const prop = new THREE.Group();
      prop.position.set(x, ENGINE_Y, 5.1);
      parts.add(prop, trim, spike(0.44, 1.0, 0, 0, 0.05));
      for (let i = 0; i < 4; i++) {
        const turn = (i * Math.PI) / 2;
        const blade = (hex: string, from: number, to: number) =>
          parts.add(
            prop,
            hex,
            box(0.5, to - from, 0.11, 0, (from + to) / 2, 0)
              .rotateY(0.45)
              .translate(0, 0, 0.3)
              .rotateZ(turn),
          );
        blade(black, 0.2, PROP_RADIUS - 0.5);
        blade(body, PROP_RADIUS - 0.5, PROP_RADIUS);
      }
      const disc = new THREE.Mesh(new THREE.CircleGeometry(PROP_RADIUS, 24), blurPaint(0xd7dde2, 0.14));
      const rim = new THREE.Mesh(new THREE.RingGeometry(PROP_RADIUS - 0.5, PROP_RADIUS, 24), blurPaint(0xf7c21b, 0.2));
      disc.position.z = rim.position.z = 0.3;
      prop.add(disc, rim);
      root.add(prop);
      this.props.push(prop);
    }

    // --- Floats ---------------------------------------------------------------
    for (const side of SIDES) {
      const x = side * FLOAT_X;
      parts.add(
        root,
        body,
        wing(
          [
            { at: new THREE.Vector3(x, WING_Y - 0.2, 1.75), chord: 2.0, thick: 0.36 },
            { at: new THREE.Vector3(x, -0.2, 1.3), chord: 1.4, thick: 0.3 },
          ],
          ACROSS,
        ),
      );
      parts.add(
        root,
        trim,
        barrel(x, [
          [2.9, 0.16, -0.38],
          [2.3, 0.5, -0.5],
          [0.4, 0.6, -0.55],
          [-1.1, 0.42, -0.45],
          [-1.9, 0.16, -0.3],
        ]),
      );
    }

    // --- Tail -----------------------------------------------------------------
    // A tall fin, leaning back, with the tailplane set part-way up it. The rudder and
    // the elevators hang from one upright hinge line.
    const finFront = (y: number) => -6.1 - 0.33 * (y - 1.6);
    const finThick = (y: number) => 0.56 - 0.045 * (y - 1.6);
    const rudderBack = (y: number) => -10.85 + 0.13 * (y - 1.6);
    const finRib = (y: number) => ({ at: new THREE.Vector3(0, y, finFront(y)), chord: finFront(y) - TAIL_HINGE, thick: finThick(y) });
    const rudderRib = (y: number) => ({ at: new THREE.Vector3(0, y, 0), chord: TAIL_HINGE - rudderBack(y), thick: finThick(y) });
    /**
     * A shorter rib a little above another, to round off the top of the fin or of the rudder.
     * `keep` is the end of the rib that stays put, the one at the hinge, so the two tops meet there.
     */
    const crown = (rib: { at: THREE.Vector3; chord: number; thick: number }, keep: 'front' | 'back') => ({
      at: new THREE.Vector3(0, rib.at.y + 0.32, keep === 'front' ? rib.at.z : rib.at.z - rib.chord * 0.4),
      chord: rib.chord * 0.6,
      thick: rib.thick * 0.55,
    });
    const redFrom = 5.25;
    const finTop = 6.35;
    parts.add(root, body, wing([finRib(1.6), finRib(redFrom)], ACROSS, WING_BOX));
    parts.add(root, trim, wing([finRib(redFrom), finRib(finTop), crown(finRib(finTop), 'back')], ACROSS, WING_BOX));
    this.rudder.position.set(0, 0, TAIL_HINGE);
    parts.add(this.rudder, hinged, wing([rudderRib(1.85), rudderRib(redFrom)], ACROSS, FLAP));
    parts.add(this.rudder, trim, wing([rudderRib(redFrom), rudderRib(finTop), crown(rudderRib(finTop), 'front')], ACROSS, FLAP));
    root.add(this.rudder);
    // The flashing beacon, on top of the fin.
    root.add(new THREE.Mesh(ball(0.2, 0, finTop + 0.44, TAIL_HINGE + 0.3), this.beacon));

    const planeFront = (x: number) => -7.45 - 0.14 * Math.abs(x);
    const planeThick = (x: number) => 0.44 - 0.03 * Math.abs(x);
    const planeReach = 4.7;
    parts.add(
      root,
      body,
      wing(
        [-planeReach, 0, planeReach].map((x) => ({
          at: new THREE.Vector3(x, TAIL_Y, planeFront(x)),
          chord: planeFront(x) - TAIL_HINGE,
          thick: planeThick(x),
        })),
        UP,
        WING_BOX,
      ),
    );
    this.elevators.position.set(0, TAIL_Y, TAIL_HINGE);
    for (const side of SIDES) {
      parts.add(
        this.elevators,
        hinged,
        wing(
          [0.55, planeReach - 0.05].map((x) => ({
            at: new THREE.Vector3(side * x, 0, 0),
            chord: 1.15 - 0.06 * x,
            thick: planeThick(x),
          })),
          UP,
          FLAP,
        ),
      );
      const tipFront = planeFront(planeReach);
      const tipChord = tipFront - TAIL_HINGE + 1.15 - 0.06 * planeReach;
      parts.add(
        root,
        trim,
        wing(
          [
            { at: new THREE.Vector3(side * (planeReach - 0.02), TAIL_Y, tipFront), chord: tipChord, thick: 0.34 },
            { at: new THREE.Vector3(side * 5.15, TAIL_Y, tipFront - 0.12), chord: tipChord * 0.9, thick: 0.34 },
            { at: new THREE.Vector3(side * 5.45, TAIL_Y, tipFront - 0.5), chord: tipChord * 0.58, thick: 0.2 },
          ],
          UP,
        ),
      );
    }
    root.add(this.elevators);
    parts.glow(root, PAINT.tailLamp, ball(0.15, 0, 1.35, -10.53));

    const paints = toyPaints();
    parts.build(paints.lit, paints.glow);
    this.animate(0, 0, 0, 0, 0);
  }

  /**
   * Turn the propellers and move the control surfaces. `roll`, `pitch` and `yaw` are how
   * hard the aircraft is being steered, each from -1 to 1: right, nose up, nose right.
   */
  animate(dt: number, throttle: number, roll: number, pitch: number, yaw: number): void {
    const spin = (18 + throttle * 30) * dt;
    for (const prop of this.props) prop.rotation.z += spin;

    // Rolling right raises the right aileron and lowers the left.
    const aileron = clamp(roll, -1, 1) * AILERON_SWING;
    this.ailerons[0].rotation.x = -aileron;
    this.ailerons[1].rotation.x = aileron;
    this.elevators.rotation.x = clamp(pitch, -1, 1) * ELEVATOR_SWING;
    this.rudderAt = damp(this.rudderAt, clamp(yaw, -1, 1), 9, dt);
    this.rudder.rotation.y = this.rudderAt * RUDDER_SWING;

    this.clock = (this.clock + dt) % BEACON_PERIOD;
    const lit = this.clock < 0.08 || (this.clock > 0.2 && this.clock < 0.28);
    this.beacon.color.copy(lit ? this.beaconOn : this.beaconOff);
  }
}
