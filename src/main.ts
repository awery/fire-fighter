import * as THREE from 'three';
import { Aircraft } from './aircraft/aircraft.ts';
import type { Flyer, FlyerKind } from './aircraft/flyer.ts';
import { Helicopter } from './aircraft/helicopter.ts';
import { GameAudio } from './audio.ts';
import { angleDelta, clamp, damp, lerp, mulberry32, smoothstep } from './core/math.ts';
import { Effects, WATER_FALL } from './fx/effects.ts';
import { Input, labelKeys, type Look } from './input.ts';
import { FxLayer } from './render/fxLayer.ts';
import { portrait } from './render/portrait.ts';
import { Environment, Trees, VillageView } from './render/scenery.ts';
import { TerrainView, computeBaseColors } from './render/terrain.ts';
import { FIRE, FireSim } from './sim/fire.ts';
import { Hud, type Tone } from './ui/hud.ts';
import { Menu } from './ui/menu.ts';
import { CELL, SCOOP_DEPTH, generateWorld, heightAt } from './world/world.ts';

/** Reinforcements arrive after this many seconds; holding the village until then is a (lesser) success. */
const TIME_LIMIT = 14 * 60;
/** Lose this many houses and the mission fails. */
const HOUSES_TO_FAIL = 5;
/** Once this few nodes are still burning, ground crews finish the job. */
const CREW_THRESHOLD = 5;

type State = 'briefing' | 'playing' | 'paused' | 'ended';
/** How a mission ends: the fire out, relieved when time runs out, the village lost, or the aircraft. */
type Outcome = 'out' | 'relieved' | 'village' | 'crashed';
interface Ending {
  outcome: Outcome;
  title: string;
  text: string;
}

const params = new URLSearchParams(location.search);
const seed = Number(params.get('seed')) || 11;

// --- World and simulation ---------------------------------------------------
const world = generateWorld(seed);
const fire = new FireSim(world, mulberry32(seed * 7919 + 1));
fire.igniteArea(world.fireStart.x, world.fireStart.z, 45);
for (let i = 0; i < 60 / FIRE.tick; i++) fire.tick(FIRE.tick); // the fire has a minute's head start

// --- Rendering --------------------------------------------------------------
const canvas = document.getElementById('game') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(58, 1, 4, 16000);
const env = new Environment(scene);
const baseColors = computeBaseColors(world);
const terrain = new TerrainView(world, baseColors);
const trees = new Trees(world);
const village = new VillageView(world);
const crafts: Record<FlyerKind, Flyer> = { plane: new Aircraft(), heli: new Helicopter() };
/** The aircraft the player is flying. Chosen on the briefing screen. */
let craft: Flyer = crafts.plane;
scene.add(terrain.mesh, trees.mesh, village.group, crafts.plane.group, crafts.heli.group);

// Particles are drawn separately at low resolution (see FxLayer). The terrain and copies of the
// aircraft's solid parts stand in there, so smoke behind a hill, the aircraft or its bucket stays hidden.
const fxLayer = new FxLayer(env.horizon, env.fog);
const fx = new Effects(fxLayer.scene, world, fire);
fxLayer.addOccluder(new THREE.Mesh(terrain.mesh.geometry));
const ghosts: { flyer: Flyer; part: THREE.Object3D; copy: THREE.Object3D }[] = [];
for (const flyer of Object.values(crafts)) {
  for (const part of flyer.solids) {
    const copy = part.clone();
    for (const o of [...copy.children]) {
      // Keep only what is solid: the see-through propeller and rotor discs must not hide anything.
      if (!(o instanceof THREE.Mesh)) copy.remove(o);
    }
    copy.matrixAutoUpdate = false;
    fxLayer.addOccluder(copy);
    ghosts.push({ flyer, part, copy });
  }
}

