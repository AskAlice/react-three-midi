// What the music does to the night walk. Nothing else on the page reacts to a note, a beat or
// the spectrum: scenes/night-walk.ts only builds the scene and walks her down the road. This
// text is handed to the code panel, which runs it, and runs it again whenever a visitor
// changes it.
//
// The code is the body of an async function. It can use `player` (the MidiPlayer of the page's
// <midi-player>, as a scope: what the code subscribes to is removed again before the next run)
// and what `nightStage` hands out.
import type { Pad } from '@askalice/midi-library';
import type { LiveCodeOptions, LiveStage } from '../../examples/shared/livecode.js';
import { scatter, type NightWalk } from './scenes/night-walk';

// Lines are kept to 62 characters: that is what the panel shows without scrolling sideways.
const NIGHT_CODE = `
const [KICK, SNARE, TOM] = pads.map((pad) => pad.note);

// Each drum recolours a part of the walker. The hue comes
// from where in the song the note is, so seeking back shows
// the same colours again.
player.on(KICK, ({ event }) => {
  setHue(materials.body_mat, 45 - event.time / 10);
});
player.on(TOM, ({ event }) => {
  setHue(materials.hair_outer_mat, 90 - event.time / 10);
  setHue(materials.hair_inner_mat, 120 - event.time / 10);
});

// The snare recolours the dress and throws the landscape
// into a new shape, rougher for a moment: an envelope that
// rises in 40 ms and falls back in 600.
const swell = { attack: 40, decay: 600 };
const rough = player.envelope(SNARE, swell);
player.on(SNARE, ({ event }) => {
  const t = event.time;
  setHue(materials.cloth_mat, t / 10);
  terrain.seed.set(scatter(t), scatter(t + 1));
});

// The drums come in at 0:22, but the beat is there from the
// start: the stars swell on it, most on the first of a bar.
let pulse = 0;
player.onBeat((beat) => {
  pulse = beat.downbeat ? 1 : 0.5;
});

// Runs on every frame, right before it is drawn.
player.onFrame(({ dt }) => {
  pulse *= Math.exp(-dt / 150);
  stars.scale.setScalar(1 + pulse * 0.05);
  terrain.roughness = 1.3 + rough.current * 0.4;

  // The bars on the landscape are the spectrum of the audio,
  // and each crystal follows a band of its own, low to high.
  const spectrum = player.audio.frequency;
  bars.set(spectrum);
  for (let i = 0; i < crystals.length; i++) {
    const level = spectrum[96 + i * 24] / 255;
    const wide = 0.2 + level;
    crystals[i].scale.set(wide, 0.2 + level * 1.6, wide);
  }
});

// All of the above is undone before this code runs again.
// A timer or a listener of your own is not: hand its undoing
// to onCleanup(() => clearInterval(timer)).
`;

// The same lines in every preset, so that the landscape stays alive whatever else they do.
const SPECTRUM = `  // As before: the spectrum stands on the landscape.
  bars.set(player.audio.frequency);`;

const COUNT_THE_BAR = `
// player.onBeat() calls back on every beat, with its place
// in the bar. Here the dress counts it, a colour for each
// beat, and every first beat picks a new landscape: it works
// from the first second, long before the drums come in.
player.onBeat((beat) => {
  setHue(materials.cloth_mat, 330 - (beat.beat - 1) * 30);
  if (beat.downbeat) {
    terrain.seed.set(scatter(beat.bar), beat.bar);
  }
});

player.onFrame(() => {
${SPECTRUM}
});
`;

const BEFORE_THE_SNARE = `
// player.upcoming(ms, filter) lists the notes that are about
// to be played, nearest first, each with the milliseconds
// left until it sounds. Here the landscape tenses before a
// snare and snaps into a new shape on the hit.
// (The drums come in at 0:22: drag the slider there.)
const SNARE = pads[1].note;
const AHEAD = 400;

player.on(SNARE, ({ event }) => {
  const t = event.time;
  terrain.seed.set(scatter(t), scatter(t + 1));
});

player.onFrame(() => {
  const next = player.upcoming(AHEAD, SNARE)[0];
  // 0 while the snare is far away, 1 on the hit
  const near = next ? 1 - next.delay / AHEAD : 0;
  terrain.roughness = 1.3 + near * near * 0.4;
  stars.scale.setScalar(1 - near * near * 0.05);
${SPECTRUM}
});
`;

