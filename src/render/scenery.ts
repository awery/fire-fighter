import * as THREE from 'three';
import { TAU, mulberry32 } from '../core/math.ts';
import { BURNING, BURNT, type FireSim } from '../sim/fire.ts';
import { CELL, FOREST, NODE_COUNT, heightAt, nodeX, nodeZ, type House, type World } from '../world/world.ts';

/** Every tree on the island as one instanced mesh. Trees change colour and shape as their node burns. */
export class Trees {
  readonly mesh: THREE.InstancedMesh;
  /** Trees of node n are instances first[n] .. first[n + 1] - 1. */
  private readonly first = new Int32Array(NODE_COUNT + 1);
  private readonly tx: Float32Array;
  private readonly ty: Float32Array;
  private readonly tz: Float32Array;
  private readonly th: Float32Array;
  private readonly tw: Float32Array;
  private readonly green: Float32Array;
  private readonly look: Uint8Array;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();

  constructor(world: World) {
    const rand = mulberry32(world.seed * 97 + 13);
    let count = 0;
    const perNode = new Uint8Array(NODE_COUNT);
    for (let n = 0; n < NODE_COUNT; n++) {
      if (world.biome[n] === FOREST) perNode[n] = rand() < 0.75 ? 2 : 1;
      this.first[n] = count;
      count += perNode[n];
    }
    this.first[NODE_COUNT] = count;
    this.tx = new Float32Array(count);
    this.ty = new Float32Array(count);
    this.tz = new Float32Array(count);
    this.th = new Float32Array(count);
    this.tw = new Float32Array(count);
    this.green = new Float32Array(count * 3);
    this.look = new Uint8Array(count);

    const geo = new THREE.ConeGeometry(1, 1, 6, 1, true);
    geo.translate(0, 0.5, 0);
    const mat = new THREE.MeshLambertMaterial({ flatShading: true });
    this.mesh = new THREE.InstancedMesh(geo, mat, count);
    this.mesh.frustumCulled = false;

    const base = new THREE.Color();
    for (let n = 0; n < NODE_COUNT; n++) {
      for (let t = this.first[n]; t < this.first[n + 1]; t++) {
        const x = nodeX(n) + (rand() - 0.5) * CELL * 0.95;
        const z = nodeZ(n) + (rand() - 0.5) * CELL * 0.95;
        this.tx[t] = x;
        this.tz[t] = z;
        this.ty[t] = heightAt(world, x, z) - 0.6;
        this.th[t] = 10 + rand() * 8;
        this.tw[t] = 3.6 + rand() * 2.2;
        base.setHSL(0.27 + rand() * 0.07, 0.42 + rand() * 0.2, 0.2 + rand() * 0.1);
        this.green[t * 3] = base.r;
        this.green[t * 3 + 1] = base.g;
        this.green[t * 3 + 2] = base.b;
        this.write(t, 0, 0);
      }
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /** look: 0 alive, 1 burning, 2 burnt out. `char` darkens a tree that was put out part-way. */
  private write(t: number, look: number, char: number): void {
    const thin = look === 2 ? 0.22 : look === 1 ? 0.8 : 1 - char * 0.45;
    const tall = look === 2 ? 0.8 : 1;
    this.p.set(this.tx[t], this.ty[t], this.tz[t]);
    this.s.set(this.tw[t] * thin, this.th[t] * tall, this.tw[t] * thin);
    this.m.compose(this.p, this.q, this.s);
    this.mesh.setMatrixAt(t, this.m);
    if (look === 2) this.c.setRGB(0.035, 0.03, 0.028);
    else if (look === 1) this.c.setRGB(0.75, 0.2, 0.03);
    else {
      const k = 1 - Math.min(1, char * 1.5) * 0.9;
      this.c.setRGB(this.green[t * 3] * k, this.green[t * 3 + 1] * k, this.green[t * 3 + 2] * k);
    }
    this.mesh.setColorAt(t, this.c);
  }

  refresh(nodes: number[], fire: FireSim): void {
    let dirty = false;
    for (const n of nodes) {
      const a = this.first[n];
      const b = this.first[n + 1];
      if (a === b) continue;
      const st = fire.state[n];
      const look = st === BURNING ? 1 : st === BURNT ? 2 : 0;
      const char = fire.charAt(n);
      // Wetness changes arrive often; only rewrite a tree when its own look changes.
      const key = look * 16 + Math.round(char * 15);
      if (this.look[a] === key) continue;
      for (let t = a; t < b; t++) {
        this.look[t] = key;
        this.write(t, look, char);
      }
      dirty = true;
    }
    if (dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
  }
}

interface HouseView {
  house: House;
  walls: THREE.Mesh;
  roof: THREE.Mesh;
  destroyed: boolean;
}

/** The village: houses and a church. A house is lost once fire has eaten half of it. */
export class VillageView {
  readonly group = new THREE.Group();
  readonly views: HouseView[] = [];
  lost = 0;
  /** Number of houses currently alight but still saveable. */
  alight = 0;

  constructor(world: World) {
    const rand = mulberry32(world.seed * 53 + 7);
    const wallColors = [0xe9dcc0, 0xdccfae, 0xf1e6d2, 0xd8c4a0];
    const roofColors = [0xb5532f, 0xa84a2a, 0xc2613a];
    for (const house of world.houses) {
      const w = house.church ? 9 : 7 + rand() * 3;
      const d = house.church ? 16 : 9 + rand() * 4;
      const h = house.church ? 9 : 4.5 + rand() * 1.5;
      const walls = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, d),
        new THREE.MeshLambertMaterial({ color: wallColors[Math.floor(rand() * wallColors.length)], flatShading: true }),
      );
      walls.position.set(0, h / 2 - 0.5, 0);
      const roofH = house.church ? 4 : 2.6;
      const roof = new THREE.Mesh(
        new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1).rotateY(TAU / 8),
        new THREE.MeshLambertMaterial({ color: roofColors[Math.floor(rand() * roofColors.length)], flatShading: true }),
      );
      roof.scale.set(w + 1, roofH, d + 1);
      roof.position.set(0, h - 0.5 + roofH / 2, 0);
      const g = new THREE.Group();
      g.add(walls, roof);
      if (house.church) {
        const tower = new THREE.Mesh(new THREE.BoxGeometry(5, 18, 5), walls.material);
        tower.position.set(0, 8.5, d / 2 + 1.5);
        const spire = new THREE.Mesh(new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1).rotateY(TAU / 8), roof.material);
        spire.scale.set(6, 7, 6);
        spire.position.set(0, 21, d / 2 + 1.5);
        g.add(tower, spire);
      }
      g.position.set(house.x, house.y, house.z);
      g.rotation.y = house.rot;
      g.traverse((o) => {
        o.castShadow = true;
        o.receiveShadow = true;
      });
      this.group.add(g);
      this.views.push({ house, walls, roof, destroyed: false });
    }
  }

  /** Returns the houses that were lost during this call. */
  update(fire: FireSim): House[] {
    const fallen: House[] = [];
    this.alight = 0;
    for (const v of this.views) {
      if (v.destroyed) continue;
      const n = v.house.node;
      if (fire.state[n] === BURNING) this.alight++;
      if (fire.charAt(n) >= 0.5) {
        v.destroyed = true;
        this.lost++;
        const charred = new THREE.MeshLambertMaterial({ color: 0x1c1917, flatShading: true });
        const parent = v.walls.parent as THREE.Group;
        parent.traverse((o) => {
          if (o instanceof THREE.Mesh) o.material = charred;
        });
        v.roof.visible = false;
        parent.scale.y = 0.7;
        fallen.push(v.house);
      }
    }
    return fallen;
  }
}