// Ring on the ground showing where water released now would land, with a dot at its centre.
// A dark edge keeps it readable over smoke, sand and flames.
const RETICLE_RADIUS = 16;
const reticle = new THREE.Group();
const reticleInk = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false, fog: false });
{
  const edge = new THREE.MeshBasicMaterial({ color: 0x0b1014, transparent: true, opacity: 0.55, depthTest: false, fog: false });
  const flat = (geo: THREE.BufferGeometry, mat: THREE.Material, order: number) => {
    const m = new THREE.Mesh(geo.rotateX(-Math.PI / 2), mat);
    m.renderOrder = order;
    reticle.add(m);
  };
  flat(new THREE.RingGeometry(12.2, RETICLE_RADIUS + 0.8, 56), edge, 0);
  flat(new THREE.CircleGeometry(2.6, 20), edge, 0);
  flat(new THREE.RingGeometry(13, RETICLE_RADIUS, 56), reticleInk, 1);
  flat(new THREE.CircleGeometry(1.8, 20), reticleInk, 1);
}
reticle.visible = false;
fxLayer.overlay.add(reticle);

const hud = new Hud(world, baseColors);
const menu = new Menu();
const input = new Input();
const audio = new GameAudio();
void labelKeys(document);

for (const c of Object.values(crafts)) c.place(world.start.x, world.start.y, world.start.z, world.start.yaw);

function selectCraft(kind: FlyerKind): void {
  craft = crafts[kind];
  crafts.plane.group.visible = kind === 'plane';
  crafts.heli.group.visible = kind === 'heli';
  hud.setAircraft(kind);
  menu.pick(kind);
  try {
    localStorage.setItem('craft', kind);
  } catch {
    // Not remembered; still applies for this session.
  }
}

function syncFireVisuals(): void {
  const changed = fire.takeChanged();
  terrain.refresh(changed, fire);
  trees.refresh(changed, fire);
  hud.refreshMap(changed, fire);
}
syncFireVisuals();

let state: State = 'briefing';

/**
 * On the title screen the menu has the left of the window, so the aircraft on show is drawn
 * to the right of the middle, and a little above it. Everywhere else the view is centred.
 */
function frameView(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (state === 'briefing' && w > 820 && w > h) camera.setViewOffset(w, h, -0.2 * w, 0.09 * h, w, h);
  else camera.clearViewOffset();
}

function resize(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  const buffer = renderer.getDrawingBufferSize(new THREE.Vector2());
  fxLayer.setSize(buffer.x, buffer.y);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  frameView();
}
window.addEventListener('resize', resize);
resize();

// --- Mission state ----------------------------------------------------------
let elapsed = 0;
let drops = 0;
let wasDropping = false;
/** After a drop: seconds until its result is reported, and the quench count when it began. */
let dropReport = -1;
let quenchedBefore = 0;
let endTimer = -1;
let pendingEnd: Ending | null = null;
/** The press that started or resumed the mission is still down: it must not also let water go. */
let holdFire = false;
/** How far round the aircraft the title screen's camera has gone, in radians. */
let orbit = 0;
const told = new Set<string>();
let houseAlarm = 0;

function tellOnce(key: string, text: string, seconds = 7): void {
  if (told.has(key)) return;
  told.add(key);
  hud.toast(text, seconds);
}