const HOLD_A_PAD = `
// An envelope with \`hold\` stays up for as long as its note
// is held, and only then falls. Press the Snare pad and keep
// it down, with the pointer or with Space: the landscape
// roughens in 80 ms (attack), settles at 60% (sustain) and
// smooths out when you let go (decay).
// The Kick pad makes the walker grow the same way.
// The song's own notes are each one beat long.
const [KICK, SNARE] = pads.map((pad) => pad.note);
const shape = {
  hold: true,
  attack: 80,
  sustain: 0.6,
  decay: 500,
};
const kick = player.envelope(KICK, shape);
const snare = player.envelope(SNARE, shape);

player.onFrame(() => {
  terrain.roughness = 1.3 + snare.current * 0.5;
  walker.scale.setScalar(1 + kick.current * 0.2);
${SPECTRUM}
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

// A short version of the code you started with. Change it
// and hear the same two bars again.
const [KICK, SNARE] = pads.map((pad) => pad.note);
player.on(KICK, ({ event }) => {
  setHue(materials.body_mat, 45 - event.time / 10);
});
const swell = { attack: 40, decay: 600 };
const rough = player.envelope(SNARE, swell);
player.on(SNARE, ({ event }) => {
  const t = event.time;
  setHue(materials.cloth_mat, t / 10);
  terrain.seed.set(scatter(t), scatter(t + 1));
});

player.onFrame(() => {
  terrain.roughness = 1.3 + rough.current * 0.4;
${SPECTRUM}
});
`;

/** The options of the panel: the code above, and other versions that each show one feature of the player. */
export const NIGHT_PANEL: Omit<LiveCodeOptions, 'names' | 'start'> = {
  title: 'What the music does',
  // One line: the room in the panel is the code's.
  intro: 'This code moves the scene. Change it: it runs as you type.',
  code: NIGHT_CODE,
  presets: [
    { label: 'Count the bar', code: COUNT_THE_BAR },
    { label: 'Tense before the snare', code: BEFORE_THE_SNARE },
    { label: 'Hold a pad', code: HOLD_A_PAD },
    { label: 'Loop two bars', code: LOOP_TWO_BARS },
  ],
  storageKey: 'midi-library:night-walk-code',
};

/**
 * What the code can see of the scene, in the form `attachLiveCode` takes: the names for the
 * panel's legend, the objects themselves, and how to put them back to rest before and after
 * every run. Call it once the scene is `ready`: the materials and the crystals come with the models.
 */
export function nightStage(scene: NightWalk, pads: Pad[]): LiveStage {
  return {
    names: [
      { name: 'materials', about: "the walker's THREE materials: cloth_mat (the dress), body_mat, hair_outer_mat, hair_inner_mat..." },
      { name: 'setHue', about: 'setHue(material, degrees): a fully saturated colour. It glides there for visitors who want less motion' },
      { name: 'terrain', about: 'the landscape: terrain.seed (a THREE.Vector2: which landscape it is), terrain.roughness (1.3 at rest)' },
      { name: 'scatter', about: 'scatter(number): a number from 0 to 1000 that looks random and is the same for the same input' },
      { name: 'bars', about: 'Uint8Array(1024), 0 to 255: the heights of the bars that stand on the landscape' },
      { name: 'crystals', about: 'the eight crystals along the road, each a THREE.Group: scale, rotation, position' },
      { name: 'stars', about: 'the star field around the walker, a THREE.Points: scale, rotation' },
      { name: 'walker', about: 'the walker, a THREE.Group: scale, rotation' },
      { name: 'camera', about: 'the THREE.PerspectiveCamera: zoom or fov, then camera.updateProjectionMatrix()' },
      { name: 'pads', about: '[{ name, note, color }]: the pads of the <midi-pads> element, kick, snare, tom and hat' },
    ],
    // Copies of the lists: what the code takes out of one is still there for the next run.
    values: () => ({
      materials: { ...scene.materials },
      setHue: scene.setHue,
      terrain: scene.terrain,
      scatter,
      bars: scene.bars,
      crystals: [...scene.crystals],
      stars: scene.stars,
      walker: scene.walker,
      camera: scene.camera,
      pads: pads.map((pad) => ({ ...pad })),
    }),
    reset: () => scene.reset(),
  };
}
