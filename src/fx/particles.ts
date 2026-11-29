import * as THREE from 'three';

export interface ParticleOptions {
  max: number;
  /** Additive particles glow (flames); the rest cover what is behind them (smoke, water). */
  additive: boolean;
  gravity: number;
  /** Horizontal and vertical air drag, per second. */
  drag: number;
  dragY: number;
  /** How quickly particles pick up the wind's speed, per second. */
  windPull: number;
  /** Fraction of a particle's life spent fading in. */
  fadeIn: number;
  /** Colour multiplier reached at the end of life. */
  endTint: [number, number, number];
  fog: boolean;
  renderOrder: number;
}

/**
 * A pool of soft round sprites that always face the camera, drawn in one call.
 * Motion is simulated on the CPU so particles can hit the ground and report it.
 */
export class Particles {
  readonly mesh: THREE.Mesh;
  count = 0;
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pz: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly vz: Float32Array;
  readonly age: Float32Array;
  readonly life: Float32Array;
  readonly payload: Float32Array;
  private readonly s0: Float32Array;
  private readonly s1: Float32Array;
  private readonly col: Float32Array;
  private readonly opt: ParticleOptions;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly aPos: THREE.InstancedBufferAttribute;
  private readonly aCol: THREE.InstancedBufferAttribute;
  private readonly aSize: THREE.InstancedBufferAttribute;

  constructor(opt: ParticleOptions) {
    this.opt = opt;
    const n = opt.max;
    this.px = new Float32Array(n);
    this.py = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.vz = new Float32Array(n);
    this.age = new Float32Array(n);
    this.life = new Float32Array(n);
    this.payload = new Float32Array(n);
    this.s0 = new Float32Array(n);
    this.s1 = new Float32Array(n);
    this.col = new Float32Array(n * 4);

    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.getAttribute('position'));
    this.geo.setAttribute('uv', quad.getAttribute('uv'));
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this.aCol = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    this.aSize = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
    for (const a of [this.aPos, this.aCol, this.aSize]) a.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('iPos', this.aPos);
    this.geo.setAttribute('iColor', this.aCol);
    this.geo.setAttribute('iSize', this.aSize);
    this.geo.instanceCount = 0;

