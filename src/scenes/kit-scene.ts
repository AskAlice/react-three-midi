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

const BARS = 72;

/** One block per colour, raised by a level between 0 and 1, inside a ring that follows the spectrum. */
export class KitScene {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(45, 1, 0.1, 200);
  private readonly kit = new Group();
  private readonly ring = new Group();
  private readonly blockGeometry = new BoxGeometry(2.2, 2.2, 2.2).translate(0, 1.1, 0);
  private readonly barGeometry = new BoxGeometry(0.16, 1, 0.16).translate(0, 0.5, 0);
  private readonly barMaterial = new MeshBasicMaterial({ color: '#b3246f' });
  private blocks: Array<Mesh<BoxGeometry, MeshStandardMaterial>> = [];
  spin = true;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.camera.position.set(0, 10, 24);
    this.camera.lookAt(0, 2, 0);
    const sun = new DirectionalLight('#ffffff', 1.7);
    sun.position.set(6, 12, 8);
    this.scene.add(new AmbientLight('#ffffff', 0.5), new GridHelper(80, 80, '#ff69b4', '#4a1466'), sun, this.kit, this.ring);
    for (let index = 0; index < BARS; index++) {
      const bar = new Mesh(this.barGeometry, this.barMaterial);
      const angle = (index / BARS) * Math.PI * 2;
      bar.position.set(Math.cos(angle) * 13, 0, Math.sin(angle) * 13);
      this.ring.add(bar);
    }
    this.resize();
  }

  /** Replaces the blocks: one per colour, left to right. */
  setColors(colors: string[]): void {
    for (const block of this.blocks) {
      this.kit.remove(block);
      block.material.dispose();
    }
    this.blocks = colors.map((color, index) => {
      const block = new Mesh(this.blockGeometry, new MeshStandardMaterial({ color, emissive: color, roughness: 0.4 }));
      block.position.x = (index - (colors.length - 1) / 2) * 3.4;
      this.kit.add(block);
      return block;
    });
  }

  resize(): void {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  /** `levels` holds one number from 0 to 1 per block; `spectrum` is `player.audio.frequency`. */
  render(levels: number[], spectrum: Uint8Array, dt: number): void {
    this.blocks.forEach((block, index) => {
      const hit = levels[index] ?? 0;
      block.scale.set(1 + hit * 0.2, 1 + hit * 1.8, 1 + hit * 0.2);
      block.material.emissiveIntensity = 0.05 + hit * 0.9;
    });
    this.ring.children.forEach((bar, index) => {
      // Mirror the spectrum so the ring closes without a seam.
      const bin = index < BARS / 2 ? index : BARS - 1 - index;
      const level = spectrum[2 + bin * 4] / 255;
      bar.scale.y = 0.05 + level * level * 4;
    });
    if (this.spin) {
      this.kit.rotation.y += (dt / 1000) * 0.12;
      this.ring.rotation.y -= (dt / 1000) * 0.05;
    }
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.setColors([]);
    this.blockGeometry.dispose();
    this.barGeometry.dispose();
    this.barMaterial.dispose();
    this.renderer.dispose();
  }
}
