// A small scene in plain three.js: one block per pad, a ring of bars around them and a striped
// sun on the horizon.
//
// The scene only builds its objects, hands them out and draws them. What the music does to them
// is not in here: that is the code in the page's code panel (monoliths-code.ts), which moves
// these very objects.
import {
  AmbientLight,
  BoxGeometry,
  Color,
  DirectionalLight,
  EdgesGeometry,
  type Euler,
  Fog,
  GridHelper,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  PerspectiveCamera,
  Scene,
  Shape,
  ShapeGeometry,
  type Vector3,
  WebGLRenderer,
} from 'three';
import { freeArea, type FreeArea } from './layout';

const BARS = 72;
const RING_RADIUS = 13;
const BLOCK_SIZE = 2.2;
const BLOCK_SPACING = 3.4;
const SUN_RADIUS = 9;
// How much of the sun's lower half shows above the floor, as a fraction of its radius.
const SUN_DIP = 0.3;
const SUN_BANDS = ['#ffd23f', '#ffc04a', '#ffab5c', '#ff9670', '#ff8389', '#ff74a0', '#ff69b4', '#e85cb8', '#c44fbb'];

const FIELD_OF_VIEW = 42;
const DEGREES = Math.PI / 180;
// The camera looks at the middle of the blocks from a little above the floor: low enough to keep
// the far end of the floor, and the sun that stands on it, inside the picture.
const TARGET_HEIGHT = 2.4;
const ELEVATION = 10.5 * DEGREES;
const DISTANCE = 27;
// Half the width that has to stay in view at the blocks: the row of them, turning, and some air.
const HALF_WIDTH = 7.5;
// The floor fades out between these two distances beyond the blocks, as seen from the camera.
// The sun stands where it is gone.
const FADE_FROM = 4;
const FADE_TO = 56;

export type Block = Mesh<BoxGeometry, MeshStandardMaterial>;
export type Bar = Mesh<BoxGeometry, MeshBasicMaterial>;
type Band = Mesh<ShapeGeometry, MeshBasicMaterial>;

