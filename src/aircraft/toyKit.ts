import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Shapes and paint for the aircraft models, which are built as toys: fat parts,
 * few sides, flat faces, a handful of bright paints.
 *
 * Throughout, +Z is towards the nose, +X is the aircraft's left and +Y is up.
 */

/** Sides of the round parts. Few, so they read as facets. */
export const ROUND_SIDES = 8;

const UP = new THREE.Vector3(0, 1, 0);

/**
 * A solid skinned over a row of outlines that all have the same number of corners,
 * such as the frames of a fuselage from nose to tail. Each outline must be flat and
 * convex, and they must all be listed the same way round. The first and last are closed off.
 */
export function skin(rings: THREE.Vector3[][]): THREE.BufferGeometry {
  const corners: THREE.Vector3[] = [];
  const count = rings[0].length;
  for (let r = 0; r < rings.length - 1; r++) {
    const from = rings[r];
    const to = rings[r + 1];
    for (let i = 0; i < count; i++) {
      const next = (i + 1) % count;
      corners.push(from[i], from[next], to[next], from[i], to[next], to[i]);
    }
  }
  const first = rings[0];
  const last = rings[rings.length - 1];
  for (let i = 1; i < count - 1; i++) {
    corners.push(first[0], first[i + 1], first[i], last[0], last[i], last[i + 1]);
  }
  // Which way the faces point depends on which way round the outlines were listed.
  // Faces must point outwards to be drawn, so measure and turn them all over if needed.
  let volume = 0;
  const cross = new THREE.Vector3();
  for (let i = 0; i < corners.length; i += 3) {
    volume += corners[i].dot(cross.crossVectors(corners[i + 1], corners[i + 2]));
  }
  if (volume < 0) {
    for (let i = 0; i < corners.length; i += 3) {
      [corners[i + 1], corners[i + 2]] = [corners[i + 2], corners[i + 1]];
    }
  }
  const geometry = new THREE.BufferGeometry().setFromPoints(corners);
  geometry.computeVertexNormals();
  return geometry;
}

/** One frame of a body: how far along it is, its half width, and its bottom and top. `x` is its middle, if not on the centre line. */
export interface Frame {
  z: number;
  w: number;
  lo: number;
  hi: number;
  x?: number;
}

/**
 * The shape of a body's frames, as corners listed round the outline. `u` is across,
 * from -1 at the right side to 1 at the left; `v` is up, from 0 at the bottom to 1 at the top.
 */
export type Outline = readonly (readonly [u: number, v: number])[];

/**
 * A body skinned over its frames, each of which has the shape of `outline`.
 * `grow` makes it that much bigger all round, for a panel that stands proud of the body under it.
 */
export function hull(frames: Frame[], outline: Outline, grow = 0): THREE.BufferGeometry {
  return skin(
    frames.map((f) =>
      outline.map(
        ([u, v]) =>
          new THREE.Vector3((f.x ?? 0) + u * (f.w + grow), f.lo + v * (f.hi - f.lo) + (2 * v - 1) * grow, f.z),
      ),
    ),
  );
}

/** A round frame, as round as the other round parts: eight sides, flat on top. */
const FLAT = Math.tan(Math.PI / ROUND_SIDES) / 2;
export const OCTAGON: Outline = [
  [1, 0.5 + FLAT],
  [FLAT * 2, 1],
  [-FLAT * 2, 1],
  [-1, 0.5 + FLAT],
  [-1, 0.5 - FLAT],
  [-FLAT * 2, 0],
  [FLAT * 2, 0],
  [1, 0.5 - FLAT],
];

/** A row of round frames along a line parallel to the aircraft's length: `[z, radius, height of the middle]` each. */
export function barrel(x: number, rounds: [z: number, radius: number, y: number][], grow = 0): THREE.BufferGeometry {
  return hull(
    rounds.map(([z, radius, y]) => ({ z, w: radius, lo: y - radius, hi: y + radius, x })),
    OCTAGON,
    grow,
  );
}

/** The frame a body has at `z`, between the two frames on either side of it. Frames run from the nose back. */
export function frameAt(frames: Frame[], z: number): Frame {
  let i = 0;
  while (i < frames.length - 2 && frames[i + 1].z > z) i++;
  const a = frames[i];
  const b = frames[i + 1];
  const t = THREE.MathUtils.clamp((a.z - z) / (a.z - b.z), 0, 1);
  const mix = (p: number, q: number) => p + (q - p) * t;
  return { z, w: mix(a.w, b.w), lo: mix(a.lo, b.lo), hi: mix(a.hi, b.hi) };
}

