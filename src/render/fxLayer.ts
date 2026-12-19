import * as THREE from 'three';
import { clamp } from '../core/math.ts';

/** The particle buffer is about this many pixels tall, whatever the screen resolution. */
const BUFFER_HEIGHT = 320;

/**
 * Draws smoke, flames and water into a small off-screen buffer and lays it over the picture.
 *
 * Particles are big, soft and heavily overlapped, so at full resolution a smoke plume
 * can repaint the screen hundreds of times per frame. They look the same at a fraction
 * of the resolution, which makes them 10-20 times cheaper.
 */
export class FxLayer {
  /** Particle meshes go in here instead of the main scene. */
  readonly scene = new THREE.Scene();
  /** Things drawn last, on top of the particles (the aiming ring). */
  readonly overlay = new THREE.Scene();
  /** 0..1: how thick the smoke is around the camera. Tints the whole view. */
  haze = 0;

  private readonly target: THREE.WebGLRenderTarget;
  private readonly smooth: THREE.WebGLRenderTarget;
  private readonly depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false });
  /** For stand-ins that are open, so their insides show. */
  private readonly depthOnlyOpen = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  private readonly quadScene = new THREE.Scene();
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quadMesh: THREE.Mesh;
  private readonly blur: THREE.ShaderMaterial;
  private readonly quad: THREE.ShaderMaterial;
  private readonly sky: THREE.Color;

  constructor(sky: THREE.Color, fog: THREE.Fog) {
    this.sky = sky;
    this.scene.fog = fog;
    this.target = new THREE.WebGLRenderTarget(4, 4, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
    });
    this.smooth = new THREE.WebGLRenderTarget(4, 4, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    });
    const vertexShader = /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`;
    // Where a ridge or the aircraft cuts in front of particles, the small buffer has a hard,
    // blocky edge. A slight blur turns those stair-steps into a soft fringe.
    this.blur = new THREE.ShaderMaterial({
      uniforms: {
        map: { value: this.target.texture },
        texel: { value: new THREE.Vector2(1, 1) },
      },
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
      vertexShader,
      fragmentShader: /* glsl */ `
        uniform sampler2D map;
        uniform vec2 texel;
        varying vec2 vUv;
        void main() {
          vec2 d = texel * 0.85;
          gl_FragColor = 0.25 * (
            texture2D(map, vUv + vec2(d.x, d.y)) + texture2D(map, vUv + vec2(-d.x, d.y)) +
            texture2D(map, vUv + vec2(d.x, -d.y)) + texture2D(map, vUv + vec2(-d.x, -d.y)));
        }`,
    });
    this.quad = new THREE.ShaderMaterial({
      uniforms: {
        map: { value: this.smooth.texture },
        haze: { value: new THREE.Vector4(0.36, 0.35, 0.34, 0) },
      },
      depthTest: false,
      depthWrite: false,
      transparent: true,
      // The buffer holds colour already multiplied by coverage.
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      vertexShader,
      fragmentShader: /* glsl */ `
        uniform sampler2D map;
        uniform vec4 haze;
        varying vec2 vUv;
        void main() {
          vec4 fx = texture2D(map, vUv);
          gl_FragColor = vec4(haze.rgb * haze.a, haze.a) + fx * (1.0 - haze.a);
        }`,
    });
    this.quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.quad);
    this.quadMesh.frustumCulled = false;
    this.quadScene.add(this.quadMesh);
  }

  /**
   * Register a stand-in for something solid, so particles behind it are hidden.
   * It is drawn into the small buffer's depth only, never its colour.
   */
  addOccluder(object: THREE.Object3D): void {
    object.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const open = !Array.isArray(o.material) && o.material.side === THREE.DoubleSide;
      o.material = open ? this.depthOnlyOpen : this.depthOnly;
    });
    this.scene.add(object);
  }

  /** Call with the size of the drawing buffer in real pixels. */
  setSize(width: number, height: number): void {
    const scale = clamp(BUFFER_HEIGHT / height, 0.2, 0.5);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    this.target.setSize(w, h);
    this.smooth.setSize(w, h);
    (this.blur.uniforms.texel.value as THREE.Vector2).set(1 / w, 1 / h);
  }

  render(renderer: THREE.WebGLRenderer, main: THREE.Scene, camera: THREE.Camera): void {
    // 1. Small buffer: depth of the solid stand-ins, then the particles.
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = true;
    renderer.render(this.scene, camera);
    renderer.setRenderTarget(this.smooth);
    this.quadMesh.material = this.blur;
    renderer.render(this.quadScene, this.quadCamera);

    // 2. The world at full resolution.
    renderer.setRenderTarget(null);
    renderer.setClearColor(this.sky, 1);
    renderer.autoClear = true;
    renderer.render(main, camera);

    // 3. Particles over the top, then the overlay.
    renderer.autoClear = false;
    this.quadMesh.material = this.quad;
    (this.quad.uniforms.haze.value as THREE.Vector4).w = this.haze;
    renderer.render(this.quadScene, this.quadCamera);
    renderer.render(this.overlay, camera);
    renderer.autoClear = true;
  }
}
