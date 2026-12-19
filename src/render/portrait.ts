import * as THREE from 'three';

/**
 * A picture of a model on a clear background, as the address of a PNG, for use in a menu.
 * `from` is where the camera stands and `at` is what it looks at, both in the model's own frame.
 * The model is borrowed from wherever it is in the scene and put back afterwards.
 */
export function portrait(
  renderer: THREE.WebGLRenderer,
  subject: THREE.Object3D,
  width: number,
  height: number,
  from: THREE.Vector3,
  at: THREE.Vector3,
  fov = 30,
): string {
  const home = subject.parent;
  const wasVisible = subject.visible;
  const scene = new THREE.Scene();
  scene.add(subject);
  subject.visible = true;
  subject.updateMatrixWorld(true);

  // The same light as in the game, with the sun over the camera's shoulder.
  const sun = new THREE.DirectionalLight(0xfff2d8, 2.5);
  sun.position.copy(subject.localToWorld(new THREE.Vector3(from.x * 0.2, from.y + 30, from.z * 0.9)));
  sun.target.position.copy(subject.localToWorld(new THREE.Vector3()));
  scene.add(new THREE.HemisphereLight(0xdcebff, 0x6a6048, 1.35), sun, sun.target);

  const camera = new THREE.PerspectiveCamera(fov, width / height, 1, 500);
  camera.position.copy(subject.localToWorld(from.clone()));
  camera.lookAt(subject.localToWorld(at.clone()));

  const target = new THREE.WebGLRenderTarget(width, height, { samples: 4 });
  const pixels = new Uint8Array(width * height * 4);
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
  renderer.setRenderTarget(null);
  target.dispose();
  sun.dispose();
  subject.visible = wasVisible;
  if (home) home.add(subject);
  else scene.remove(subject);

  // What comes back is upside down, in linear light, with its colours already multiplied by how solid they are.
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const image = ctx.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = ((height - 1 - y) * width + x) * 4;
      const o = (y * width + x) * 4;
      const alpha = pixels[i + 3] / 255;
      for (let c = 0; c < 3; c++) {
        const linear = alpha > 0 ? Math.min(pixels[i + c] / 255 / alpha, 1) : 0;
        image.data[o + c] = Math.round(255 * Math.pow(linear, 1 / 2.2));
      }
      image.data[o + 3] = pixels[i + 3];
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL('image/png');
}
