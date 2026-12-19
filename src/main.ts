import * as THREE from 'three';
import { Aircraft } from './aircraft/aircraft.ts';
import type { Flyer, FlyerKind } from './aircraft/flyer.ts';
import { Helicopter } from './aircraft/helicopter.ts';
import { GameAudio } from './audio.ts';
import { angleDelta, clamp, damp, lerp, mulberry32, smoothstep } from './core/math.ts';
import { Effects, WATER_FALL } from './fx/effects.ts';
import { Input, labelKeys, type Look } from './input.ts';
import { FxLayer } from './render/fxLayer.ts';
import { Environment, Trees, VillageView } from './render/scenery.ts';
import { TerrainView, computeBaseColors } from './render/terrain.ts';
import { FIRE, FireSim } from './sim/fire.ts';
import { Hud } from './ui/hud.ts';
import { CELL, SCOOP_DEPTH, generateWorld, heightAt } from './world/world.ts';

/** Reinforcements arrive after this many seconds; holding the village until then is a (lesser) success. */
const TIME_LIMIT = 14 * 60;
/** Lose this many houses and the mission fails. */
const HOUSES_TO_FAIL = 5;
/** Once this few nodes are still burning, ground crews finish the job. */
const CREW_THRESHOLD = 5;

type State = 'briefing' | 'playing' | 'paused' | 'ended';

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

// Particles are drawn separately at low resolution (see FxLayer). The terrain and a copy of
// the aircraft stand in as solid shapes there, so smoke behind a hill or the aircraft stays hidden.
const fxLayer = new FxLayer(env.horizon, env.fog);
const fx = new Effects(fxLayer.scene, world, fire);
fxLayer.addOccluder(new THREE.Mesh(terrain.mesh.geometry));
const ghosts = {} as Record<FlyerKind, THREE.Object3D>;
for (const kind of ['plane', 'heli'] as const) {
  const ghost = crafts[kind].solid.clone();
  for (const o of [...ghost.children]) {
    // Keep only the solid parts: the see-through propeller and rotor discs must not hide anything.
    if (!(o instanceof THREE.Mesh)) ghost.remove(o);
  }
  ghost.matrixAutoUpdate = false;
  fxLayer.addOccluder(ghost);
  ghosts[kind] = ghost;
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
const input = new Input();
const audio = new GameAudio();
void labelKeys(document);

for (const c of Object.values(crafts)) c.place(world.start.x, world.start.y, world.start.z, world.start.yaw);

function selectCraft(kind: FlyerKind): void {
  craft = crafts[kind];
  crafts.plane.group.visible = kind === 'plane';
  crafts.heli.group.visible = kind === 'heli';
  hud.setAircraft(kind);
  document.querySelectorAll<HTMLElement>('.craft').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.craft === kind)));
  document.querySelectorAll<HTMLElement>('[data-for]').forEach((e) => (e.hidden = e.dataset.for !== kind));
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