/** Sky dome, sea, sun and haze. */
export class Environment {
  readonly sunDir = new THREE.Vector3(0.48, 0.74, 0.47).normalize();
  readonly sun: THREE.DirectionalLight;
  /** Colour of the sky at the horizon; also the haze colour. */
  readonly horizon = new THREE.Color(0xc9dde9);
  readonly fog: THREE.Fog;
  private readonly sky: THREE.Mesh;
  private readonly waterMap: THREE.CanvasTexture;

  constructor(scene: THREE.Scene) {
    const horizon = this.horizon;
    const zenith = new THREE.Color(0x3d7cc0);
    this.fog = new THREE.Fog(horizon, 2200, 11500);
    scene.fog = this.fog;

    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(14000, 24, 12),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          zenith: { value: zenith },
          horizon: { value: horizon },
          sunDir: { value: this.sunDir },
        },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 zenith;
          uniform vec3 horizon;
          uniform vec3 sunDir;
          varying vec3 vDir;
          void main() {
            vec3 d = normalize(vDir);
            vec3 col = mix(horizon, zenith, pow(max(d.y, 0.0), 0.55));
            float s = max(dot(d, sunDir), 0.0);
            col += vec3(1.0, 0.86, 0.62) * (pow(s, 400.0) * 2.0 + pow(s, 10.0) * 0.16);
            gl_FragColor = vec4(col, 1.0);
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    scene.add(this.sky);

    scene.add(new THREE.HemisphereLight(0xdcebff, 0x6a6048, 1.35));
    this.sun = new THREE.DirectionalLight(0xfff2d8, 2.5);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -90;
    cam.right = cam.top = 90;
    cam.near = 10;
    cam.far = 3200;
    this.sun.shadow.bias = -0.0008;
    this.sun.shadow.normalBias = 0.6;
    scene.add(this.sun, this.sun.target);

    // Sea: one big sheet at water level, with a soft mottled texture so speed and height read when skimming.
    this.waterMap = makeWaterTexture();
    const SIZE = 60000;
    this.waterMap.repeat.set(SIZE / 180, SIZE / 180);
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(SIZE, SIZE).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({
        color: 0x2a86a6,
        map: this.waterMap,
        roughness: 0.32,
        metalness: 0,
        transparent: true,
        opacity: 0.84,
      }),
    );
    water.receiveShadow = true;
    water.renderOrder = 1;
    scene.add(water);