/** One horizontal slice of a disc, between two heights. */
function discBand(radius: number, from: number, to: number): ShapeGeometry {
  const steps = 12;
  const shape = new Shape();
  for (let step = 0; step <= steps; step++) {
    const y = from + ((to - from) * step) / steps;
    const x = Math.sqrt(Math.max(0, radius * radius - y * y));
    if (step === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let step = steps; step >= 0; step--) {
    const y = from + ((to - from) * step) / steps;
    shape.lineTo(-Math.sqrt(Math.max(0, radius * radius - y * y)), y);
  }
  return new ShapeGeometry(shape);
}

/** Everything about an object that the code panel is likely to change, to put it back later. */
interface Rest {
  object: Object3D;
  position: Vector3;
  rotation: Euler;
  scale: Vector3;
  visible: boolean;
  color?: Color;
  emissive?: Color;
  emissiveIntensity?: number;
  opacity?: number;
  transparent?: boolean;
  wireframe?: boolean;
  /** `visible` of the material; `visible` above is the object's. */
  shown?: boolean;
}

type Paint = Partial<
  Pick<MeshStandardMaterial, 'color' | 'emissive' | 'emissiveIntensity' | 'opacity' | 'transparent' | 'wireframe' | 'visible' | 'needsUpdate'>
>;

function remember(object: Object3D): Rest {
  const material = (object as { material?: Paint }).material;
  return {
    object,
    position: object.position.clone(),
    rotation: object.rotation.clone(),
    scale: object.scale.clone(),
    visible: object.visible,
    color: material?.color?.clone(),
    emissive: material?.emissive?.clone(),
    emissiveIntensity: material?.emissiveIntensity,
    opacity: material?.opacity,
    transparent: material?.transparent,
    wireframe: material?.wireframe,
    shown: material?.visible,
  };
}

function restore(rest: Rest): void {
  const { object } = rest;
  object.position.copy(rest.position);
  object.rotation.copy(rest.rotation);
  object.scale.copy(rest.scale);
  object.visible = rest.visible;
  const material = (object as { material?: Paint }).material;
  if (!material) return;
  if (rest.color) material.color?.copy(rest.color);
  if (rest.emissive) material.emissive?.copy(rest.emissive);
  if (rest.emissiveIntensity !== undefined) material.emissiveIntensity = rest.emissiveIntensity;
  if (rest.opacity !== undefined) material.opacity = rest.opacity;
  if (rest.wireframe !== undefined) material.wireframe = rest.wireframe;
  if (rest.shown !== undefined) material.visible = rest.shown;
  if (rest.transparent !== undefined && material.transparent !== rest.transparent) {
    material.transparent = rest.transparent;
    // three.js sorts and blends see-through things differently: it has to look at the material again.
    material.needsUpdate = true;
  }
}

export interface KitSceneOptions {
  /** Sized by CSS; the drawing follows its size. */
  canvas: HTMLCanvasElement;
  /** One block per colour, left to right. */
  colors: string[];
  /** What lies over the canvas from the start, such as the control strip; see `avoid()`. */
  avoid?: Element[];
}

/**
 * The monoliths. It throws when the browser has no WebGL to give.
 *
 * Nothing in here listens to the music: the page's code panel moves `blocks`, `bars`, `kit`,
 * `ring` and `sun`, and `render()` draws them as they are.
 */
export class KitScene {
  /** One block per colour. Its origin is at its base, so a block that is scaled grows up from the floor. */
  readonly blocks: Block[];
  /** The bars of the ring, each with a material of its own. At rest `scale.y` is 0.05. */
  readonly bars: Bar[] = [];
  /** The group that holds the blocks: turn it and they go round together. */
  readonly kit = new Group();
  /** The group that holds the bars. */
  readonly ring = new Group();
  /** The striped disc on the horizon; its children are the stripes, top first. */
  readonly sun = new Group();
  /** Placed to fit the canvas; `reset()` and every resize place it again. */
  readonly camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 300);

  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  // Distance dims the bars at the back of the ring; `place()` sets how far that reaches.
  private readonly fog = new Fog('#1d0040', 1, 100);
  private readonly grid: GridHelper;
  private readonly blockGeometry = new BoxGeometry(BLOCK_SIZE, BLOCK_SIZE, BLOCK_SIZE).translate(0, BLOCK_SIZE / 2, 0);
  private readonly edgeGeometry = new EdgesGeometry(this.blockGeometry);
  private readonly edgeMaterials: LineBasicMaterial[] = [];
  private readonly outlines: LineSegments[] = [];
  private readonly barGeometry = new BoxGeometry(0.16, 1, 0.16).translate(0, 0.5, 0);
  private readonly rest: Rest[];
  private readonly covers: Set<Element>;
  private readonly free: FreeArea = { left: 0, top: 0, right: 0, bottom: 0 };
  private readonly observer: ResizeObserver;
  private drawnWidth = 0;
  private drawnHeight = 0;

  constructor(options: KitSceneOptions) {
    const { canvas, colors } = options;
    this.canvas = canvas;
    this.covers = new Set(options.avoid);
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.scene.fog = this.fog;

    // The same colour for the centre lines as for the rest: a bright one would cut through the blocks.
    this.grid = new GridHelper(200, 200, '#5a1a7a', '#5a1a7a');
    // The canvas is see-through and the page's own gradient is the sky, so the floor cannot fade
    // to one fog colour: its lines turn transparent with distance instead.
    this.grid.material.transparent = true;
    this.grid.material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <fog_fragment>',
        'gl_FragColor.a *= 1.0 - smoothstep( fogNear, fogFar, vFogDepth );',
      );
    };
    const light = new DirectionalLight('#ffffff', 1.7);
    light.position.set(6, 12, 8);
    this.scene.add(new AmbientLight('#ffffff', 0.5), this.grid, light, this.kit, this.ring, this.sun);

    this.blocks = colors.map((color, index) => {
      const material = new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.05, roughness: 0.4 });
      const block: Block = new Mesh(this.blockGeometry, material);
      block.position.x = (index - (colors.length - 1) / 2) * BLOCK_SPACING;
      // A lighter outline, so a block reads as a solid even where a face is in the shade.
      const edgeMaterial = new LineBasicMaterial({ color: new Color(color).lerp(new Color('#ffffff'), 0.4) });
      this.edgeMaterials.push(edgeMaterial);
      const outline = new LineSegments(this.edgeGeometry, edgeMaterial);
      this.outlines.push(outline);
      block.add(outline);
      this.kit.add(block);
      return block;
    });

    for (let index = 0; index < BARS; index++) {
      // A material each, so that the code panel can colour one bar without colouring them all.
      const bar: Bar = new Mesh(this.barGeometry, new MeshBasicMaterial({ color: '#c92a80' }));
      const angle = (index / BARS) * Math.PI * 2;
      bar.position.set(Math.cos(angle) * RING_RADIUS, 0, Math.sin(angle) * RING_RADIUS);
      bar.scale.y = 0.05;
      this.ring.add(bar);
      this.bars.push(bar);
    }

    // The sun: stripes of a disc that get thinner towards the horizon, with the night showing between them.
    const slice = ((1 + SUN_DIP) * SUN_RADIUS) / SUN_BANDS.length;
    SUN_BANDS.forEach((color, index) => {
      const top = SUN_RADIUS - slice * index;
      const gap = slice * 0.08 * index;
      const material = new MeshBasicMaterial({ color, fog: false, transparent: true, opacity: 0.9 });
      this.sun.add(new Mesh(discBand(SUN_RADIUS, top - slice + gap, top), material));
    });
    // On the floor, where the floor has faded out.
    this.sun.position.set(0, SUN_DIP * SUN_RADIUS, -FADE_TO);

    // The outlines too: the code reaches them as `blocks[i].children[0]`.
    this.rest = [...this.blocks, ...this.outlines, ...this.bars, ...this.sun.children, this.kit, this.ring, this.sun].map(remember);

    // Sized by the element, not the window: the canvas may be resized without the window changing.
    // The same observer watches what covers the canvas: an element that is shown or hidden changes
    // size too.
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    for (const cover of this.covers) this.observer.observe(cover);
    this.resize();
  }

  /**
   * Keeps the picture clear of an element that lies over the canvas, such as the open code panel:
   * the camera frames the blocks in what is left, whenever the element appears, goes or changes size.
   */
  avoid(element: Element): void {
    this.covers.add(element);
    this.observer.observe(element);
  }

  /** Places the camera for the shape of the canvas and of what is free of it. */
  private place(): void {
    const { camera, canvas, fog } = this;
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    const free = freeArea(canvas, this.covers, this.free);
    camera.aspect = width / height;
    // A narrow view sees less to the sides: step back until the blocks fit again.
    const reach = Math.tan((FIELD_OF_VIEW / 2) * DEGREES) * ((free.right - free.left) / height);
    const distance = Math.max(DISTANCE, HALF_WIDTH / reach);
    camera.position.set(0, TARGET_HEIGHT + Math.sin(ELEVATION) * distance, Math.cos(ELEVATION) * distance);
    camera.lookAt(0, TARGET_HEIGHT, 0);
    // Centre the picture in the free part instead of in the canvas.
    const shiftX = (free.left + free.right - width) / 2;
    const shiftY = (free.top + free.bottom - height) / 2;
    if (shiftX !== 0 || shiftY !== 0) camera.setViewOffset(width, height, -shiftX, -shiftY, width, height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    fog.near = distance + FADE_FROM;
    fog.far = distance + FADE_TO;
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

  /** Draws one frame. It changes nothing: call it after whatever moves the objects. */
  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Puts every object back to rest: place, turn, size, colour and glow, and whether it is shown,
   * see-through or drawn as wire. The outlines of the blocks go back with them.
   */
  reset(): void {
    for (const entry of this.rest) restore(entry);
    this.place();
  }

  dispose(): void {
    this.observer.disconnect();
    this.blockGeometry.dispose();
    this.edgeGeometry.dispose();
    this.barGeometry.dispose();
    for (const material of this.edgeMaterials) material.dispose();
    for (const block of this.blocks) block.material.dispose();
    for (const bar of this.bars) bar.material.dispose();
    for (const band of this.sun.children as Band[]) {
      band.geometry.dispose();
      band.material.dispose();
    }
    this.grid.geometry.dispose();
    this.grid.material.dispose();
    this.renderer.dispose();
  }
}
