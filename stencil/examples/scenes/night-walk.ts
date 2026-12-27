// The night walk in plain three.js: a walker on a wire landscape, among crystals, under stars.
//
// The scene builds its objects, walks her down the road and draws. What the music does to all
// of it is not in here: that is the code in the page's code panel (night-walk-code.ts), which
// gets the objects this class hands out.
//
// Where she is depends on nothing but the time in the song. Pause and she stands still; seek
// back and she is where she was then, in the same pose, among the same crystals.
import {
  ACESFilmicToneMapping,
  AmbientLight,
  AnimationMixer,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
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
import { freeArea, prefersReducedMotion, type FreeArea } from './layout';
import { withSpecGloss } from './spec-gloss';
import { terrainVertexChunks } from './terrain-shader';

const TERRAIN = { width: 1000, length: 5000, columns: 200, rows: 1000, bins: 1024 };
// The landscape at rest, and how slowly it follows for a visitor who asked for less motion.
const ROUGHNESS = 1.3;
const SEED = 300;
const CALM_SECONDS = 0.5;
// The wire thins out between these distances from the camera. Far away the lines lie so close
// together that they closed the night off with a solid, shimmering band; thinned, the landscape
// melts into the horizon and the stars show through it.
const FADE = { from: 50, to: 420 };

// Where the crystals stand on the first stretch of road. The same pattern comes round again
// every `CRYSTAL_LAP` units, mirrored, so that there are crystals for as long as the song lasts.
const CRYSTALS: Array<[x: number, z: number]> = [
  [150, -120],
  [-30, -40],
  [85, -260],
  [150, 680],
  [-100, 560],
  [-64, 460],
  [-80, 160],
  [54, 380],
];
const CRYSTAL_LAP = 1400;
// A crystal is kept until it is this far behind the walker; then it takes its place in the next
// lap, as far ahead. The camera looks back down the road by default, so both ends are in view.
const CRYSTAL_BEHIND = 700;
// A crystal is full size up to this distance from her and gone at the next, like the landscape
// under it: it has shrunk to nothing long before it changes place.
const CRYSTAL_NEAR = 300;
const CRYSTAL_GONE = 480;

const WALKER_X = -10;
// The dress before the first snare: violet, so that she stands out against the pink landscape.
const DRESS_HUE = 265;
// The first part of the clip is a lead-in; the walk cycle proper starts here.
const WALK_START = 1.2916666269302368;
// Units per second of the song.
const WALK_SPEED = 6;
// She stops short of the far edge of the landscape, however long the piece is.
const WALK_END = TERRAIN.length / 2 - 300;
const SECOND_SCALE = 0.15;
const SECOND_CYCLE = 10;
const CAMERA_HEIGHT = 18;
const FIELD_OF_VIEW = 75;
// The share of the canvas height the walker needs to be seen whole.
const ROOM = 0.75;

export interface NightWalkOptions {
  /** Sized by CSS; the drawing follows its size. */
  canvas: HTMLCanvasElement;
  /** Whose `time` the walk follows: the player. */
  player: { readonly time: number };
  /** Folder that holds the `scifi`, `crystal` and `weaver` model folders. */
  assets: string;
  /** What lies over the canvas from the start, such as the control strip; see `avoid()`. */
  avoid?: Element[];
  /** Told what goes wrong after the scene is up: the second walker's model not loading. */
  onError?: (error: unknown) => void;
}

/** What the landscape is asked to be. The scene hands it to the shader on every frame. */
export interface TerrainShape {
  /** Which landscape it is: a place in an endless field of noise. */
  seed: Vector2;
  /** How much the fine detail counts: 1.3 at rest, more is rougher. */
  roughness: number;
}

/** A repeatable pseudo-random number in [0, 1000) for a given input. */
export function scatter(value: number): number {
  const s = Math.sin(value * 12.9898) * 43758.5453;
  return (s - Math.floor(s)) * 1000;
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
      for (const value of Object.values(material) as Array<{ isTexture?: boolean; dispose?: () => void } | null | undefined>) {
        if (value?.isTexture) value.dispose?.();
      }
      material.dispose();
    }
  });
}

const smooth = (value: number): number => {
  const x = Math.min(1, Math.max(0, value));
  return x * x * (3 - 2 * x);
};

