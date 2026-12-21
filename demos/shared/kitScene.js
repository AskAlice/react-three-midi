// A small scene in plain three.js, shared by the Svelte, Solid and Angular demos so that each of
// them only has to show its own binding: one block per drum, and a ring that follows the spectrum.
import {
  AmbientLight,
  BoxGeometry,
  DirectionalLight,
  GridHelper,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from 'three';

export const KIT_COLORS = ['#ff69b4', '#ffd23f', '#3ee6d0', '#9d7bff'];
const BARS = 72;

/**
 * @param {HTMLCanvasElement} canvas
 * @returns {{ render(levels: number[], spectrum: Uint8Array): void, dispose(): void }}
 */
export function createKitScene(canvas) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  const scene = new Scene();
  const camera = new PerspectiveCamera(45, 1, 0.1, 200);
  camera.position.set(0, 10, 24);
  camera.lookAt(0, 2, 0);
  scene.add(new AmbientLight('#ffffff', 0.5), new GridHelper(80, 80, '#ff69b4', '#4a1466'));
  const sun = new DirectionalLight('#ffffff', 1.7);
  sun.position.set(6, 12, 8);
  scene.add(sun);

  const blockGeometry = new BoxGeometry(2.2, 2.2, 2.2).translate(0, 1.1, 0);
  const blocks = KIT_COLORS.map((color, index) => {
    const block = new Mesh(blockGeometry, new MeshStandardMaterial({ color, emissive: color, roughness: 0.4 }));
    block.position.x = (index - (KIT_COLORS.length - 1) / 2) * 3.4;
    scene.add(block);
    return block;
  });

  const ring = new Group();
  const barGeometry = new BoxGeometry(0.16, 1, 0.16).translate(0, 0.5, 0);
  const barMaterial = new MeshBasicMaterial({ color: '#b3246f' });
  for (let index = 0; index < BARS; index++) {
    const bar = new Mesh(barGeometry, barMaterial);
    const angle = (index / BARS) * Math.PI * 2;
    bar.position.set(Math.cos(angle) * 13, 0, Math.sin(angle) * 13);
    ring.add(bar);
  }
  scene.add(ring);

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    renderer.setSize(width, height, false);
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  return {
    /** `levels` holds one number from 0 to 1 per block; `spectrum` is `player.audio.frequency`. */
    render(levels, spectrum) {
      blocks.forEach((block, index) => {
        const hit = levels[index] ?? 0;
        block.scale.set(1 + hit * 0.2, 1 + hit * 1.8, 1 + hit * 0.2);
        block.material.emissiveIntensity = 0.05 + hit * 0.9;
      });
      ring.children.forEach((bar, index) => {
        const bin = index < BARS / 2 ? index : BARS - 1 - index;
        const level = spectrum[2 + bin * 4] / 255;
        bar.scale.y = 0.05 + level * level * 4;
      });
      renderer.render(scene, camera);
    },
    dispose() {
      window.removeEventListener('resize', resize);
      blockGeometry.dispose();
      barGeometry.dispose();
      barMaterial.dispose();
      for (const block of blocks) block.material.dispose();
      renderer.dispose();
    },
  };
}