/** The stretch of a body from `front` back to `back`: its frames between the two, and one made at each end. */
export function stretch(frames: Frame[], front: number, back: number): Frame[] {
  return [frameAt(frames, front), ...frames.filter((f) => f.z < front && f.z > back), frameAt(frames, back)];
}

/** One section through a wing or fin: where its leading edge is, how far back it reaches and how thick it is. */
export interface Rib {
  at: THREE.Vector3;
  chord: number;
  thick: number;
}

/** A whole wing section: blunt in front, thin behind. `u` runs back along the chord, `v` through the thickness. */
export const AEROFOIL: Outline = [
  [0, 0.2],
  [0.16, 0.5],
  [0.55, 0.44],
  [1, 0.09],
  [1, -0.09],
  [0.55, -0.44],
  [0.16, -0.5],
  [0, -0.2],
];
/** The front of a wing section, cut off square where a flap is hinged to it. */
export const WING_BOX: Outline = [
  [0, 0.2],
  [0.2, 0.5],
  [0.62, 0.5],
  [1, 0.36],
  [1, -0.36],
  [0.62, -0.5],
  [0.2, -0.5],
  [0, -0.2],
];
/** A flap: a wedge that carries on from the back of `WING_BOX`. */
export const FLAP: Outline = [
  [0, 0.36],
  [1, 0.08],
  [1, -0.08],
  [0, -0.36],
];

/**
 * A wing, tailplane or fin skinned over its ribs. Each rib runs straight back from its
 * leading edge, and is as thick as it says along `through`: up for a wing, sideways for a fin.
 */
export function wing(ribs: Rib[], through: THREE.Vector3, section: Outline = AEROFOIL): THREE.BufferGeometry {
  return skin(
    ribs.map((rib) =>
      section.map(([u, v]) =>
        new THREE.Vector3(0, 0, -u * rib.chord).addScaledVector(through, v * rib.thick).add(rib.at),
      ),
    ),
  );
}

/**
 * A panel lying on a flat face of the model, such as a window pane: the outline given,
 * drawn in from its edges by `inset`, standing `proud` of the face. The outline must be convex.
 */
export function panel(corners: THREE.Vector3[], inset: number, proud: number): THREE.BufferGeometry {
  const count = corners.length;
  const normal = new THREE.Vector3();
  for (let i = 0; i < count; i++) normal.add(new THREE.Vector3().crossVectors(corners[i], corners[(i + 1) % count]));
  normal.normalize();
  // Each corner moves to where its two edges meet once both have moved in by `inset`.
  const inward = (from: THREE.Vector3, to: THREE.Vector3) => new THREE.Vector3().crossVectors(normal, to.clone().sub(from)).normalize();
  const drawnIn = corners.map((corner, i) => {
    const before = inward(corners[(i + count - 1) % count], corner);
    const after = inward(corner, corners[(i + 1) % count]);
    return corner.clone().addScaledVector(before.add(after), inset / (1 + before.dot(after)));
  });
  return skin([
    drawnIn.map((corner) => corner.clone().addScaledVector(normal, -proud)),
    drawnIn.map((corner) => corner.clone().addScaledVector(normal, proud)),
  ]);
}

/** How a cab's front edge runs at one height: where it is, and how far it reaches either side of the centre line. */
export type CabFront = readonly [y: number, front: number, frontHalf: number];
/** A wall of a cab: the windscreen, a front corner or a side. */
export type CabWall = 'front' | 'corner' | 'side';

const between = (table: readonly (readonly number[])[], y: number, column: number): number => {
  let i = 0;
  while (i < table.length - 2 && table[i + 1][0] < y) i++;
  const a = table[i];
  const b = table[i + 1];
  return a[column] + ((b[column] - a[column]) * (y - a[0])) / (b[0] - a[0]);
};

/**
 * A cockpit as a toy has one: a faceted cab with a windscreen across the front, a wall across
 * each front corner and a wall down each side, every one of them flat so that it can carry panes
 * of glass in frames.
 *
 * Seen from above, the cab at any height is six-sided. `fronts` says where its front edge is at
 * a few heights, lowest first, and `sides` its half width at a few heights; in between, both run
 * straight. `cut` is how far back each front corner is cut for every metre it is cut across.
 * Because that is the same at every height, a corner wall is flat wherever the windscreen above
 * or below it is.
 */
export class Cab {
  private readonly fronts: readonly CabFront[];
  private readonly sides: readonly (readonly [y: number, half: number])[];
  private readonly back: number;
  private readonly cut: number;

  constructor(
    fronts: readonly CabFront[],
    sides: readonly (readonly [y: number, half: number])[],
    back: number,
    cut: number,
  ) {
    this.fronts = fronts;
    this.sides = sides;
    this.back = back;
    this.cut = cut;
  }

