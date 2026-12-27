// The stage: the three.js objects that the code in the panel can reach.
//
// What the music does to this scene is not written as hooks inside its components. It is the
// plain code in reactions.js, which the code panel runs and a visitor can change while the music
// plays. Plain code cannot call useGLTF() or hold a ref, so each component puts what it made
// here when it mounts and takes it away when it unmounts:
//
//   useEffect(() => onStage({ walker: group.current }), []);
//
// Everything else about the components stays declarative.
import { Color, LinearSRGBColorSpace } from 'three';
import { create } from 'zustand';
import { DRUMS } from '../shared/song';
import { useScene } from './store';

// One query, asked on every frame: whether the visitor asked their system for less motion.
const lessMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

/**
 * True for a visitor who asked for less motion. The code in the panel is not asked to care: the
 * scene softens what it does instead. Colours glide where they would jump (`setHue` below), the
 * landscape keeps its shape and follows slowly (Terrain.jsx), and the sky holds still
 * (SciFiGirl.jsx).
 */
export const calm = () => lessMotion?.matches ?? false;

// One of each, and any number of crystals. All of them are there once the models have loaded.
const parts = { materials: null, terrain: null, bars: null, walker: null, stars: null, camera: null };
const crystals = [];

/**
 * For React: whether every part is on the stage, and a number that changes whenever one comes
 * or goes. The parts themselves stay out of the store: they are three.js objects that change on
 * every frame, and nothing should re-render for that.
 */
export const useStage = create(() => ({ ready: false, version: 0 }));

// How each thing was when it came on stage, to put it back between two runs of the code. Kept
// per object: a model that is mounted again is the same cached object, already known.
const rest = new WeakMap();

const restOfMaterial = (material) => ({
  color: material.color.clone(),
  emissive: material.emissive?.clone(),
  opacity: material.opacity,
  transparent: material.transparent,
  visible: material.visible,
});
const restOfObject = (object) => ({ position: object.position.clone(), visible: object.visible });
const restOfTerrain = (terrain) => ({ seed: terrain.seed.clone(), roughness: terrain.roughness });
const restOfCamera = (camera) => ({ fov: camera.fov });

function remember(thing, describe) {
  if (thing && !rest.has(thing)) rest.set(thing, describe(thing));
}

function changed() {
  const ready = crystals.length > 0 && Object.values(parts).every(Boolean);
  useStage.setState((state) => ({ ready, version: state.version + 1 }));
}

/**
 * Puts parts on the stage: `materials` (of the walker), `terrain` (the seed and the roughness of
 * the landscape), `bars` (the bytes of its spectrum texture), `walker`, `stars`, `camera`, and
 * `crystal` for one more crystal. Returns the function that takes them off again, which makes it
 * the body of an effect.
 */
export function onStage({ crystal, ...added }) {
  Object.assign(parts, added);
  if (crystal) crystals.push(crystal);
  for (const material of Object.values(added.materials ?? {})) remember(material, restOfMaterial);
  remember(added.terrain, restOfTerrain);
  remember(added.walker, restOfObject);
  remember(added.stars, restOfObject);
  remember(added.camera, restOfCamera);
  remember(crystal, restOfObject);
  changed();
  return () => {
    // Only what is still ours: under StrictMode, and on a hot reload, the next one may be there already.
    for (const name in added) if (parts[name] === added[name]) parts[name] = null;
    if (crystals.includes(crystal)) crystals.splice(crystals.indexOf(crystal), 1);
    changed();
  };
}

// Colours on their way somewhere, for visitors who asked for less motion: material -> where to.
const gliding = new Map();
const hue = new Color();

/**
 * Sets a fully saturated colour from a hue in degrees. Any number works, negatives included.
 * For a visitor who asked their system for less motion the colour glides there instead of
 * jumping: a drum hit then tints the walker, and does not flash her.
 */
export function setHue(material, degrees) {
  hue.setHSL((((degrees % 360) + 360) % 360) / 360, 1, 0.5, LinearSRGBColorSpace);
  if (!calm()) {
    // Also ends a glide that was under way when the visitor changed their mind.
    gliding.delete(material);
    material.color.copy(hue);
    return;
  }
  const target = gliding.get(material);
  if (target) target.copy(hue);
  else gliding.set(material, hue.clone());
}