    const seabed = new THREE.Mesh(
      new THREE.PlaneGeometry(SIZE, SIZE).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x12485c }),
    );
    seabed.position.y = -42.5;
    scene.add(seabed);
  }

  update(dt: number, camera: THREE.Camera, focus: THREE.Vector3, wind: { x: number; z: number }): void {
    this.sky.position.copy(camera.position);
    // The shadow box follows the aircraft; only things near it cast shadows.
    this.sun.target.position.copy(focus);
    this.sun.position.copy(focus).addScaledVector(this.sunDir, 1500);
    this.waterMap.offset.x -= wind.x * dt * 0.004;
    this.waterMap.offset.y += wind.z * dt * 0.004;
  }
}

function makeWaterTexture(): THREE.CanvasTexture {
  const S = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = '#dcdcdc';
  ctx.fillRect(0, 0, S, S);
  const rand = mulberry32(4242);
  for (let i = 0; i < 520; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const rx = 3 + rand() * 12;
    const ry = rx * (0.25 + rand() * 0.35);
    ctx.fillStyle = rand() < 0.55 ? `rgba(255,255,255,${0.05 + rand() * 0.12})` : `rgba(90,110,120,${0.05 + rand() * 0.1})`;
    // Draw each blob at the wrapped positions too, so the texture tiles without seams.
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        ctx.beginPath();
        ctx.ellipse(x + ox, y + oy, rx, ry, 0, 0, TAU);
        ctx.fill();
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
