// What the music does to the night walk. Nothing else in this example reacts to a note, a beat
// or the spectrum: the components only build the scene (see stage.js for how its objects get
// here). This text is handed to the code panel, which runs it, and runs it again whenever a
// visitor changes it.
//
// The code is the body of an async function. It can use `player` (the MidiPlayer, as a scope:
// what the code subscribes to is removed again before the next run) and the names that
// `liveStage` in stage.js hands out.

// Lines are kept to 62 characters: that is what the panel shows without scrolling sideways.
export const NIGHT_CODE = `
const [KICK, SNARE, TOM] = DRUMS.map((drum) => drum.note);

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
  // and the crystals follow two bands of it.
  bars.set(player.audio.frequency);
  const wide = 0.3 + player.audio.band(5000, 6000) * 1.7;
  const tall = 0.3 + player.audio.band(2500, 3000) * 1.7;
  for (const crystal of crystals) {
    crystal.scale.set(wide, tall, tall);
  }
});

// All of the above is undone before this code runs again.
// A timer or a listener of your own is not: hand its undoing
// to onCleanup(() => clearInterval(timer)).
`;

// The same line in every preset, so that the landscape stays alive whatever else they do.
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
const SNARE = DRUMS[1].note;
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
// it down: the landscape roughens in 80 ms (attack), settles
// at 60% (sustain) and smooths out when you let go (decay).
// The Kick pad makes the walker grow the same way.
// The song's own notes are each one beat long.
const [KICK, SNARE] = DRUMS.map((drum) => drum.note);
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
const [KICK, SNARE] = DRUMS.map((drum) => drum.note);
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
export const NIGHT_PANEL = {
  title: 'What the music does',
  intro: 'This code moves the scene. Change it: it runs as you type.',
  code: NIGHT_CODE,
  presets: [
    { label: 'Count the bar', code: COUNT_THE_BAR },
    { label: 'Tense before the snare', code: BEFORE_THE_SNARE },
    { label: 'Hold a pad', code: HOLD_A_PAD },
    { label: 'Loop two bars', code: LOOP_TWO_BARS },
  ],
  storageKey: 'react-three-midi:night-walk-code',
};