// How far a gliding colour gets in this frame. Kept out here, with the function that uses it,
// so that a frame allocates nothing.
let glideStep = 0;
const glide = (target, material) => material.color.lerp(target, glideStep);

/** Moves the gliding colours on by one frame of `seconds`. The walker calls it in her frame loop. */
export function glideHues(seconds) {
  if (gliding.size === 0) return;
  glideStep = 1 - Math.exp(-seconds / 0.7);
  gliding.forEach(glide);
}

/** A repeatable pseudo-random number in [0, 1000) for a given input. */
export function scatter(value) {
  const s = Math.sin(value * 12.9898) * 43758.5453;
  return (s - Math.floor(s)) * 1000;
}

/**
 * Everything the code may have touched, back to how the components made it. The panel calls it
 * before and after every run, so that an edit starts from the same scene and a line that was
 * deleted leaves nothing behind.
 */
function reset() {
  gliding.clear();
  const wireframe = useScene.getState().wireframe;
  for (const [name, material] of Object.entries(parts.materials ?? {})) {
    const was = rest.get(material);
    material.color.copy(was.color);
    if (was.emissive) material.emissive.copy(was.emissive);
    material.opacity = was.opacity;
    material.visible = was.visible;
    if (material.transparent !== was.transparent) {
      material.transparent = was.transparent;
      // three.js sorts and blends see-through things differently: it has to look at the material again.
      material.needsUpdate = true;
    }
    // The switch in the strip owns this one; the dress is never drawn as wire.
    material.wireframe = wireframe && name !== 'cloth_mat';
  }
  if (parts.terrain) {
    const was = rest.get(parts.terrain);
    parts.terrain.seed.copy(was.seed);
    parts.terrain.roughness = was.roughness;
  }
  parts.bars?.fill(0);
  for (const crystal of crystals) {
    const was = rest.get(crystal);
    crystal.position.copy(was.position);
    crystal.rotation.set(0, 0, 0);
    crystal.scale.setScalar(1);
    crystal.visible = was.visible;
  }
  if (parts.walker) {
    // She walks on along z by herself; where she stands across the road and how tall she is are hers to lose.
    const was = rest.get(parts.walker);
    parts.walker.position.x = was.position.x;
    parts.walker.position.y = was.position.y;
    parts.walker.rotation.set(0, 0, 0);
    parts.walker.scale.setScalar(1);
    parts.walker.visible = was.visible;
  }
  if (parts.stars) {
    parts.stars.rotation.set(0, 0, 0);
    parts.stars.scale.setScalar(1);
    parts.stars.visible = rest.get(parts.stars).visible;
  }
  if (parts.camera) {
    parts.camera.fov = rest.get(parts.camera).fov;
    parts.camera.zoom = 1;
    parts.camera.updateProjectionMatrix();
  }
}

/** The stage in the form `attachLiveCode` takes: the legend, the things themselves, and `reset`. */
export const liveStage = {
  names: [
    { name: 'materials', about: "the walker's THREE materials: cloth_mat (her dress), body_mat, hair_outer_mat, hair_inner_mat..." },
    { name: 'setHue', about: 'setHue(material, degrees): a saturated colour. It glides there if the visitor asked for less motion' },
    { name: 'terrain', about: 'the landscape: terrain.seed (a THREE.Vector2: which landscape it is), terrain.roughness (1.3 at rest)' },
    { name: 'scatter', about: 'scatter(n): a number from 0 to 1000 that looks random and is the same for the same n' },
    { name: 'bars', about: 'Uint8Array(1024), 0 to 255: the heights of the bars that stand on the landscape' },
    { name: 'crystals', about: 'the crystals along the road, each a THREE.Group: scale, rotation, position' },
    { name: 'stars', about: 'the star field around the walker, a THREE.Group: scale, rotation' },
    { name: 'walker', about: 'the walker herself, a THREE.Group: scale, rotation' },
    { name: 'camera', about: 'the THREE.PerspectiveCamera: zoom or fov, then camera.updateProjectionMatrix()' },
    { name: 'DRUMS', about: '[{ note, name, color }] for kick, snare, tom and hat' },
  ],
  // Copies of the lists: what the code takes out of one is still there for the next run.
  values: () => ({
    ...parts,
    materials: { ...parts.materials },
    crystals: [...crystals],
    setHue,
    scatter,
    DRUMS: DRUMS.map((drum) => ({ ...drum })),
  }),
  reset,
};