function clockText(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

// --- Records ----------------------------------------------------------------
/** The best mission flown with an aircraft on this map: its stars, and how long it took, in seconds. */
interface Best {
  stars: number;
  time: number;
}

function readBest(kind: FlyerKind): Best | null {
  try {
    const best: unknown = JSON.parse(localStorage.getItem(`best:${seed}:${kind}`) ?? 'null');
    if (best && typeof best === 'object' && 'stars' in best && 'time' in best) {
      const { stars, time } = best;
      if (typeof stars === 'number' && typeof time === 'number') return { stars: clamp(Math.round(stars), 0, 3), time };
    }
  } catch {
    // No storage, or nothing usable in it.
  }
  return null;
}

function bestText(best: Best | null): string {
  return best ? `Best ${'★'.repeat(best.stars)}${'☆'.repeat(3 - best.stars)} ${clockText(best.time)}` : '';
}

// --- Menus (title, pause, results) ------------------------------------------
menu.setGoals(HOUSES_TO_FAIL, TIME_LIMIT);
for (const kind of ['plane', 'heli'] as const) {
  // The airframe, seen from in front and to its left.
  const picture = portrait(renderer, crafts[kind].solids[0], 640, 360, new THREE.Vector3(25, 9, 33), new THREE.Vector3(0, 1.2, -0.8), 19);
  menu.describe(kind, crafts[kind].capacity, picture, bestText(readBest(kind)));
}
{
  let remembered: string | null = null;
  try {
    remembered = localStorage.getItem('craft');
  } catch {
    // No storage: start with the water bomber.
  }
  const wanted = params.get('craft') ?? remembered;
  selectCraft(wanted === 'heli' ? 'heli' : 'plane');
}
menu.showTitle();

menu.onPick = (kind) => {
  if (state === 'briefing') selectCraft(kind);
};
menu.onStart = () => {
  if (state !== 'briefing') return;
  audio.start();
  menu.hide();
  hud.show(true);
  state = 'playing';
  snapCamera = true;
  holdFire = true;
  frameView();
  hud.banner('Mission start', 'Protect the village', 'plain', 2.2);
  hud.toast(
    craft.kind === 'heli'
      ? 'Follow the smoke. Tilt forward to fly; over the flames, hold Space to release — the white ring shows where the water will land.'
      : 'Follow the smoke. Fly over the flames and hold Space to drop — the white ring shows where the water will land.',
    9,
  );
};
menu.onResume = () => {
  if (state !== 'paused') return;
  audio.start();
  menu.hide();
  state = 'playing';
  holdFire = true;
};
menu.onQuit = menu.onAgain = () => location.reload();

function pause(): void {
  if (state !== 'playing') return;
  state = 'paused';
  audio.update(0, 0, false, false, false);
  menu.showPause();
}
window.addEventListener('blur', pause);

/** The mission is over: say so across the screen now, and show the results after `delay` seconds. */
function endMission(ending: Ending, tone: Tone, delay: number): void {
  endTimer = delay;
  pendingEnd = ending;
  hud.banner(ending.title, '', tone, delay + 1);
}

function finish(ending: Ending): void {
  state = 'ended';
  reticle.visible = false;
  hud.clearMessages();
  audio.update(0, 0, false, false, false);
  const total = world.houses.length;
  const failed = ending.outcome === 'village' || ending.outcome === 'crashed';
  // A star for still having a village at the end, one for putting the fire out, and one for losing no house.
  const stars = failed ? 0 : 1 + (ending.outcome === 'out' ? 1 : 0) + (village.lost === 0 ? 1 : 0);
  let best = false;
  if (stars > 0) {
    const before = readBest(craft.kind);
    best = !before || stars > before.stars || (stars === before.stars && elapsed < before.time);
    if (best) {
      try {
        localStorage.setItem(`best:${seed}:${craft.kind}`, JSON.stringify({ stars, time: Math.floor(elapsed) }));
      } catch {
        // Not remembered.
      }
    }
  }
  menu.showResults({
    stars,
    failed,
    title: ending.title,
    text: ending.text,
    best,
    stats: [
      [`${total - village.lost} / ${total}`, 'houses standing'],
      [`${((fire.scorched * CELL * CELL) / 10000).toFixed(1)} ha`, 'burnt'],
      [clockText(elapsed), 'mission time'],
      [String(drops), 'drops'],
      [`${Math.round(fx.litresOnTarget / 1000)} m³`, 'water on target'],
    ],
  });
}

// --- Camera -----------------------------------------------------------------
const camPos = new THREE.Vector3();
const tmp = new THREE.Vector3();
const ringEdge = new THREE.Vector3();
let snapCamera = true;
/** How far the camera has pulled back to keep the aiming ring in view; 1 is the normal distance. */
let camZoom = 1;
/** Extra downward tilt, in radians, for the same purpose. */
let camTilt = 0;
/** The lowest the ring may sit on screen (-1 is the bottom edge) so the water gauge does not cover it. */
const RING_LOWEST = -0.64;
/** The horizon never goes higher on screen than this (+1 is the top edge), so the way ahead stays in view. */
const HORIZON_HIGHEST = 0.86;
/**
 * Where the camera sits and looks, per aircraft, in metres.
 * `aimUntil`: the camera works to keep the aiming ring on screen up to the first height above the target,
 * and gives up by the second; water released from higher than that mostly evaporates on the way down.
 * `side` and `front`: how far away and how high the camera is when the player looks at the aircraft from
 * there, and `lookBelowAside` how far below the aircraft it then aims, which keeps the helicopter's bucket in view.
 */
const CHASE = {
  plane: {
    back: 46,
    up: 17,
    lookAhead: 45,
    lookBelow: 14,
    follow: 5,
    maxZoom: 1.3,
    aimUntil: [110, 170],
    side: { away: 42, up: 5 },
    front: { away: 44, up: 8 },
    lookBelowAside: 0,
  },
  heli: {
    back: 32,
    up: 11,
    lookAhead: 22,
    lookBelow: 10,
    follow: 3.5,
    maxZoom: 3,
    aimUntil: [90, 130],
    side: { away: 40, up: 2 },
    front: { away: 40, up: 5 },
    lookBelowAside: 5,
  },
};
/** How far round the aircraft from behind the camera goes for each look, in radians. Positive is towards its right. */
const LOOK_ANGLE: Record<Look, number> = { left: -Math.PI / 2, front: Math.PI, right: Math.PI / 2 };
/** How fast the camera swings round to a new look, per second. */
const LOOK_SWING = 5;
/** Looking from the side or the front, the camera keeps station on the aircraft this much more tightly, per second. */
const LOOK_GRIP = 25;
/** How far round the aircraft from behind the camera is now, in radians. */
let camAround = 0;

/** Angle below the horizontal of the line from one point to another. */
function angleDown(from: THREE.Vector3, to: THREE.Vector3): number {
  return Math.atan2(from.y - to.y, Math.hypot(to.x - from.x, to.z - from.z));
}

/** How far the camera has left the chase view: 0 behind the aircraft, 1 once it is level with it or ahead of it. */
function lookAside(): number {
  return Math.min(1, Math.abs(camAround) / (Math.PI / 2));
}

/** Where the camera wants to be: behind and above the aircraft, or round to its side or its front. Result in `tmp`. */
function cameraSpot(zoom: number): THREE.Vector3 {
  const view = CHASE[craft.kind];
  const aside = lookAside();
  // 0 level with the aircraft, 1 dead ahead of it.
  const ahead = clamp(Math.abs(camAround) / (Math.PI / 2) - 1, 0, 1);
  const away = lerp(lerp(view.back * zoom, view.side.away, aside), view.front.away, ahead);
  const up = lerp(lerp(view.up, view.side.up, aside), view.front.up, ahead);
  // From behind, the aeroplane's camera follows its climbs and dives a little; the helicopter's only follows its heading.
  const p = craft.kind === 'heli' ? 0 : craft.pitch * 0.45 * (1 - aside);
  const heading = craft.yaw + camAround;
  tmp.set(Math.sin(heading) * Math.cos(p), Math.sin(p), Math.cos(heading) * Math.cos(p));
  tmp.multiplyScalar(-away).add(craft.pos);
  tmp.y += up;
  return tmp;
}

/** The edge of the aiming ring nearest to a camera at `from`. Result in `ringEdge`. */
function nearRingEdge(from: THREE.Vector3): THREE.Vector3 {
  const dx = from.x - impact.x;
  const dz = from.z - impact.z;
  const d = Math.hypot(dx, dz) || 1;
  const r = Math.min(RETICLE_RADIUS * reticle.scale.x, d * 0.8);
  return ringEdge.set(impact.x + (dx / d) * r, impact.y, impact.z + (dz / d) * r);
}

function updateChaseCamera(dt: number, look: Look | null): void {
  const view = CHASE[craft.kind];
  // Swing round the aircraft to the side the player asks for, by the shorter way.
  const around = look ? LOOK_ANGLE[look] : 0;
  camAround = snapCamera ? around : camAround + angleDelta(camAround, around) * (1 - Math.exp(-LOOK_SWING * dt));
  camAround = angleDelta(0, camAround);
  const aside = lookAside();

  const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const below = Math.atan(-RING_LOWEST * half);
  // The steepest the camera may look down while the horizon is still on screen.
  const steepest = Math.atan(HORIZON_HIGHEST * half);
  // 1 while low enough for a drop to be worth aiming, 0 from high up. Only the view from behind frames the aiming ring.
  const aiming = smoothstep(view.aimUntil[1], view.aimUntil[0], craft.pos.y - impact.y) * (1 - aside);

  // The horizon and the aiming ring must both fit on screen. In a hover the ring is straight below,
  // too far down for that, so the camera backs away until it fits.
  const tooLow = (zoom: number) => {
    const spot = cameraSpot(zoom);
    return angleDown(spot, nearRingEdge(spot)) - below > steepest;
  };
  let zoom = 1;
  if (aiming > 0 && tooLow(1)) {
    let lo = 1;
    zoom = view.maxZoom;
    for (let i = 0; i < 6 && !tooLow(zoom); i++) {
      const mid = (lo + zoom) / 2;
      if (tooLow(mid)) lo = mid;
      else zoom = mid;
    }
  }
  zoom = 1 + (zoom - 1) * aiming;
  camZoom = snapCamera ? zoom : damp(camZoom, zoom, 2.5, dt);

  cameraSpot(camZoom);
  if (snapCamera) camPos.copy(tmp);
  else camPos.lerp(tmp, 1 - Math.exp(-(view.follow + LOOK_GRIP * aside) * dt));
  const floor = Math.max(heightAt(world, camPos.x, camPos.z), 0) + 3;
  if (camPos.y < floor) camPos.y = floor;
  camera.position.copy(camPos);
  camera.up.set(0, 1, 0);

  // From behind, the camera aims a little below the aircraft, at the ground ahead. It tilts further down
  // when the ring would otherwise drop off the bottom of the screen, but never so far that the horizon is lost.
  // From the side or the front it aims at the aircraft itself.
  tmp.copy(craft.pos).addScaledVector(craft.forward, view.lookAhead * (1 - aside));
  tmp.y -= lerp(view.lookBelow, view.lookBelowAside, aside);
  const usual = angleDown(camPos, tmp);
  const wanted = Math.min(angleDown(camPos, nearRingEdge(camPos)) - below, steepest);
  const tilt = Math.max(0, wanted - usual) * aiming;
  camTilt = snapCamera ? tilt : damp(camTilt, tilt, 3, dt);
  tmp.y = camPos.y - Math.hypot(tmp.x - camPos.x, tmp.z - camPos.z) * Math.tan(usual + camTilt);
  camera.lookAt(tmp);
  if (craft.kind === 'plane') camera.rotateZ(-craft.roll * 0.22 * (1 - aside));
  snapCamera = false;
}

/** How the aircraft is shown on the title screen, in metres: how far off the camera circles it, how far above it, and how far below it the camera aims. */
const SHOW = {
  plane: { away: 40, up: 7, below: 0 },
  heli: { away: 40, up: 3, below: 5.5 },
};

/** The title screen's camera circles the chosen aircraft slowly, starting ahead of it and to its left. */
function updateShowCamera(dt: number): void {
  orbit += dt * 0.2;
  const show = SHOW[craft.kind];
  const around = craft.yaw + 0.75 + orbit;
  camera.position.set(craft.pos.x + Math.sin(around) * show.away, craft.pos.y + show.up, craft.pos.z + Math.cos(around) * show.away);
  camera.up.set(0, 1, 0);
  camera.lookAt(craft.pos.x, craft.pos.y - show.below, craft.pos.z);
}

// --- Aiming ring ------------------------------------------------------------
/** Where water released now would land. The camera keeps this in view even while the ring itself is hidden. */
const impact = new THREE.Vector3();

function updateReticle(): void {
  // Hidden while refilling or sitting on the ground: there is nothing to aim at, and it would circle the aircraft.
  const show = craft.water > 0 && !craft.onWater && !craft.crashed && !craft.scooping && craft.fillNote === '' && craft.clearance > 1;
  reticle.visible = false;
  reticle.scale.setScalar(craft.kind === 'heli' ? 0.7 : 1);
  let { x, y, z } = craft.dropPoint;
  let vx = craft.vel.x;
  let vy = craft.vel.y - 4;
  let vz = craft.vel.z;
  const h = 0.1;
  const keep = Math.exp(-WATER_FALL.drag * h);
  const keepY = Math.exp(-WATER_FALL.dragY * h);
  for (let i = 0; i < 250; i++) {
    vx *= keep;
    vz *= keep;
    vy = (vy - WATER_FALL.gravity * h) * keepY;
    x += vx * h;
    y += vy * h;
    z += vz * h;
    const g = Math.max(heightAt(world, x, z), 0);
    if (y < g) {
      impact.set(x, g + 2, z);
      reticle.position.copy(impact);
      reticle.visible = show;
      reticleInk.color.setHex(craft.released > 0 ? 0x7fd8ff : 0xffffff);
      return;
    }
  }
  impact.set(x, Math.max(heightAt(world, x, z), 0) + 2, z);
}

// --- Warnings ---------------------------------------------------------------
function currentWarning(): string {
  if (craft.crashed) return '';
  if (craft.stalled) return 'STALL — nose down, more throttle';
  // Where the aircraft will be in a couple of seconds, against the ground there.
  const heli = craft.kind === 'heli';
  const ahead = 2.5;
  const ax = craft.pos.x + craft.vel.x * ahead;
  const az = craft.pos.z + craft.vel.z * ahead;
  const ay = craft.pos.y - craft.belly + craft.vel.y * ahead;
  const ground = heightAt(world, ax, az);
  const gentleWaterApproach = ground < SCOOP_DEPTH && craft.vspeed > -11;
  // A helicopter creeping about near the ground is doing it on purpose, and it has to clear the treetops.
  const moving = !heli || craft.speed > 12;
  const margin = heli && ground > 0 ? 14 : 6;
  if (moving && !craft.onWater && !gentleWaterApproach && ay < Math.max(ground, 0) + margin) {
    return heli ? 'CLIMB' : 'PULL UP';
  }
  if (craft.outOfArea) return 'Leaving the mission area — turn back';
  return '';
}

// --- Game step --------------------------------------------------------------
function stepGame(dt: number): void {
  if (input.wasPressed('KeyP') || input.wasPressed('Escape') || input.wasPressed('KeyH') || input.padPressed(9)) {
    pause();
    return;
  }
  if (input.wasPressed('KeyM')) {
    audio.toggleMute();
    hud.pop(audio.muted ? 'SOUND OFF' : 'SOUND ON', 'plain', 1.2);
  }
  if (input.wasPressed('KeyI') && craft.kind === 'plane') {
    input.toggleInvert();
    hud.toast(input.invertPitch ? 'Pitch swapped: Up now raises the nose.' : 'Pitch back to default: Down raises the nose.', 4);
  }

  elapsed += dt;
  const controls = input.read(craft.kind === 'plane');
  if (holdFire && controls.drop) controls.drop = false;
  else holdFire = false;
  craft.update(dt, controls, world);
  updateReticle(); // before the camera moves, which frames the ring
  fire.step(dt);
  syncFireVisuals();
  fx.update(dt, craft);

  const dropping = craft.released > 0;
  if (dropping && !wasDropping) {
    drops++;
    if (dropReport < 0) quenchedBefore = fire.quenched;
  }
  if (dropping) dropReport = 7; // long enough for the last of the water to reach the ground
  wasDropping = dropping;
  if (dropReport >= 0 && !dropping) {
    dropReport -= dt;
    if (dropReport < 0) {
      const out = fire.quenched - quenchedBefore;
      const area = ((out * CELL * CELL) / 10000).toFixed(1);
      if (out >= 8) hud.pop(`GOOD DROP! ${area} ha OUT`, 'good', 3);
      else if (out > 0) hud.pop(`${area} ha OUT`, 'plain');
      else {
        hud.pop('MISSED!', 'bad');
        hud.toast('That drop missed the flames. Fly along the burning edge, lower if you can.', 5);
      }
    }
  }

  // Houses.
  for (const house of village.update(fire)) {
    fx.explode(new THREE.Vector3(house.x, house.y, house.z));
    hud.pop('HOUSE LOST', 'bad', 3);
    hud.toast(`A house has burned down. ${world.houses.length - village.lost} still standing.`, 5);
  }
  houseAlarm -= dt;
  if (village.alight > 0 && houseAlarm <= 0) {
    hud.pop('HOUSE ON FIRE!', 'bad', 3);
    hud.toast('A house is on fire! Water on it now can still save it.', 5);
    houseAlarm = 25;
  }

  // Hints, each shown once.
  if (craft.kind === 'heli') {
    if (craft.water <= 0) tellOnce('empty', 'Bucket empty. Hover over the lake or the sea and descend until the bucket is under water.', 9);
    if (craft.scooping) tellOnce('scoop', 'Filling. Hold the hover until the bucket is full.', 5);
    if (craft.water >= craft.capacity && told.has('scoop')) tellOnce('full', 'Bucket full. Climb away and head back to the fire; it flies slower with the load.', 7);
  } else {
    if (craft.water <= 0) tellOnce('empty', 'Tanks empty. Refill on the lake or the sea: descend gently, wings level, and skim the surface.', 9);
    if (craft.scooping) tellOnce('scoop', 'Scooping. Hold it steady until the tanks are full.', 5);
    if (craft.onWater && craft.water >= craft.capacity) tellOnce('full', 'Tanks full. The aircraft is heavy now: add throttle, ease the nose up and head back to the fire.', 8);
  }

  if (craft.crashed) {
    if (endTimer < 0) {
      fx.explode(craft.pos);
      endMission({ outcome: 'crashed', title: 'Aircraft lost', text: `${craft.crashReason}. The fire is still burning.` }, 'bad', 2.2);
    }
    camera.lookAt(craft.pos);
  } else {
    updateChaseCamera(dt, input.look());
    if (endTimer < 0) {
      const total = world.houses.length;
      if (village.lost >= HOUSES_TO_FAIL) {
        endMission(
          { outcome: 'village', title: 'Village lost', text: `${village.lost} of ${total} houses burned down before the fire could be stopped.` },
          'bad',
          2.5,
        );
      } else if (fire.burnCount <= CREW_THRESHOLD && elapsed > 3) {
        fire.extinguishAll();
        const clean = village.lost === 0;
        endMission(
          {
            outcome: 'out',
            title: clean ? 'Village saved!' : 'Fire out!',
            text: clean
              ? 'The fire is out, and ground crews are mopping up the last embers. Every house is still standing.'
              : `The fire is out, and ground crews are mopping up the last embers. ${village.lost} ${village.lost === 1 ? 'house was' : 'houses were'} lost.`,
          },
          'good',
          2.5,
        );
      } else if (elapsed >= TIME_LIMIT) {
        endMission(
          {
            outcome: 'relieved',
            title: 'Line held!',
            text: 'Reinforcements have arrived: you held on long enough for more aircraft and ground crews to take over. The fire is not out yet, but the village is still there.',
          },
          'good',
          2.2,
        );
      }
    }
  }

  hud.setWarning(currentWarning());
  hud.update(dt, craft, fire, world.houses.length - village.lost, village.alight, world.houses.length, TIME_LIMIT - elapsed);
  audio.update(craft.throttle, craft.speed, craft.onWater || craft.scooping, dropping, !craft.crashed, craft.kind === 'heli');

  if (endTimer >= 0) {
    endTimer -= dt;
    if (endTimer <= 0 && pendingEnd) finish(pendingEnd);
  }
}

// --- Main loop --------------------------------------------------------------
let last = performance.now();
function frame(now: number): void {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  if (state === 'playing') {
    stepGame(dt);
  } else {
    if (state === 'briefing') {
      if (input.wasPressed('ArrowLeft') || input.wasPressed('KeyA') || input.padPressed(14)) selectCraft('plane');
      if (input.wasPressed('ArrowRight') || input.wasPressed('KeyD') || input.padPressed(15)) selectCraft('heli');
      craft.show(dt);
      updateShowCamera(dt);
      fx.update(dt, null);
    } else if (state === 'ended') {
      syncFireVisuals();
      fx.update(dt, null);
    }
    // Enter, or A or Start on a gamepad, goes on from any menu; the pause keys also end the pause.
    const unpause = state === 'paused' && (input.wasPressed('KeyP') || input.wasPressed('Escape'));
    if (unpause || input.wasPressed('Enter') || input.padPressed(0) || input.padPressed(9)) menu.confirm();
  }
  env.update(state === 'paused' ? 0 : dt, camera, craft.pos, world.wind);
  // The stand-ins that hide particles behind the aircraft follow its real parts.
  for (const { flyer, part, copy } of ghosts) {
    copy.visible = flyer === craft && craft.group.visible;
    if (!copy.visible) continue;
    part.updateWorldMatrix(true, false);
    copy.matrix.copy(part.matrixWorld);
    copy.matrixWorldNeedsUpdate = true;
  }
  // Thick smoke around the camera greys out the view a little.
  fxLayer.haze = damp(fxLayer.haze, fx.smokeAt(camera.position) * 0.4, 4, dt);
  fxLayer.render(renderer, scene, camera);
  input.endFrame();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

if (import.meta.env.DEV) {
  // Handy in the browser console while developing.
  const game = { world, fire, fx, fxLayer, village, camera, scene, renderer, hud, menu, reticle, crafts, selectCraft };
  Object.defineProperty(game, 'plane', { get: () => craft });
  Object.assign(window, { game });
}