    // Particles are drawn into FxLayer's buffer, which stores colour already multiplied by
    // coverage, hence the separate blend factors for colour and alpha.
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: opt.additive ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: opt.additive ? THREE.ZeroFactor : THREE.OneFactor,
      blendDstAlpha: opt.additive ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor,
      fog: opt.fog,
      uniforms: opt.fog ? THREE.UniformsUtils.clone(THREE.UniformsLib.fog) : {},
      vertexShader: /* glsl */ `
        attribute vec3 iPos;
        attribute vec4 iColor;
        attribute float iSize;
        varying vec2 vUv;
        varying vec4 vColor;
        #include <fog_pars_vertex>
        void main() {
          vUv = uv;
          vec4 mvPosition = viewMatrix * vec4(iPos, 1.0);
          // A sprite the camera is about to fly into would cover the whole screen:
          // fade it out as it gets close. Sprites too faint to see are not drawn at all.
          float fade = smoothstep(0.35, 1.0, length(mvPosition.xyz) / iSize);
          vColor = vec4(iColor.rgb, iColor.a * fade);
          mvPosition.xy += position.xy * iSize;
          gl_Position = vColor.a > 0.012 ? projectionMatrix * mvPosition : vec4(2.0, 2.0, 2.0, 1.0);
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying vec4 vColor;
        #include <fog_pars_fragment>
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.15, d);
          gl_FragColor = vec4(vColor.rgb, vColor.a * a);
          #include <fog_fragment>
          // Always sRGB, even though the target is an off-screen buffer: it is copied to the screen as is.
          gl_FragColor = sRGBTransferOETF(gl_FragColor);
        }`,
    });
    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = opt.renderOrder;
  }

  spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size0: number,
    size1: number,
    r: number,
    g: number,
    b: number,
    alpha: number,
    payload = 0,
  ): void {
    if (this.count >= this.opt.max) return;
    const i = this.count++;
    this.px[i] = x;
    this.py[i] = y;
    this.pz[i] = z;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.vz[i] = vz;
    this.age[i] = 0;
    this.life[i] = life;
    this.s0[i] = size0;
    this.s1[i] = size1;
    this.payload[i] = payload;
    this.col[i * 4] = r;
    this.col[i * 4 + 1] = g;
    this.col[i * 4 + 2] = b;
    this.col[i * 4 + 3] = alpha;
  }

  private kill(i: number): void {
    const j = --this.count;
    if (i === j) return;
    this.px[i] = this.px[j];
    this.py[i] = this.py[j];
    this.pz[i] = this.pz[j];
    this.vx[i] = this.vx[j];
    this.vy[i] = this.vy[j];
    this.vz[i] = this.vz[j];
    this.age[i] = this.age[j];
    this.life[i] = this.life[j];
    this.s0[i] = this.s0[j];
    this.s1[i] = this.s1[j];
    this.payload[i] = this.payload[j];
    this.col.copyWithin(i * 4, j * 4, j * 4 + 4);
  }

  /** How much of this system's sprites surround a point: 0 when clear, growing with each overlapping sprite. */
  densityAt(x: number, y: number, z: number): number {
    const pos = this.aPos.array as Float32Array;
    const col = this.aCol.array as Float32Array;
    const size = this.aSize.array as Float32Array;
    let sum = 0;
    for (let i = 0; i < this.count; i++) {
      const r = size[i] * 0.5;
      const dx = pos[i * 3] - x;
      const dy = pos[i * 3 + 1] - y;
      const dz = pos[i * 3 + 2] - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r * r) sum += col[i * 4 + 3] * (1 - Math.sqrt(d2) / r);
    }
    return sum;
  }

  update(
    dt: number,
    windX: number,
    windZ: number,
    ground?: (x: number, z: number) => number,
    onGround?: (index: number) => void,
  ): void {
    const { gravity, windPull } = this.opt;
    const keep = Math.exp(-this.opt.drag * dt);
    const keepY = Math.exp(-this.opt.dragY * dt);
    const pull = 1 - Math.exp(-windPull * dt);
    for (let i = 0; i < this.count; ) {
      const age = (this.age[i] += dt);
      if (age >= this.life[i]) {
        this.kill(i);
        continue;
      }
      let vx = this.vx[i] * keep;
      let vz = this.vz[i] * keep;
      vx += (windX - vx) * pull;
      vz += (windZ - vz) * pull;
      const vy = (this.vy[i] - gravity * dt) * keepY;
      this.vx[i] = vx;
      this.vy[i] = vy;
      this.vz[i] = vz;
      this.px[i] += vx * dt;
      this.py[i] += vy * dt;
      this.pz[i] += vz * dt;
      if (ground && this.py[i] < ground(this.px[i], this.pz[i])) {
        onGround?.(i);
        this.kill(i);
        continue;
      }
      i++;
    }

    const pos = this.aPos.array as Float32Array;
    const col = this.aCol.array as Float32Array;
    const size = this.aSize.array as Float32Array;
    const [er, eg, eb] = this.opt.endTint;
    const fadeIn = this.opt.fadeIn;
    for (let i = 0; i < this.count; i++) {
      const t = this.age[i] / this.life[i];
      pos[i * 3] = this.px[i];
      pos[i * 3 + 1] = this.py[i];
      pos[i * 3 + 2] = this.pz[i];
      size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      col[i * 4] = this.col[i * 4] * (1 + (er - 1) * t);
      col[i * 4 + 1] = this.col[i * 4 + 1] * (1 + (eg - 1) * t);
      col[i * 4 + 2] = this.col[i * 4 + 2] * (1 + (eb - 1) * t);
      col[i * 4 + 3] = this.col[i * 4 + 3] * Math.min(1, t / fadeIn) * (1 - t);
    }
    this.geo.instanceCount = this.count;
    for (const a of [this.aPos, this.aCol, this.aSize]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.count * a.itemSize);
      a.needsUpdate = true;
    }
  }
}
