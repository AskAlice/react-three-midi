// A small scene in plain three.js, shared by the Svelte, Solid and Angular examples so that each
// of them only has to show its own binding: one block per drum, a ring of bars around them and a
// striped sun on the horizon.
//
// The scene only builds its objects, hands them out and draws them. What the music does to them
// is not in here: that is the code in the page's code panel (kitReactions.js), which moves these
// very objects.
import {
  AmbientLight,
  BoxGeometry,
  Color,
  DirectionalLight,
  EdgesGeometry,
  Fog,
  GridHelper,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Shape,
  ShapeGeometry,
  WebGLRenderer,
} from 'three';
import { DRUMS } from './song';

export const KIT_COLORS = DRUMS.map((drum) => drum.color);

/** What the picture shows, for the canvas: `<canvas role="img" aria-label={KIT_LABEL}>`. */
export const KIT_LABEL =
  'Four coloured blocks on a grid floor, one per drum, each jumping when its drum is hit. ' +
  'Around them a ring of bars follows the sound, and a striped sun on the horizon swells with the beat.';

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
// Half the width that has to stay in view at the blocks: the four of them and some air.
const HALF_WIDTH = 7.5;
// The floor fades out between these two distances beyond the blocks, as seen from the camera.
// The sun stands where it is gone.
const FADE_FROM = 4;
const FADE_TO = 56;

