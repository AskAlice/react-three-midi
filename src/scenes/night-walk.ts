import {
  ACESFilmicToneMapping,
  AmbientLight,
  AnimationAction,
  AnimationMixer,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DataTexture,
  Group,
  LinearSRGBColorSpace,
  Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NearestFilter,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Points,
  PointsMaterial,
  RedFormat,
  Scene,
  UnsignedByteType,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { MidiPlayer } from '../midi';
import { withSpecGloss } from './spec-gloss';
import { terrainVertexChunks } from './terrain-shader';

const TERRAIN = { width: 1000, length: 5000, columns: 200, rows: 1000, bins: 1024 };
const CRYSTALS: Array<[number, number, number]> = [
  [150, 0, -120],
  [-30, 0, -40],
  [85, 0, -260],
  [150, 0, 680],
  [-100, 0, 560],
  [-64, 0, 460],
  [-80, 0, 160],
  [54, 0, 380],
];
// The first part of the clip is a lead-in; the walk cycle proper starts here.
const WALK_START = 1.2916666269302368;
// Units per second.
const WALK_SPEED = 6;

export interface NightWalkOptions {
  canvas: HTMLCanvasElement;
  player: MidiPlayer;
  /** Folder that holds the `scifi`, `crystal` and `weaver` model folders. */
  assets: string;
  kick: number;
  snare: number;
  tom: number;
}

/** A repeatable pseudo-random number in [0, 1000) for a given input. */
function scatter(value: number): number {
  const s = Math.sin(value * 12.9898) * 43758.5453;
  return (s - Math.floor(s)) * 1000;
}

/** Sets a fully saturated colour from a hue in degrees. Any number works, negatives included. */
function setHue(material: MeshStandardMaterial | undefined, degrees: number): void {
  material?.color.setHSL((((degrees % 360) + 360) % 360) / 360, 1, 0.5, LinearSRGBColorSpace);
}

function materialsByName(root: Object3D): Record<string, MeshStandardMaterial> {
  const found: Record<string, MeshStandardMaterial> = {};
  root.traverse((object) => {
    const material = (object as Mesh).material as Material | undefined;
    if (material && !Array.isArray(material)) found[material.name] = material as MeshStandardMaterial;
  });
  return found;
}

function disposeTree(root: Object3D): void {
  root.traverse((object) => {
    const mesh = object as Mesh;
    mesh.geometry?.dispose();
    for (const material of mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : []) {
      for (const value of Object.values(material)) (value as { isTexture?: boolean; dispose?: () => void })?.isTexture && (value as { dispose(): void }).dispose();
      material.dispose();
    }
  });
}

/**
 * The night walk in plain three.js: a walker on a wire landscape, among crystals, under stars.
 * Drums recolour her and reshape the terrain; the audio spectrum drives the crystals and
 * stands on the terrain as bars.
 */
export class NightWalk {
  cameraKeepsPace = true;

  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(75, 1, 0.1, 1000);
  private readonly controls: OrbitControls;
  private readonly walker = new Group();
  private readonly stars: Points;
  private readonly crystals: Group[] = [];
  private readonly spectrum: DataTexture;
  private readonly terrain: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly terrainUniforms: { uSpectrum: { value: DataTexture }; uSeed: { value: Vector2 }; uRestSeed: { value: Vector2 }; uRoughness: { value: number } };
  private readonly loader = withSpecGloss(new GLTFLoader());
  private readonly lookAt = new Vector3();
  private readonly offs: Array<() => void> = [];
  private materials: Record<string, MeshStandardMaterial> = {};
  private mixer?: AnimationMixer;
  private walk?: AnimationAction;
  private second?: { group: Group; mixer: AnimationMixer; root: Object3D };
  private wantSecond = false;
  private wire = true;
  private disposed = false;

  constructor(private readonly options: NightWalkOptions) {
    const { canvas, player } = options;
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    // Capped at 1.5x: the wire landscape is fill-rate bound, and lines this thin gain nothing.
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    // The look the scene was made with: tone-mapped, without sRGB encoding.
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;

    this.camera.position.set(0, 0, 8);
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.5, rotateSpeed: 2, minDistance: 15, maxDistance: 80, minPolarAngle: -Math.PI * 2, maxPolarAngle: Math.PI * 2 });

    const lamp = new PointLight('#ffffff', Math.PI, 0, 0);
    lamp.position.set(10, 10, 10);
    this.walker.position.set(-10, 0, 0);
    this.stars = this.createStars();
    this.walker.add(this.stars);

    // Terrain: all of it is computed in the vertex shader; JavaScript only sets uniforms.
    this.spectrum = new DataTexture(new Uint8Array(TERRAIN.bins), TERRAIN.bins, 1, RedFormat, UnsignedByteType);
    this.spectrum.minFilter = this.spectrum.magFilter = NearestFilter;
    this.spectrum.needsUpdate = true;
    this.terrainUniforms = {
      uSpectrum: { value: this.spectrum },
      uSeed: { value: new Vector2(300, 300) },
      uRestSeed: { value: new Vector2(400, 400) },
      uRoughness: { value: 1.3 },
    };
    const chunks = terrainVertexChunks(TERRAIN);
    const wire = new MeshBasicMaterial({ wireframe: true, color: 'hotpink' });
    wire.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.terrainUniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${chunks.declarations}`)
        .replace('#include <begin_vertex>', chunks.displace);
    };
    this.terrain = new Mesh(new PlaneGeometry(TERRAIN.width, TERRAIN.length, TERRAIN.columns, TERRAIN.rows), wire);
    this.terrain.rotation.x = -Math.PI / 2;

    this.scene.add(new AmbientLight('#ffffff', Math.PI), lamp, this.walker, this.terrain);
    this.resize();

    // Each drum recolours one part of the walker on the hit; the snare also reshapes the land.
    // The new shape depends only on when in the song the hit is, so seeking back repeats it.
    this.offs.push(
      player.on(options.snare, ({ event }) => {
        setHue(this.materials.cloth_mat, Date.now() / 10);
        this.terrainUniforms.uSeed.value.set(scatter(event.time), scatter(event.time + 1));
        this.terrainUniforms.uRoughness.value = 1.7;
      }),
      player.on(options.kick, () => setHue(this.materials.body_mat, 45 - Date.now() / 10)),
      player.on(options.tom, () => {
        setHue(this.materials.hair_outer_mat, 90 - Date.now() / 10);
        setHue(this.materials.hair_inner_mat, 120 - Date.now() / 10);
      }),
      player.onFrame(({ dt }) => this.frame(dt / 1000)),
    );

    this.loadWalker();
    this.loadCrystals();
  }

  private createStars(): Points {
    const count = 8000;
    const positions = new Float32Array(count * 3);
    const direction = new Vector3();
    for (let i = 0; i < count; i++) {
      direction.randomDirection().multiplyScalar(20 + Math.random() * 25);
      positions.set([direction.x, direction.y, direction.z], i * 3);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    // A soft round dot instead of the default square sprite.
    const dot = document.createElement('canvas');
    dot.width = dot.height = 32;
    const context = dot.getContext('2d') as CanvasRenderingContext2D;
    const glow = context.createRadialGradient(16, 16, 0, 16, 16, 16);
    glow.addColorStop(0, 'rgba(255, 255, 255, 1)');
    glow.addColorStop(0.4, 'rgba(255, 255, 255, 0.8)');
    glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
    context.fillStyle = glow;
    context.fillRect(0, 0, 32, 32);
    return new Points(geometry, new PointsMaterial({ map: new CanvasTexture(dot), size: 0.3, sizeAttenuation: true, transparent: true, depthWrite: false }));
  }

  private async loadWalker(): Promise<void> {
    const gltf = await this.loader.loadAsync(`${this.options.assets}/scifi/scene.gltf`);
    if (this.disposed) return disposeTree(gltf.scene);
    this.materials = materialsByName(gltf.scene);
    const cloth = this.materials.cloth_mat;
    if (cloth) {
      cloth.opacity = 0.95;
      cloth.color.setHSL((Date.now() % 360) / 360, 1, 0.5);
    }
    this.wireframe = this.wire;
    this.mixer = new AnimationMixer(gltf.scene);
    this.walk = this.mixer.clipAction(gltf.animations[0]).play();
    this.walker.add(gltf.scene);
  }

  private async loadCrystals(): Promise<void> {
    const gltf = await this.loader.loadAsync(`${this.options.assets}/crystal/scene.gltf`);
    if (this.disposed) return disposeTree(gltf.scene);
    gltf.scene.scale.setScalar(0.5);
    for (const position of CRYSTALS) {
      const crystal = new Group();
      crystal.position.set(...position);
      crystal.scale.setScalar(0);
      crystal.add(gltf.scene.clone());
      this.crystals.push(crystal);
      this.scene.add(crystal);
    }
  }

  /** Draws everything but the dress as wire. */
  set wireframe(on: boolean) {
    this.wire = on;
    for (const [name, material] of Object.entries(this.materials)) {
      if (name !== 'cloth_mat') material.wireframe = on;
    }
  }

  /** Shows or hides a second walker beside the first. Her model is loaded on first use. */
  set secondWalker(on: boolean) {
    this.wantSecond = on;
    if (this.second) this.second.group.visible = on;
    else if (on) this.loadSecond();
  }

  private async loadSecond(): Promise<void> {
    const gltf = await this.loader.loadAsync(`${this.options.assets}/weaver/scene.gltf`);
    if (this.disposed || this.second) return disposeTree(gltf.scene);
    const group = new Group();
    group.scale.setScalar(0.15);
    // Join the other walker where she is now, not back at the start.
    gltf.scene.position.z = this.walker.position.z / 0.15;
    group.add(gltf.scene);
    group.visible = this.wantSecond;
    const mixer = new AnimationMixer(gltf.scene);
    mixer.clipAction(gltf.animations[0]).setDuration(10).play();
    this.second = { group, mixer, root: gltf.scene };
    this.scene.add(group);
  }

  resize(): void {
    const { clientWidth: width, clientHeight: height } = this.options.canvas;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  private frame(seconds: number): void {
    // Capped so a tab that was in the background does not teleport her down the road.
    const delta = Math.min(seconds, 0.1);
    const spectrum = this.options.player.audio.frequency;

    // Orbit freely, but always from the same height.
    this.controls.update();
    this.camera.position.y = 18;

    this.mixer?.update(delta);
    if (this.mixer && this.walk && this.walk.time < WALK_START) this.mixer.setTime(WALK_START + 1e-7);
    const step = WALK_SPEED * delta;
    const body = this.walker.position;
    body.z += step;
    // Moving the camera by the same step keeps whatever view the visitor has orbited to;
    // without it she walks past and is followed from behind at the far end of the leash.
    if (this.cameraKeepsPace) this.camera.position.z += step;
    this.controls.target.set(body.x, body.y + 13, body.z);
    this.camera.lookAt(this.lookAt.set(body.x, body.y + 10, body.z));
    this.stars.position.y = 3 * Math.sin(Date.now() / 6000);

    if (this.second?.group.visible) {
      this.second.mixer.update(delta);
      this.second.root.position.z += step / 0.15;
    }

    // Crystals: width follows one band of the spectrum, height and depth another.
    for (const crystal of this.crystals) crystal.scale.set(spectrum[256] / 128, spectrum[128] / 128, spectrum[128] / 128);

    // The only per-frame data the terrain needs: this frame's spectrum, 1 KB.
    const bins = this.spectrum.image.data as Uint8Array;
    bins.set(spectrum.length > bins.length ? spectrum.subarray(0, bins.length) : spectrum);
    this.spectrum.needsUpdate = true;

    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.offs) off();
    this.controls.dispose();
    disposeTree(this.scene);
    this.spectrum.dispose();
    this.renderer.dispose();
  }
}
