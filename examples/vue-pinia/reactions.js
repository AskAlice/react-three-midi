// What the music does to the scene. Nothing in KitScene.vue moves a block, a bar or the sun: that
// is the work of the code in the page's code panel, which runs it, and runs it again whenever a
// visitor changes it.
//
// The scene hands its objects out under the same names as the plain three.js scene of the Svelte,
// Solid and Angular examples, so this page starts from the very same code: `KIT_CODE` in
// ../shared/kitReactions.js. On top of those names it hands out `kit`, the page's Pinia store,
// and one of the versions offered in the panel is this page's own, written around that store.
import { KIT_PANEL, KIT_PRESETS } from '../shared/kitReactions';

// The code is the body of an async function. Lines are kept to 62 characters: that is what the
// panel shows without scrolling sideways.
const PAINT_WITH_THE_BEAT = `
// The colours of the blocks live in a Pinia store: the scene
// reads them, the colour boxes in the strip write them, and
// so can this code. \`kit\` is that store.
// player.onBeat() calls back on every beat, with its place
// in the bar. Each beat lights the next block, and each new
// bar moves the colours one block along.
const colors = kit.pads.map((pad) => pad.color);
const glow = blocks.map(() => 0);
player.onBeat((beat) => {
  glow[(beat.beat - 1) % blocks.length] = 1;
  if (!beat.downbeat) return;
  // By the bar number: a bar looks the same every time.
  kit.pads.forEach((pad, i) => {
    pad.color = colors[(i + beat.bar) % colors.length];
  });
});

player.onFrame(({ dt }) => {
  for (let i = 0; i < blocks.length; i++) {
    glow[i] *= Math.exp(-dt / 160);
    blocks[i].scale.y = 1 + glow[i];
    blocks[i].material.emissiveIntensity = 0.05 + glow[i];
  }

  // The ring, as before: the spectrum of the audio.
  const spectrum = player.audio.frequency;
  const half = bars.length / 2;
  for (let i = 0; i < bars.length; i++) {
    const bin = i < half ? i : bars.length - 1 - i;
    const level = spectrum[2 + bin * 4] / 255;
    bars[i].scale.y = 0.05 + level * level * 4;
  }
});
`;

/** The options of this page's panel: the shared code, with this page's version of the beat preset. */
export const PANEL = {
  ...KIT_PANEL,
  presets: [
    { label: 'Paint with the beat', code: PAINT_WITH_THE_BEAT },
    // The shared beat preset makes way for the one above, which is built on the same `onBeat`.
    ...KIT_PRESETS.filter((preset) => preset.label !== 'Count the beat'),
  ],
  // A key of its own: an edit that uses `kit` would not run in the examples that have no such store.
  storageKey: 'react-three-midi:vue-pinia-code',
};
