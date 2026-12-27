// What the music does to the blocks, the ring and the sun of kitScene.js. Nothing else in the
// Vue, Svelte, Solid and Angular examples moves the scene: this text is handed to the code panel,
// which runs it, and runs it again whenever a visitor changes it.
//
// The code is the body of an async function. It can use `player` (the MidiPlayer, as a scope:
// what the code subscribes to is removed again before the next run) and what `kitStage` hands out.
import { DRUMS } from './song';

// Lines are kept to 62 characters: that is what the panel shows without scrolling sideways.
export const KIT_CODE = `
// One envelope per drum: a number that jumps up when the
// drum is hit and falls back to 0 in 320 ms.
const hits = DRUMS.map((drum) =>
  player.envelope(drum.note, { decay: 320 }),
);

// The drums come in at 0:22, but the beat is there from the
// start: the sun swells on every beat, most on the first.
let pulse = 0;
player.onBeat((beat) => {
  pulse = beat.downbeat ? 1 : 0.5;
});

// Runs on every frame, right before the page draws.
player.onFrame(({ dt }) => {
  pulse *= Math.exp(-dt / 150);
  sun.scale.setScalar(1 + pulse * 0.1);

  // A hit makes its block tall and bright. The pads below
  // play the same notes.
  for (let i = 0; i < blocks.length; i++) {
    const hit = hits[i].current;
    blocks[i].scale.y = 1 + hit * 1.8;
    blocks[i].material.emissiveIntensity = 0.05 + hit * 0.9;
  }

  // The ring is the spectrum of the audio, mirrored so that
  // it closes without a seam.
  const spectrum = player.audio.frequency;
  const half = bars.length / 2;
  for (let i = 0; i < bars.length; i++) {
    const bin = i < half ? i : bars.length - 1 - i;
    const level = spectrum[2 + bin * 4] / 255;
    bars[i].scale.y = 0.05 + level * level * 4;
  }
});

// All of the above is undone before this code runs again.
// A timer or a listener of your own is not: hand its undoing
// to onCleanup(() => clearInterval(timer)).
`;

// The same ring in every preset, so that something moves whatever the blocks are doing.
const RING = `
  // The ring, as before: the spectrum of the audio.
  const spectrum = player.audio.frequency;
  const half = bars.length / 2;
  for (let i = 0; i < bars.length; i++) {
    const bin = i < half ? i : bars.length - 1 - i;
    const level = spectrum[2 + bin * 4] / 255;
    bars[i].scale.y = 0.05 + level * level * 4;
  }`;

const COUNT_THE_BEAT = `
// player.onBeat() calls back on every beat, with its place
// in the bar. Here the blocks count it: one, two, three,
// four, and the one counts loudest.
const glow = blocks.map(() => 0);
player.onBeat((beat) => {
  const block = (beat.beat - 1) % blocks.length;
  glow[block] = beat.downbeat ? 1 : 0.6;
});

player.onFrame(({ dt }) => {
  for (let i = 0; i < blocks.length; i++) {
    glow[i] *= Math.exp(-dt / 160);
    blocks[i].scale.y = 1 + glow[i];
    blocks[i].material.emissiveIntensity = 0.05 + glow[i];
  }
${RING}
});
`;

const BEFORE_THE_HIT = `
// player.upcoming(ms, filter) lists the notes that are about
// to be played, nearest first, each with the milliseconds
// left until it sounds. Here a block ducks before it jumps.
// (The drums come in at 0:22: drag the slider there.)
const AHEAD = 200;
const hits = DRUMS.map((drum) =>
  player.envelope(drum.note, { decay: 320 }),
);

player.onFrame(() => {
  for (let i = 0; i < blocks.length; i++) {
    const next = player.upcoming(AHEAD, DRUMS[i].note)[0];
    // 0 while the note is far away, 1 on the hit
    const duck = next ? 1 - next.delay / AHEAD : 0;
    const hit = hits[i].current;
    blocks[i].scale.y = 1 - duck * 0.45 + hit * 1.8;
    blocks[i].scale.x = 1 + duck * 0.3;
    blocks[i].material.emissiveIntensity = 0.05 + hit * 0.9;
  }
${RING}
});
`;