/** One horizontal slice of a disc, between two heights. */
function discBand(radius, from, to) {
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
function remember(object) {
  const material = object.material;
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

function restore(rest) {
  const { object } = rest;
  object.position.copy(rest.position);
  object.rotation.copy(rest.rotation);
  object.scale.copy(rest.scale);
  object.visible = rest.visible;
  const material = object.material;
  if (!material) return;
  if (rest.color) material.color.copy(rest.color);
  if (rest.emissive) material.emissive.copy(rest.emissive);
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

/**
 * @typedef {object} KitScene
 * @property {import('three').Mesh[]} blocks One block per drum, in the order of `DRUMS`. Its origin is at its base,
 *   so a block that is scaled grows up from the floor.
 * @property {import('three').Mesh[]} bars The bars of the ring, each with a material of its own. At rest `scale.y` is 0.05.
 * @property {import('three').Group} ring The group that holds the bars.
 * @property {import('three').Group} sun The striped disc on the horizon; its children are the stripes, top first.
 * @property {import('three').Scene} scene
 * @property {import('three').PerspectiveCamera} camera Placed to fit the canvas; `reset()` and every resize place it again.
 * @property {() => void} render Draws one frame. It changes nothing: call it after whatever moves the objects.
 * @property {(element: Element) => void} avoid Keeps the picture clear of an element that lies over the canvas, such
 *   as the open code panel: the camera frames the blocks in what is left, whenever the element appears, goes or
 *   changes size.
 * @property {() => void} reset Puts every object back to rest: place, turn, size, colour and glow, and whether it is
 *   shown, see-through or drawn as wire. The outlines of the blocks go back with them.
 * @property {() => void} dispose
 */

/**
 * @param {HTMLCanvasElement} canvas Sized by CSS; the drawing follows its size.
 * @param {object} [options]
 * @param {Element[]} [options.avoid] What lies over the canvas from the start; see `avoid()`.
 *   Default: the page's `.strip`, if it has one.
 * @returns {KitScene}
 */
export function createKitScene(canvas, options = {}) {
  const covers = new Set(options.avoid ?? [document.querySelector('.strip')].filter(Boolean));
  // The part of the canvas that nothing covers, in pixels from its top left corner. One object, reused.
  const free = { left: 0, top: 0, right: 0, bottom: 0 };
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  const scene = new Scene();
  // Distance dims the bars at the back of the ring; `place()` sets how far that reaches.
  const fog = new Fog('#1d0040', 1, 100);
  scene.fog = fog;
  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 300);

  // The same colour for the centre lines as for the rest: a bright one would cut through the blocks.
  const grid = new GridHelper(200, 200, '#5a1a7a', '#5a1a7a');
  // The canvas is see-through and the page's own gradient is the sky, so the floor cannot fade
  // to one fog colour: its lines turn transparent with distance instead.
  grid.material.transparent = true;
  grid.material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <fog_fragment>',
      'gl_FragColor.a *= 1.0 - smoothstep( fogNear, fogFar, vFogDepth );',
    );
  };
  scene.add(new AmbientLight('#ffffff', 0.5), grid);
  const light = new DirectionalLight('#ffffff', 1.7);
  light.position.set(6, 12, 8);
  scene.add(light);

  const blockGeometry = new BoxGeometry(BLOCK_SIZE, BLOCK_SIZE, BLOCK_SIZE).translate(0, BLOCK_SIZE / 2, 0);
  const edgeGeometry = new EdgesGeometry(blockGeometry);
  const edgeMaterials = [];
  const outlines = [];
  const blocks = KIT_COLORS.map((color, index) => {
    const block = new Mesh(blockGeometry, new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.05, roughness: 0.4 }));
    block.position.x = (index - (KIT_COLORS.length - 1) / 2) * BLOCK_SPACING;
    // A lighter outline, so a block reads as a solid even where a face is in the shade.
    const edgeMaterial = new LineBasicMaterial({ color: new Color(color).lerp(new Color('#ffffff'), 0.4) });
    edgeMaterials.push(edgeMaterial);
    const outline = new LineSegments(edgeGeometry, edgeMaterial);
    outlines.push(outline);
    block.add(outline);
    scene.add(block);
    return block;
  });

  const ring = new Group();
  const barGeometry = new BoxGeometry(0.16, 1, 0.16).translate(0, 0.5, 0);
  const bars = [];
  for (let index = 0; index < BARS; index++) {
    // A material each, so that the code panel can colour one bar without colouring them all.
    const bar = new Mesh(barGeometry, new MeshBasicMaterial({ color: '#c92a80' }));
    const angle = (index / BARS) * Math.PI * 2;
    bar.position.set(Math.cos(angle) * RING_RADIUS, 0, Math.sin(angle) * RING_RADIUS);
    bar.scale.y = 0.05;
    ring.add(bar);
    bars.push(bar);
  }
  scene.add(ring);

  // The sun: stripes of a disc that get thinner towards the horizon, with the night showing between them.
  const sun = new Group();
  const slice = ((1 + SUN_DIP) * SUN_RADIUS) / SUN_BANDS.length;
  SUN_BANDS.forEach((color, index) => {
    const top = SUN_RADIUS - slice * index;
    const gap = slice * 0.08 * index;
    const material = new MeshBasicMaterial({ color, fog: false, transparent: true, opacity: 0.9 });
    sun.add(new Mesh(discBand(SUN_RADIUS, top - slice + gap, top), material));
  });
  // On the floor, where the floor has faded out.
  sun.position.set(0, SUN_DIP * SUN_RADIUS, -FADE_TO);
  scene.add(sun);

  // The outlines too: the code reaches them as `blocks[i].children[0]`.
  const rest = [...blocks, ...outlines, ...bars, ...sun.children, ring, sun].map(remember);

  /** Works out `free`: the canvas, less the bands and columns that the covering elements take from its edges. */
  const measure = (width, height) => {
    const box = canvas.getBoundingClientRect();
    free.left = 0;
    free.top = 0;
    free.right = width;
    free.bottom = height;
    for (const cover of covers) {
      const rect = cover.getBoundingClientRect();
      const left = Math.max(0, rect.left - box.left);
      const right = Math.min(width, rect.right - box.left);
      const top = Math.max(0, rect.top - box.top);
      const bottom = Math.min(height, rect.bottom - box.top);
      if (right - left >= width * 0.9) {
        // As wide as the canvas: a band along the bottom (the strip, the panel as a sheet) or the top.
        if (top + bottom > height) free.bottom = Math.min(free.bottom, top);
        else free.top = Math.max(free.top, bottom);
      } else if (bottom - top >= height * 0.5) {
        // Tall: a column on the left (the panel on a wide screen) or on the right.
        if (left + right < width) free.left = Math.max(free.left, right);
        else free.right = Math.min(free.right, left);
      }
    }
    // Something that leaves next to nothing is not worth squeezing the picture for.
    if (free.right - free.left < width * 0.3) {
      free.left = 0;
      free.right = width;
    }
    if (free.bottom - free.top < height * 0.25) {
      free.top = 0;
      free.bottom = height;
    }
  };

  /** Places the camera for the shape of the canvas and of what is free of it. */
  const place = () => {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    measure(width, height);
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
  };

  const render = () => renderer.render(scene, camera);

  // Sized by the element, not the window: the canvas may be resized without the window changing.
  // The same observer watches what covers the canvas: an element that is shown or hidden changes
  // size too.
  let drawnWidth = 0;
  let drawnHeight = 0;
  const resize = () => {
    const width = canvas.clientWidth;
    const height = Math.max(1, canvas.clientHeight);
    const resized = width !== drawnWidth || height !== drawnHeight;
    if (resized) renderer.setSize((drawnWidth = width), (drawnHeight = height), false);
    place();
    // Resizing clears the drawing: paint at once, or there is a blank frame.
    if (resized) render();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  for (const cover of covers) observer.observe(cover);
  resize();

  return {
    blocks,
    bars,
    ring,
    sun,
    scene,
    camera,
    render,
    avoid(element) {
      covers.add(element);
      observer.observe(element);
    },
    reset() {
      for (const entry of rest) restore(entry);
      place();
    },
    dispose() {
      observer.disconnect();
      blockGeometry.dispose();
      edgeGeometry.dispose();
      barGeometry.dispose();
      for (const material of edgeMaterials) material.dispose();
      for (const block of blocks) block.material.dispose();
      for (const bar of bars) bar.material.dispose();
      for (const band of sun.children) {
        band.geometry.dispose();
        band.material.dispose();
      }
      grid.geometry.dispose();
      grid.material.dispose();
      renderer.dispose();
    },
  };
}
