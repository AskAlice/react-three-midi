// What the code in the panel can reach, and how the scene is put back to rest between two runs
// of it. The objects are the ones KitScene.vue declares in its template, collected through
// template refs.
import { Color } from 'three';
import { DRUMS } from '../shared/song';

const WHITE = new Color('#ffffff');
const mixed = new Color();

/** The colour of a block's outline: lighter than the block, so that it reads as a solid even where a face is in the shade. */
export const outline = (color) => `#${mixed.set(color).lerp(WHITE, 0.4).getHexString()}`;

/** Everything about an object that the code is likely to change, to put it back later. */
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
 * The scene in the form `attachLiveCode` takes: the names for the panel's legend, the objects
 * themselves, and how to put them back to rest before and after every run.
 *
 * @param {object} scene
 * @param {import('three').Mesh[]} scene.blocks Filled by the template refs, in the order of `DRUMS`.
 * @param {import('three').Mesh[]} scene.bars Filled by the template refs.
 * @param {import('vue').ShallowRef<import('three').Group | undefined>} scene.sun
 * @param {ReturnType<typeof import('./stores').useKitStore>} scene.kit
 * @returns {import('../shared/livecode').LiveStage}
 */
export function kitStage({ blocks, bars, sun, kit }) {
  let rest = null;
  let painted = null;
  // What `kit.spin` was before the code first set it. The switch is the visitor's: flipped by
  // hand it stays as it is, flipped by the code it goes back when the code is replaced.
  let spinBefore;
  const store = new Proxy(kit, {
    set(target, key, value) {
      if (key === 'spin' && spinBefore === undefined) spinBefore = target.spin;
      target[key] = value;
      return true;
    },
  });
  return {
    names: [
      { name: 'blocks', about: 'four THREE.Mesh, one per drum in the order of DRUMS: scale, position, rotation, material' },
      { name: 'bars', about: 'the 72 bars of the ring, each a THREE.Mesh: scale.y, material.color' },
      { name: 'sun', about: 'the striped disc on the horizon, a THREE.Group: scale, and its children are the stripes' },
      { name: 'kit', about: 'the Pinia store of this page: kit.pads[i].color paints a block and its pad; kit.pads[i].hits, kit.spin' },
      { name: 'DRUMS', about: '[{ note, name, color }] for kick, snare, tom and hat' },
    ],
    // Copies of the lists: what the code takes out of one, or turns round, is still there for the next run.
    values: () => ({ blocks: [...blocks], bars: [...bars], sun: sun.value, kit: store, DRUMS: DRUMS.map((drum) => ({ ...drum })) }),
    reset() {
      if (!rest) {
        // The first call comes before any code has run: the scene is as the template declared it.
        // A block's one child is its outline, which the code reaches as `blocks[i].children[0]`.
        painted = blocks.map((block) => ({ block, edges: block.children[0] }));
        rest = [...blocks, ...blocks.flatMap((block) => block.children), ...bars, ...sun.value.children, sun.value].map(remember);
      }
      if (spinBefore !== undefined) kit.spin = spinBefore;
      spinBefore = undefined;
      kit.restoreColors();
      for (const entry of rest) restore(entry);
      // A block takes its colour from the store, and the visitor may have picked another one
      // since the scene was made: the store says what a block and its outline look like at rest.
      painted.forEach(({ block, edges }, index) => {
        const { color } = kit.pads[index];
        block.material.color.set(color);
        block.material.emissive.set(color);
        edges?.material.color.set(outline(color));
      });
    },
  };
}