  /** Half the cab's width at a height. */
  half(y: number): number {
    return between(this.sides, y, 1);
  }

  /** Where a side wall starts at a height: the back end of the corner wall. */
  corner(y: number): number {
    const frontHalf = between(this.fronts, y, 2);
    return between(this.fronts, y, 1) - (this.half(y) - frontHalf) * this.cut;
  }

  /** The cab's outline at a height, from the left end of the windscreen round by the back. */
  ring(y: number): THREE.Vector3[] {
    const front = between(this.fronts, y, 1);
    const frontHalf = between(this.fronts, y, 2);
    const half = this.half(y);
    const corner = this.corner(y);
    return [
      [frontHalf, front],
      [half, corner],
      [half, this.back],
      [-half, this.back],
      [-half, corner],
      [-frontHalf, front],
    ].map(([x, z]) => new THREE.Vector3(x, y, z));
  }

  /** The cab itself, as one solid. */
  solid(): THREE.BufferGeometry {
    const heights = [...new Set([...this.fronts, ...this.sides].map(([y]) => y))].sort((a, b) => a - b);
    return skin(heights.map((y) => this.ring(y)));
  }

  /**
   * A point on a wall. On the windscreen `along` runs from 0 at its right end to 1 at its left;
   * on a corner wall, from 0 at the windscreen to 1 at the side; on a side wall it is how far
   * along the aircraft the point is. `side` picks the left wall (1) or the right (-1).
   */
  at(wall: CabWall, along: number, y: number, side: 1 | -1 = 1): THREE.Vector3 {
    const [frontLeft, cornerLeft] = this.ring(y);
    if (wall === 'front') return new THREE.Vector3(frontLeft.x * (2 * along - 1), y, frontLeft.z);
    const point = wall === 'corner' ? frontLeft.lerp(cornerLeft, along) : cornerLeft.setZ(Math.min(along, cornerLeft.z));
    point.x *= side;
    return point;
  }

  /**
   * A pane of glass in a wall, given by its corners as `[along, height]`, in a frame `inset`
   * wide. All the corners must be on one flat stretch of the wall.
   */
  pane(
    wall: CabWall,
    corners: readonly (readonly [along: number, y: number])[],
    side: 1 | -1 = 1,
    inset = 0.07,
    proud = 0.03,
  ): THREE.BufferGeometry {
    return panel(
      corners.map(([along, y]) => this.at(wall, along, y, side)),
      inset,
      proud,
    );
  }
}

/** A box centred on a point. */
export function box(sizeX: number, sizeY: number, sizeZ: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(sizeX, sizeY, sizeZ).translate(x, y, z);
}

/**
 * A slab standing on a point, with its corners cut and a top that may be smaller than
 * its base. `top` scales the top across and along, and `shiftZ` slides it forwards.
 * `cut` is how much of the shorter side each corner loses.
 */
export function slab(
  sizeX: number,
  sizeY: number,
  sizeZ: number,
  x: number,
  y: number,
  z: number,
  top: [across: number, along: number] = [1, 1],
  shiftZ = 0,
  cut = 0.18,
): THREE.BufferGeometry {
  const c = Math.min(sizeX, sizeZ) * cut;
  const hx = sizeX / 2;
  const hz = sizeZ / 2;
  const ring: [number, number][] = [
    [hx - c, hz],
    [hx, hz - c],
    [hx, -hz + c],
    [hx - c, -hz],
    [-hx + c, -hz],
    [-hx, -hz + c],
    [-hx, hz - c],
    [-hx + c, hz],
  ];
  return skin([
    ring.map(([px, pz]) => new THREE.Vector3(x + px, y, z + pz)),
    ring.map(([px, pz]) => new THREE.Vector3(x + px * top[0], y + sizeY, z + pz * top[1] + shiftZ)),
  ]);
}

/** A round bar lying front to back, centred on a point. `flare` widens its front end. */
export function tube(radius: number, length: number, x: number, y: number, z: number, flare = 1): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(radius * flare, radius, length, ROUND_SIDES)
    .rotateY(Math.PI / ROUND_SIDES)
    .rotateX(Math.PI / 2)
    .translate(x, y, z);
}

/** A round bar lying across the aircraft, centred on a point. */
export function axle(radius: number, length: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(radius, radius, length, ROUND_SIDES)
    .rotateY(Math.PI / ROUND_SIDES)
    .rotateZ(Math.PI / 2)
    .translate(x, y, z);
}

