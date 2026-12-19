import type * as THREE from 'three';
import type { Controls } from '../input.ts';
import type { World } from '../world/world.ts';

export type FlyerKind = 'plane' | 'heli';

/** What the game needs from anything the player can fly. */
export interface Flyer {
  readonly kind: FlyerKind;
  /** Everything that belongs to the aircraft; add it to the scene. */
  readonly group: THREE.Object3D;
  /**
   * The solid parts, each of which moves as one piece: the airframe, and anything that hangs from it.
   * Copies of them hide the smoke and flames that are behind the aircraft.
   */
  readonly solids: readonly THREE.Object3D[];
  readonly pos: THREE.Vector3;
  /** Direction the nose points. */
  readonly forward: THREE.Vector3;
  /** Velocity in m/s. */
  readonly vel: THREE.Vector3;
  /** Where released water leaves the aircraft. */
  readonly dropPoint: THREE.Vector3;
  /** How widely released water fans out sideways, in m/s. */
  readonly dropSpread: number;
  /** Distance from `pos` down to the lowest solid part. */
  readonly belly: number;
  yaw: number;
  pitch: number;
  roll: number;
  /** Airspeed in m/s. */
  speed: number;
  /** Engine power, 0 to 1. */
  throttle: number;
  water: number;
  readonly capacity: number;
  /** Vertical speed in m/s. */
  vspeed: number;
  /** Height of the lowest solid part above the ground or water. */
  clearance: number;
  onWater: boolean;
  /** Taking on water right now. */
  scooping: boolean;
  stalled: boolean;
  outOfArea: boolean;
  crashed: boolean;
  crashReason: string;
  /** Litres let go this frame. */
  released: number;
  /** Short prompt for the water gauge while refilling, such as "LOWER". Empty when there is nothing to say. */
  fillNote: string;
  place(x: number, y: number, z: number, yaw: number): void;
  /**
   * On show before a mission: keep the propellers or rotors turning and sway a little, where
   * it was placed. It leaves nothing behind that the first `update` does not set again.
   */
  show(dt: number): void;
  update(dt: number, c: Controls, world: World): void;
}