function resize(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  const buffer = renderer.getDrawingBufferSize(new THREE.Vector2());
  fxLayer.setSize(buffer.x, buffer.y);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// --- Mission state ----------------------------------------------------------
let state: State = 'briefing';
let elapsed = 0;
let drops = 0;
let wasDropping = false;
/** After a drop: seconds until its result is reported, and the quench count when it began. */
let dropReport = -1;
let quenchedBefore = 0;
let endTimer = -1;
let pendingEnd: { title: string; text: string } | null = null;
let orbit = 0;
const told = new Set<string>();
let houseAlarm = 0;

function tellOnce(key: string, text: string, seconds = 7): void {
  if (told.has(key)) return;
  told.add(key);
  hud.toast(text, seconds);
}

// --- Overlay (briefing, pause, results) -------------------------------------
const overlay = document.getElementById('overlay') as HTMLElement;
const oTitle = document.getElementById('o-title') as HTMLElement;
const oText = document.getElementById('o-text') as HTMLElement;
const oStats = document.getElementById('o-stats') as HTMLElement;
const oControls = document.getElementById('o-controls') as HTMLElement;
const oButton = document.getElementById('o-button') as HTMLButtonElement;
const oChoice = document.getElementById('o-choice') as HTMLElement;

function showOverlay(title: string, text: string, button: string, controls: boolean, stats?: [string, string][], choice = false): void {
  oChoice.hidden = !choice;
  oTitle.textContent = title;
  oText.textContent = text;
  oText.hidden = text === '';
  oButton.textContent = button;
  oControls.hidden = !controls;
  oStats.hidden = !stats;
  if (stats) {
    oStats.replaceChildren(
      ...stats.map(([value, label]) => {
        const box = document.createElement('div');
        const b = document.createElement('b');
        b.textContent = value;
        const s = document.createElement('span');
        s.textContent = label;
        box.append(b, s);
        return box;
      }),
    );
  }
  overlay.hidden = false;
  oButton.focus();
}

showOverlay(
  'Fire Fighter',
  `A wildfire is burning in the forest and the wind is pushing it toward the village. Choose your aircraft, drop water on the flames, refill on the lake or the sea, and stop the fire before it reaches the houses. Reinforcements arrive in ${TIME_LIMIT / 60} minutes.`,
  'Start mission',
  true,
  undefined,
  true,
);

oChoice.addEventListener('click', (e) => {
  const button = (e.target as HTMLElement).closest<HTMLElement>('.craft');
  if (button && state === 'briefing') selectCraft(button.dataset.craft === 'heli' ? 'heli' : 'plane');
});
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

oButton.addEventListener('click', () => {
  if (state === 'briefing') {
    audio.start();
    overlay.hidden = true;
    hud.show(true);
    state = 'playing';
    snapCamera = true;
    hud.toast(
      craft.kind === 'heli'
        ? 'Follow the smoke. Tilt forward to fly; over the flames, hold Space to release — the white ring shows where the water will land.'
        : 'Follow the smoke. Fly over the flames and hold Space to drop — the white ring shows where the water will land.',
      9,
    );
  } else if (state === 'paused') {
    audio.start();
    overlay.hidden = true;
    state = 'playing';
  } else if (state === 'ended') {
    location.reload();
  }
});

function pause(): void {
  if (state !== 'playing') return;
  state = 'paused';
  audio.update(0, 0, false, false, false);
  showOverlay('Paused', '', 'Resume', true);
}
window.addEventListener('blur', pause);

function finish(title: string, text: string): void {
  state = 'ended';
  reticle.visible = false;
  hud.setWarning('');
  audio.update(0, 0, false, false, false);
  const total = world.houses.length;
  const mins = Math.floor(elapsed / 60);
  const secs = String(Math.floor(elapsed % 60)).padStart(2, '0');
  showOverlay(title, text, 'Fly again', false, [
    [`${total - village.lost} / ${total}`, 'houses standing'],
    [`${((fire.scorched * CELL * CELL) / 10000).toFixed(1)} ha`, 'burnt'],
    [`${mins}:${secs}`, 'mission time'],
    [String(drops), 'drops'],
    [`${Math.round(fx.litresOnTarget / 1000)} m³`, 'water on target'],
  ]);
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

function updateOrbitCamera(dt: number): void {
  orbit += dt * 0.06;
  const cx = world.fireStart.x;
  const cz = world.fireStart.z;
  const cy = heightAt(world, cx, cz);
  camera.position.set(cx + Math.cos(orbit) * 750, cy + 330, cz + Math.sin(orbit) * 750);
  camera.up.set(0, 1, 0);
  camera.lookAt(cx, cy + 50, cz);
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
  if (input.wasPressed('KeyP') || input.wasPressed('Escape') || input.wasPressed('KeyH')) {
    pause();
    return;
  }
  if (input.wasPressed('KeyM')) audio.toggleMute();
  if (input.wasPressed('KeyI') && craft.kind === 'plane') {
    input.toggleInvert();
    hud.toast(input.invertPitch ? 'Pitch swapped: Up now raises the nose.' : 'Pitch back to default: Down raises the nose.', 4);
  }

  elapsed += dt;
  craft.update(dt, input.read(craft.kind === 'plane'), world);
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
      if (out >= 8) hud.toast(`Good drop: ${area} ha of flames put out.`, 4);
      else if (out > 0) hud.toast(`Drop put out ${area} ha of flames.`, 4);
      else hud.toast('That drop missed the flames. Fly along the burning edge, lower if you can.', 5);
    }
  }

  // Houses.
  for (const house of village.update(fire)) {
    fx.explode(new THREE.Vector3(house.x, house.y, house.z));
    hud.toast(`A house has burned down. ${world.houses.length - village.lost} still standing.`, 5);
  }
  houseAlarm -= dt;
  if (village.alight > 0 && houseAlarm <= 0) {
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
      endTimer = 2.2;
      pendingEnd = { title: 'Aircraft lost', text: `${craft.crashReason}. The fire is still burning.` };
    }
    camera.lookAt(craft.pos);
  } else {
    updateChaseCamera(dt, input.look());
    if (endTimer < 0) {
      const total = world.houses.length;
      if (village.lost >= HOUSES_TO_FAIL) {
        endTimer = 2.5;
        pendingEnd = { title: 'The village is lost', text: `${village.lost} of ${total} houses burned down before the fire could be stopped.` };
      } else if (fire.burnCount <= CREW_THRESHOLD && elapsed > 3) {
        fire.extinguishAll();
        endTimer = 2.5;
        const clean = village.lost === 0;
        pendingEnd = {
          title: clean ? 'Fire out — village saved' : 'Fire out',
          text: clean
            ? 'Ground crews are mopping up the last embers. Every house is still standing.'
            : `Ground crews are mopping up the last embers. ${village.lost} ${village.lost === 1 ? 'house was' : 'houses were'} lost.`,
        };
      } else if (elapsed >= TIME_LIMIT) {
        endTimer = 0;
        pendingEnd = {
          title: 'Reinforcements have arrived',
          text: 'You held the line long enough for more aircraft and ground crews to take over. The fire is not out yet, but the village is still there.',
        };
      }
    }
  }

  hud.setWarning(currentWarning());
  hud.update(dt, craft, fire, world.houses.length - village.lost, world.houses.length, TIME_LIMIT - elapsed);
  audio.update(craft.throttle, craft.speed, craft.onWater || craft.scooping, dropping, !craft.crashed, craft.kind === 'heli');

  if (endTimer >= 0) {
    endTimer -= dt;
    if (endTimer <= 0 && pendingEnd) finish(pendingEnd.title, pendingEnd.text);
  }
}

// --- Main loop --------------------------------------------------------------
let last = performance.now();
function frame(now: number): void {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  if (state === 'playing') {
    stepGame(dt);
  } else if (state === 'briefing') {
    updateOrbitCamera(dt);
    fx.update(dt, null);
  } else if (state === 'ended') {
    syncFireVisuals();
    fx.update(dt, null);
  }
  env.update(state === 'paused' ? 0 : dt, camera, craft.pos, world.wind);
  // The stand-in that hides particles behind the aircraft follows the real airframe.
  craft.solid.updateWorldMatrix(true, false);
  for (const kind of ['plane', 'heli'] as const) {
    const ghost = ghosts[kind];
    ghost.visible = crafts[kind] === craft && craft.group.visible;
    if (!ghost.visible) continue;
    ghost.matrix.copy(craft.solid.matrixWorld);
    ghost.matrixWorldNeedsUpdate = true;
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
  const game = { world, fire, fx, fxLayer, village, camera, scene, renderer, hud, reticle, crafts, selectCraft };
  Object.defineProperty(game, 'plane', { get: () => craft });
  Object.assign(window, { game });
}