/**
 * The night walk. It throws when the browser has no WebGL to give, and `ready` rejects when a
 * model cannot be loaded.
 *
 * Nothing in here listens to the music. The page's code panel recolours `materials`, reshapes
 * `terrain`, fills `bars` and sizes `crystals`; `render()` moves the walker to where the song
 * is and draws.
 */
export class NightWalk {
  /** Whether the camera travels with the walker or stays behind and watches her go. */
  cameraKeepsPace = true;
  /** Resolves once the walker and the crystals are in the scene. Use `materials` and `crystals` after it has. */
  readonly ready: Promise<void>;
  /** The walker's materials by name: `cloth_mat` (the dress), `body_mat`, `hair_outer_mat`, `hair_inner_mat`... */
  readonly materials: Record<string, MeshStandardMaterial> = {};
  /** The landscape: its seed and its roughness. */
  readonly terrain: TerrainShape = { seed: new Vector2(SEED, SEED), roughness: ROUGHNESS };
  /** The heights of the bars that stand on the landscape, 0 to 255: frequency runs across it. */
  readonly bars: Uint8Array;
  /** The crystals along the road. Each is a group at rest at scale 1: size it, turn it, lift it. */
  readonly crystals: Group[] = [];
  /** The walker, with the stars around her. The scene moves her along z; the rest is free. */
  readonly walker = new Group();
  /** The star field that travels with the walker. */
  readonly stars: Points<BufferGeometry, PointsMaterial>;
  /** The camera. Its place belongs to the visitor, who can orbit; `fov` and `zoom` are free. */
  readonly camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 1000);

  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly controls: OrbitControls;
  private readonly spectrum: DataTexture;
  private readonly land: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly uniforms: {
    uSpectrum: { value: DataTexture };
    uSeed: { value: Vector2 };
    uRestSeed: { value: Vector2 };
    uRoughness: { value: number };
  };
  private readonly loader = withSpecGloss(new GLTFLoader());
  private readonly lookAt = new Vector3();
  // Each crystal stands in a holder that the scene places along the road and grows into view.
  private readonly holders: Group[] = [];
  private readonly restOf = new Map<
    MeshStandardMaterial,
    { color: Color; emissive: Color | null; opacity: number; transparent: boolean; visible: boolean }
  >();
  // Colours on their way somewhere, for visitors who asked for less motion: material -> where to.
  private readonly gliding = new Map<MeshStandardMaterial, Color>();
  private readonly hue = new Color();
  private glideStep = 0;
  private readonly covers: Set<Element>;
  private readonly free: FreeArea = { left: 0, top: 0, right: 0, bottom: 0 };
  private readonly observer: ResizeObserver;
  private drawnWidth = 0;
  private drawnHeight = 0;
  private mixer?: AnimationMixer;
  private cycle = 1;
  private second?: { group: Group; mixer: AnimationMixer; root: Object3D };
  private wantSecond = false;
  private loadingSecond = false;
  private wire = true;
  private lastWall = 0;
  private disposed = false;

  constructor(private readonly options: NightWalkOptions) {
    const { canvas } = options;
    this.canvas = canvas;
    this.covers = new Set(options.avoid);
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    // Capped at 1.5x: the wire landscape is fill-rate bound, and lines this thin gain nothing.
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    // The look the scene was made with: tone-mapped, without sRGB encoding.
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;

    // On an upright screen the camera starts further back: she is as tall as the picture.
    if (canvas.clientHeight > canvas.clientWidth) this.camera.position.set(10, CAMERA_HEIGHT, 16);
    else this.camera.position.set(0, 0, 8);
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, {
      enableDamping: true,
      dampingFactor: 0.5,
      rotateSpeed: 2,
      minDistance: 15,
      maxDistance: 80,
      minPolarAngle: -Math.PI * 2,
      maxPolarAngle: Math.PI * 2,
    });

    const lamp = new PointLight('#ffffff', Math.PI, 0, 0);
    lamp.position.set(10, 10, 10);
    this.walker.position.set(WALKER_X, 0, 0);
    this.stars = this.createStars();
    this.walker.add(this.stars);

    // Terrain: all of it is computed in the vertex shader; JavaScript only sets uniforms.
    this.bars = new Uint8Array(TERRAIN.bins);
    this.spectrum = new DataTexture(this.bars, TERRAIN.bins, 1, RedFormat, UnsignedByteType);
    this.spectrum.minFilter = this.spectrum.magFilter = NearestFilter;
    this.spectrum.needsUpdate = true;
    this.uniforms = {
      uSpectrum: { value: this.spectrum },
      uSeed: { value: new Vector2(SEED, SEED) },
      uRestSeed: { value: new Vector2(400, 400) },
      uRoughness: { value: ROUGHNESS },
    };
    const chunks = terrainVertexChunks(TERRAIN);
    const wire = new MeshBasicMaterial({ wireframe: true, color: 'hotpink', transparent: true });
    wire.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${chunks.declarations}\nvarying float vTerrainDepth;`)
        .replace('#include <begin_vertex>', chunks.displace)
        .replace('#include <project_vertex>', '#include <project_vertex>\nvTerrainDepth = -mvPosition.z;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vTerrainDepth;')
        .replace(
          '#include <dithering_fragment>',
          [
            '#include <dithering_fragment>',
            `float terrainNear = 1.0 - smoothstep(${FADE.from.toFixed(1)}, ${FADE.to.toFixed(1)}, vTerrainDepth);`,
            'gl_FragColor.a *= terrainNear * terrainNear;',
          ].join('\n'),
        );
    };
    this.land = new Mesh(new PlaneGeometry(TERRAIN.width, TERRAIN.length, TERRAIN.columns, TERRAIN.rows), wire);
    this.land.rotation.x = -Math.PI / 2;
    // Before the stars, which are see-through too and do not write depth: they shine over the wire, not under it.
    this.land.renderOrder = -1;

    this.scene.add(new AmbientLight('#ffffff', Math.PI), lamp, this.walker, this.land);

    // Sized by the element, not the window. The same observer watches what covers the canvas:
    // an element that is shown or hidden changes size too.
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    for (const cover of this.covers) this.observer.observe(cover);
    this.resize();

    // They come on together: a road with crystals and nobody on it would look like the finished picture.
    this.ready = Promise.all([this.loadWalker(), this.loadCrystals()]).then(([model]) => {
      if (this.disposed || !model) return;
      this.walker.add(model);
      for (const holder of this.holders) this.scene.add(holder);
    });
    // Whoever awaits `ready` hears of a failure; this only keeps it from counting as unhandled
    // when nobody has asked yet.
    this.ready.catch(() => {});
  }

  /**
   * Sets a fully saturated colour from a hue in degrees. Any number works, negatives included.
   * For a visitor who asked their system for less motion the colour glides there instead of
   * jumping: a drum hit then tints the walker, and does not flash her.
   */
  readonly setHue = (material: MeshStandardMaterial, degrees: number): void => {
    this.hue.setHSL((((degrees % 360) + 360) % 360) / 360, 1, 0.5, LinearSRGBColorSpace);
    if (!prefersReducedMotion()) {
      material.color.copy(this.hue);
      return;
    }
    const target = this.gliding.get(material);
    if (target) target.copy(this.hue);
    else this.gliding.set(material, this.hue.clone());
  };

  private readonly glide = (target: Color, material: MeshStandardMaterial): void => {
    material.color.lerp(target, this.glideStep);
  };

  private createStars(): Points<BufferGeometry, PointsMaterial> {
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
    const map = new CanvasTexture(dot);
    const material = new PointsMaterial({ map, size: 0.3, sizeAttenuation: true, transparent: true, depthWrite: false });
    return new Points(geometry, material);
  }

  /** Loads the walker and gets her ready. She is handed back, not put in the scene: see `ready`. */
  private async loadWalker(): Promise<Object3D | null> {
    const gltf = await this.loader.loadAsync(`${this.options.assets}/scifi/scene.gltf`);
    if (this.disposed) {
      disposeTree(gltf.scene);
      return null;
    }
    Object.assign(this.materials, materialsByName(gltf.scene));
    const cloth = this.materials.cloth_mat;
    if (cloth) {
      cloth.opacity = 0.95;
      cloth.color.setHSL(DRESS_HUE / 360, 1, 0.5, LinearSRGBColorSpace);
    }
    // How she is at rest, to put her back between two runs of the code.
    for (const material of Object.values(this.materials)) {
      const emissive = material.emissive ? material.emissive.clone() : null;
      const { opacity, transparent, visible } = material;
      this.restOf.set(material, { color: material.color.clone(), emissive, opacity, transparent, visible });
    }
    this.wireframe = this.wire;
    const clip = gltf.animations[0];
    this.mixer = new AnimationMixer(gltf.scene);
    this.mixer.clipAction(clip).play();
    this.cycle = Math.max(0.1, clip.duration - WALK_START);
    return gltf.scene;
  }

  private async loadCrystals(): Promise<void> {
    const gltf = await this.loader.loadAsync(`${this.options.assets}/crystal/scene.gltf`);
    if (this.disposed) return disposeTree(gltf.scene);
    gltf.scene.scale.setScalar(0.5);
    for (let index = 0; index < CRYSTALS.length; index++) {
      const holder = new Group();
      const crystal = new Group();
      crystal.add(gltf.scene.clone());
      holder.add(crystal);
      this.holders.push(holder);
      this.crystals.push(crystal);
    }
  }

  /** Draws everything but the dress as wire. */
  set wireframe(on: boolean) {
    this.wire = on;
    for (const name in this.materials) {
      if (name !== 'cloth_mat') this.materials[name].wireframe = on;
    }
  }

  /** Shows or hides a second walker beside the first. Her model is loaded on first use. */
  set secondWalker(on: boolean) {
    this.wantSecond = on;
    if (this.second) this.second.group.visible = on;
    else if (on && !this.loadingSecond) {
      this.loadingSecond = true;
      this.loadSecond()
        .catch((error: unknown) => this.options.onError?.(error))
        .finally(() => (this.loadingSecond = false));
    }
  }

  private async loadSecond(): Promise<void> {
    const gltf = await this.loader.loadAsync(`${this.options.assets}/weaver/scene.gltf`);
    if (this.disposed || this.second) return disposeTree(gltf.scene);
    const group = new Group();
    group.scale.setScalar(SECOND_SCALE);
    group.add(gltf.scene);
    group.visible = this.wantSecond;
    const mixer = new AnimationMixer(gltf.scene);
    mixer.clipAction(gltf.animations[0]).setDuration(SECOND_CYCLE).play();
    this.second = { group, mixer, root: gltf.scene };
    this.scene.add(group);
  }

  /**
   * Keeps the walker clear of an element that lies over the canvas, such as the open code panel:
   * she is shown in what is left, whenever the element appears, goes or changes size.
   */
  avoid(element: Element): void {
    this.covers.add(element);
    this.observer.observe(element);
    this.place();
  }

  /**
   * The camera looks at the walker, which puts her in the middle of the canvas: half under the
   * open code panel, her feet under the strip. Shifting the view, not the camera, centres her in
   * what is left, and orbiting still turns around her.
   */
  private place(): void {
    const { camera, canvas } = this;
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    const free = freeArea(canvas, this.covers, this.free);
    const left = free.left;
    const bottom = height - free.bottom;
    camera.aspect = width / height;
    if (left === 0 && bottom === 0) {
      camera.clearViewOffset();
    } else {
      // Where she should stand, and how much smaller: the panel as a sheet on a phone leaves
      // less than half the height, and she is as tall as the picture.
      const centreX = (left + width) / 2;
      const centreY = (height - bottom) / 2;
      const scale = Math.min(1, (height - bottom) / (height * ROOM));
      // A view that is larger than the full picture shows more of the scene: a zoom that
      // leaves `camera.zoom` to the code in the panel.
      camera.setViewOffset(width, height, width / 2 - centreX / scale, height / 2 - centreY / scale, width / scale, height / scale);
    }
    camera.updateProjectionMatrix();
  }

  private resize(): void {
    const width = this.canvas.clientWidth;
    const height = Math.max(1, this.canvas.clientHeight);
    const resized = width !== this.drawnWidth || height !== this.drawnHeight;
    if (resized) this.renderer.setSize((this.drawnWidth = width), (this.drawnHeight = height), false);
    this.place();
    // Resizing clears the drawing: paint at once, or there is a blank frame.
    if (resized) this.render();
  }

  /**
   * Moves the scene to where the song is and draws it. Call it on every frame, after whatever
   * the music did to the objects.
   */
  render(): void {
    const wall = performance.now();
    // Wall-clock time only eases things the visitor does: the orbit, and colours that glide.
    const dt = this.lastWall ? Math.min((wall - this.lastWall) / 1000, 0.1) : 0;
    this.lastWall = wall;
    const seconds = Math.max(0, this.options.player.time) / 1000;
    const calm = prefersReducedMotion();

    // Orbit freely, but always from the same height.
    this.controls.update();
    this.camera.position.y = CAMERA_HEIGHT;

    // Her pose and her place are both read off the song's clock.
    this.mixer?.setTime(WALK_START + (seconds % this.cycle));
    const body = this.walker.position;
    const z = Math.min(WALK_SPEED * seconds, WALK_END);
    const step = z - body.z;
    body.z = z;
    // Moving the camera by the same step keeps whatever view the visitor has orbited to;
    // without it she walks past and is followed from behind at the far end of the leash.
    if (this.cameraKeepsPace) this.camera.position.z += step;
    this.controls.target.set(body.x, body.y + 13, body.z);
    this.camera.lookAt(this.lookAt.set(body.x, body.y + 10, body.z));
    this.stars.position.y = 3 * Math.sin(seconds / 6);

    if (this.second?.group.visible) {
      this.second.mixer.setTime(seconds % SECOND_CYCLE);
      this.second.root.position.z = z / SECOND_SCALE;
    }

    // Each crystal stands in the lap of the pattern that is nearest to her.
    for (let index = 0; index < this.holders.length; index++) {
      const x = CRYSTALS[index][0];
      const start = CRYSTALS[index][1];
      const lap = Math.ceil((z - CRYSTAL_BEHIND - start) / CRYSTAL_LAP);
      const ahead = start + lap * CRYSTAL_LAP - z;
      const holder = this.holders[index];
      // Every other lap is mirrored about the road, so the second stretch does not look like the first.
      holder.position.set(lap % 2 === 0 ? x : 2 * WALKER_X - x, 0, z + ahead);
      holder.scale.setScalar(Math.max(1e-4, smooth((CRYSTAL_GONE - Math.abs(ahead)) / (CRYSTAL_GONE - CRYSTAL_NEAR))));
    }

    if (this.gliding.size > 0) {
      this.glideStep = 1 - Math.exp(-dt / 0.7);
      this.gliding.forEach(this.glide);
    }

    // The only per-frame data the terrain needs: its shape, and the bars (1 KB).
    this.spectrum.needsUpdate = true;
    if (calm) {
      // Less motion: the landscape keeps the shape it has, and swells slowly where it would snap.
      this.uniforms.uRoughness.value += (this.terrain.roughness - this.uniforms.uRoughness.value) * (1 - Math.exp(-dt / CALM_SECONDS));
    } else {
      this.uniforms.uSeed.value.copy(this.terrain.seed);
      this.uniforms.uRoughness.value = this.terrain.roughness;
    }

    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Everything the code in the panel may have touched, back to how the scene made it: colours,
   * sizes and turns, and whether a thing is shown or see-through. Where the walker is along the
   * road, and where the visitor has turned the camera, are left alone.
   */
  reset(): void {
    this.gliding.clear();
    for (const name in this.materials) {
      const material = this.materials[name];
      const was = this.restOf.get(material);
      if (was) {
        material.color.copy(was.color);
        if (was.emissive) material.emissive.copy(was.emissive);
        material.opacity = was.opacity;
        material.visible = was.visible;
        if (material.transparent !== was.transparent) {
          material.transparent = was.transparent;
          // three.js sorts and blends see-through things differently: it has to look at the material again.
          material.needsUpdate = true;
        }
      }
      // The switch in the strip owns this one; the dress is never drawn as wire.
      material.wireframe = this.wire && name !== 'cloth_mat';
    }
    this.terrain.seed.set(SEED, SEED);
    this.terrain.roughness = ROUGHNESS;
    this.uniforms.uSeed.value.set(SEED, SEED);
    this.uniforms.uRoughness.value = ROUGHNESS;
    this.bars.fill(0);
    for (const crystal of this.crystals) {
      crystal.position.set(0, 0, 0);
      crystal.rotation.set(0, 0, 0);
      crystal.scale.setScalar(1);
      crystal.visible = true;
    }
    this.walker.position.x = WALKER_X;
    this.walker.position.y = 0;
    this.walker.rotation.set(0, 0, 0);
    this.walker.scale.setScalar(1);
    this.walker.visible = true;
    this.stars.rotation.set(0, 0, 0);
    this.stars.scale.setScalar(1);
    this.stars.visible = true;
    this.camera.fov = FIELD_OF_VIEW;
    this.camera.zoom = 1;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    this.disposed = true;
    this.observer.disconnect();
    this.controls.dispose();
    disposeTree(this.scene);
    this.spectrum.dispose();
    this.renderer.dispose();
  }
}