/** A round slab standing upright, centred on a point. `taper` narrows its top. */
export function drum(radius: number, height: number, x: number, y: number, z: number, taper = 1): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(radius * taper, radius, height, ROUND_SIDES)
    .rotateY(Math.PI / ROUND_SIDES)
    .translate(x, y, z);
}

/** A round bar from one point to another. `taper` narrows the far end. */
export function rod(from: THREE.Vector3, to: THREE.Vector3, radius: number, taper = 1, sides = 6): THREE.BufferGeometry {
  const along = to.clone().sub(from);
  const length = along.length();
  const geometry = new THREE.CylinderGeometry(radius * taper, radius, length, sides);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, along.divideScalar(length)));
  const mid = from.clone().add(to).multiplyScalar(0.5);
  return geometry.translate(mid.x, mid.y, mid.z);
}

/** A round bar lying front to back that comes to a blunt point at the front, its base centred on a point. */
export function spike(radius: number, length: number, x: number, y: number, z: number, blunt = 0.25): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(radius * blunt, radius, length, ROUND_SIDES)
    .rotateY(Math.PI / ROUND_SIDES)
    .rotateX(Math.PI / 2)
    .translate(x, y, z + length / 2);
}

/** A ball, centred on a point. */
export function ball(radius: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.SphereGeometry(radius, ROUND_SIDES, 5).translate(x, y, z);
}

/** A colour made darker or lighter by a factor, keeping its hue. */
export function shade(hex: string, factor: number): string {
  const color = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl);
  color.setHSL(hsl.h, hsl.s, THREE.MathUtils.clamp(hsl.l * factor, 0, 1));
  return '#' + color.getHexString();
}

/**
 * Collects the shapes that make up a model, each in its own colour, and joins those
 * that move together into one mesh, so the many small details cost little to draw.
 * The colours are held at the corners of the shapes, which lets one paint do for the whole model.
 */
export class Parts {
  private readonly batches = new Map<THREE.Object3D, { lit: THREE.BufferGeometry[]; glow: THREE.BufferGeometry[] }>();
  private readonly colors = new Map<string, THREE.Color>();

  /** A shape in one colour, in the form shapes are joined in: separate triangles, no texture coordinates. */
  private painted(hex: string, shape: THREE.BufferGeometry): THREE.BufferGeometry {
    let color = this.colors.get(hex);
    if (!color) this.colors.set(hex, (color = new THREE.Color(hex)));
    const plain = shape.index ? shape.toNonIndexed() : shape;
    if (plain !== shape) shape.dispose();
    plain.deleteAttribute('uv');
    const count = plain.getAttribute('position').count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) color.toArray(colors, i * 3);
    plain.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return plain;
  }

  private batch(parent: THREE.Object3D) {
    let batch = this.batches.get(parent);
    if (!batch) this.batches.set(parent, (batch = { lit: [], glow: [] }));
    return batch;
  }

  /** Shapes lit by the sun. */
  add(parent: THREE.Object3D, hex: string, ...shapes: THREE.BufferGeometry[]): void {
    for (const shape of shapes) this.batch(parent).lit.push(this.painted(hex, shape));
  }

  /** Lamps: they glow, and cast no shadow. */
  glow(parent: THREE.Object3D, hex: string, ...shapes: THREE.BufferGeometry[]): void {
    for (const shape of shapes) this.batch(parent).glow.push(this.painted(hex, shape));
  }

  /** Make the meshes. Each part gets one for all its lit shapes and one for all its lamps. */
  build(lit: THREE.Material, glow: THREE.Material): void {
    for (const [parent, batch] of this.batches) {
      if (batch.lit.length) {
        const mesh = new THREE.Mesh(mergeGeometries(batch.lit), lit);
        mesh.castShadow = true;
        parent.add(mesh);
      }
      if (batch.glow.length) parent.add(new THREE.Mesh(mergeGeometries(batch.glow), glow));
      for (const shape of [...batch.lit, ...batch.glow]) shape.dispose();
    }
  }
}

/**
 * The paint for everything the sun lights, and the paint for lamps. Flat faces throughout.
 * A little of each colour is added whatever the light, so the side in shade keeps its
 * colour and does not go to mud.
 */
export function toyPaints(shadeLift = 0.14): { lit: THREE.MeshLambertMaterial; glow: THREE.MeshBasicMaterial } {
  const lit = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const lift = { value: shadeLift };
  lit.onBeforeCompile = (shader) => {
    shader.uniforms.shadeLift = lift;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float shadeLift;')
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += diffuseColor.rgb * shadeLift;',
      );
  };
  return { lit, glow: new THREE.MeshBasicMaterial({ vertexColors: true }) };
}

/** The see-through blur of a turning propeller or rotor. */
export function blurPaint(color: number, opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide });
}