const HOLD_A_PAD = `
// An envelope with \`hold\` stays up for as long as its note
// is held, and only then falls. Press a pad and keep it
// down: the block rises in 80 ms (attack), settles at 60%
// (sustain) and comes down when you let go (decay).
// The song's own notes are each one beat long.
const held = DRUMS.map((drum) =>
  player.envelope(drum.note, {
    hold: true,
    attack: 80,
    sustain: 0.6,
    decay: 500,
  }),
);

player.onFrame(() => {
  for (let i = 0; i < blocks.length; i++) {
    const level = held[i].current;
    blocks[i].scale.y = 1 + level * 2.2;
    blocks[i].material.emissiveIntensity = 0.05 + level * 0.9;
  }
${RING}
});
`;

const LOOP_TWO_BARS = `
// Loop two bars while you work on the code: bars 17 and 18,
// where the drums come in. player.timeAt(bar) is the time at
// which a bar starts. Nothing here needs undoing: the loop
// is lifted when this code is replaced.
const from = player.timeAt(17);
const to = player.timeAt(19);
player.setLoopRegion(from, to);
player.loop = true;
const outside = player.time < from || player.time >= to;
if (outside) player.seek(from);

// Below is the code you started with. Change it and hear
// the same two bars again.
const hits = DRUMS.map((drum) =>
  player.envelope(drum.note, { decay: 320 }),
);
let pulse = 0;
player.onBeat((beat) => {
  pulse = beat.downbeat ? 1 : 0.5;
});

player.onFrame(({ dt }) => {
  pulse *= Math.exp(-dt / 150);
  sun.scale.setScalar(1 + pulse * 0.1);
  for (let i = 0; i < blocks.length; i++) {
    const hit = hits[i].current;
    blocks[i].scale.y = 1 + hit * 1.8;
    blocks[i].material.emissiveIntensity = 0.05 + hit * 0.9;
  }
${RING}
});
`;

/** Other versions the panel offers, each built around one feature of the player. */
export const KIT_PRESETS = [
  { label: 'Count the beat', code: COUNT_THE_BEAT },
  { label: 'Duck before the hit', code: BEFORE_THE_HIT },
  { label: 'Hold a pad', code: HOLD_A_PAD },
  { label: 'Loop two bars', code: LOOP_TWO_BARS },
];

/** The options of the panel that the three examples share; each example adds nothing but its player and its scene. */
export const KIT_PANEL = {
  title: 'What the music does',
  // One line: the room in the panel is the code's.
  intro: 'This code moves the scene. Change it: it runs as you type.',
  code: KIT_CODE,
  presets: KIT_PRESETS,
  // The same key in the three examples: they run the same code, so an edit made in one is there in the others.
  storageKey: 'react-three-midi:kit-code',
};

/**
 * What the code can see of a scene made by `createKitScene`, in the form `attachLiveCode` takes:
 * the names for the panel's legend, the objects themselves, and how to put them back to rest
 * before and after every run.
 *
 * @param {import('./kitScene').KitScene} scene
 * @returns {import('./livecode').LiveStage}
 */
export function kitStage(scene) {
  return {
    names: [
      { name: 'blocks', about: 'four THREE.Mesh, one per drum in the order of DRUMS: scale, position, rotation, material' },
      { name: 'bars', about: 'the 72 bars of the ring, each a THREE.Mesh: scale.y, material.color' },
      { name: 'sun', about: 'the striped disc on the horizon, a THREE.Group: scale, and its children are the stripes' },
      { name: 'DRUMS', about: '[{ note, name, color }] for kick, snare, tom and hat' },
    ],
    // Copies of the lists: what the code takes out of one, or turns round, is still there for the next run.
    values: () => ({ blocks: [...scene.blocks], bars: [...scene.bars], sun: scene.sun, DRUMS: DRUMS.map((drum) => ({ ...drum })) }),
    reset: scene.reset,
  };
}
