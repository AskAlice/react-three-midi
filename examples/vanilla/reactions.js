// What the piano roll draws for the beats and the notes. Nothing else in this example draws
// them: this text is handed to the code panel, which runs it, and runs it again whenever a
// visitor changes it. The page itself only paints the lanes before and the playhead after.
//
// The code is the body of an async function. It can use `player` (the MidiPlayer, as a scope:
// what the code subscribes to is removed again before the next run) and what `rollStage` hands out.
import { noteName } from 'react-three-midi';
import { formatTime } from '../shared/song';

// Lines are kept to 62 characters: that is what the panel shows without scrolling sideways.
export const ROLL_CODE = `
// On every frame the page paints the lanes, then this runs,
// then the page paints the playhead. roll.now is the time at
// the playhead and roll.x(ms) where a time is on screen.
const held = new Map(); // notes played by hand: see below

player.onFrame(() => {
  const from = roll.now - roll.behind;
  const to = roll.now + roll.ahead;

  // A line on every beat and a number on every bar, from the
  // tempo map: they are there from the first second.
  const tempo = player.tempo;
  if (tempo) {
    const first = Math.ceil(tempo.beatIndexAt(from));
    const last = Math.floor(tempo.beatIndexAt(to));
    for (let i = Math.max(0, first); i <= last; i++) {
      const beat = tempo.beatAt(i);
      roll.line(beat.time, beat.downbeat ? 0.55 : 0.2);
      if (beat.downbeat) roll.label(beat.time, beat.bar);
    }
  }

  // A note played by hand lights its whole lane.
  for (const [note, velocity] of held) {
    roll.lane(note, '#ffd23f', 0.25 + velocity / 212);
  }

  // The notes in view. eventsBetween() finds them by binary
  // search; reaching back by the longest note also finds one
  // that began off screen.
  const early = from - roll.longest;
  const notes = player.eventsBetween(early, to, 'noteOn');
  let inView = 0;
  for (const note of notes) {
    const end = note.time + (note.duration ?? 120);
    if (end < from) continue;
    inView++;
    // White while it sounds; before and after, louder notes
    // are more solid.
    const sounding = note.time <= roll.now && roll.now < end;
    const alpha = 0.35 + note.velocity / 254;
    if (sounding) roll.block(note, '#ffffff');
    else roll.block(note, roll.color(note), alpha);
  }

  // Nothing in sight? upcoming() looks further ahead: the
  // drums of the demo only come in at 0:22.
  if (inView === 0) {
    const next = player.upcoming(60000, 'noteOn')[0];
    if (next) {
      roll.say(\`Next note in \${formatTime(next.delay)}\`);
    }
  }
});

// A connected keyboard, and a click on a lane, arrive through
// the same on() as the notes of the file, marked \`live\`.
const BY_HAND = {
  type: ['noteOn', 'noteOff'],
  test: (event) => event.live,
};
player.on(BY_HAND, ({ events }) => {
  for (const event of events) {
    if (event.type === 'noteOff') held.delete(event.note);
    else held.set(event.note, event.velocity);
  }
});

// All of the above is undone before this code runs again.
// A timer or a listener of your own is not: hand its undoing
// to onCleanup(() => clearInterval(timer)).
`;

// The same grid and notes in every preset, so that the roll stays a roll whatever is added to it.
const GRID_AND_NOTES = `
  // The grid and the notes, as in the code you started with.
  const from = roll.now - roll.behind;
  const to = roll.now + roll.ahead;
  const tempo = player.tempo;
  if (tempo) {
    const first = Math.ceil(tempo.beatIndexAt(from));
    const last = Math.floor(tempo.beatIndexAt(to));
    for (let i = Math.max(0, first); i <= last; i++) {
      const beat = tempo.beatAt(i);
      roll.line(beat.time, beat.downbeat ? 0.55 : 0.2);
      if (beat.downbeat) roll.label(beat.time, beat.bar);
    }
  }
  const early = from - roll.longest;
  const notes = player.eventsBetween(early, to, 'noteOn');
  for (const note of notes) {
    const end = note.time + (note.duration ?? 120);
    const sounding = note.time <= roll.now && roll.now < end;
    if (sounding) roll.block(note, '#ffffff');
    else roll.block(note, roll.color(note), 0.7);
  }`;

const PULSE_ON_THE_BEAT = `
// player.onBeat() calls back on every beat, with its place in
// the bar. Here each beat throws a bar of light out of the
// playhead, and the first beat of a bar throws the longest.
let pulse = 0;
player.onBeat((beat) => {
  pulse = beat.downbeat ? 1 : 0.5;
});

player.onFrame(({ dt }) => {
  pulse *= Math.exp(-dt / 220);
  // roll.context is the canvas itself, for anything the
  // helpers of the roll do not cover.
  const { context } = roll;
  const height = roll.bottom - roll.top;
  context.globalAlpha = pulse * 0.5;
  context.fillStyle = '#ffd23f';
  const x = roll.x(roll.now);
  context.fillRect(x, roll.top, pulse * 160, height);
  context.globalAlpha = 1;
${GRID_AND_NOTES}
});
`;

const SEE_IT_COMING = `
// player.upcoming(ms, filter) lists what is about to be
// played, nearest first, each with the milliseconds left
// until it sounds. Here a lane warms up before its note.
// (The demo's drums come in at 0:22: drag the slider there.)
const AHEAD = 500;

player.onFrame(() => {
  for (const next of player.upcoming(AHEAD, 'noteOn')) {
    // 0 while the note is far away, 1 on the hit
    const near = 1 - next.delay / AHEAD;
    const color = roll.color(next.event);
    roll.lane(next.event.note, color, near * near * 0.5);
  }
${GRID_AND_NOTES}
});
`;

const GLOW_WHILE_HELD = `
// An envelope with \`hold\` stays up for as long as its note
// is held, and only then falls. Here every lane has one: it
// rises in 60 ms (attack), settles at 70% (sustain) and
// fades over 600 ms once the note is let go (decay). Click a
// lane and keep the button down, or play a keyboard.
const SHAPE = {
  hold: true,
  attack: 60,
  sustain: 0.7,
  decay: 600,
};
const glows = new Map();
for (let note = roll.low; note <= roll.high; note++) {
  glows.set(note, player.envelope(note, SHAPE));
}

player.onFrame(() => {
  for (const [note, glow] of glows) {
    roll.lane(note, '#ffd23f', glow.current * 0.6);
  }
${GRID_AND_NOTES}
});
`;

const LOOP_TWO_BARS = `
// Loop two bars while you work on the code: bars 17 and 18,
// where the demo's drums come in. player.timeAt(bar) is the
// time at which a bar starts. Nothing here needs undoing:
// the loop is lifted when this code is replaced.
const loopStart = player.timeAt(17);
const loopEnd = player.timeAt(19);
player.setLoopRegion(loopStart, loopEnd);
player.loop = true;
const before = player.time < loopStart;
const after = player.time >= loopEnd;
if (before || after) player.seek(loopStart);

player.onFrame(() => {
  // The two ends of the loop, in amber.
  roll.line(loopStart, 1, '#ffd23f');
  roll.line(loopEnd, 1, '#ffd23f');
${GRID_AND_NOTES}
});
`;

/** Other versions the panel offers, each built around one feature of the player. */
export const ROLL_PRESETS = [
  { label: 'Pulse on the beat', code: PULSE_ON_THE_BEAT },
  { label: 'See it coming', code: SEE_IT_COMING },
  { label: 'Glow while held', code: GLOW_WHILE_HELD },
  { label: 'Loop two bars', code: LOOP_TWO_BARS },
];

/** The options of the code panel: everything but the player and the canvas. */
export const ROLL_PANEL = {
  title: 'What the roll draws',
  // One line: the room in the panel is the code's.
  intro: 'This code draws the notes. Change it: it runs as you type.',
  code: ROLL_CODE,
  presets: ROLL_PRESETS,
  storageKey: 'react-three-midi:roll-code',
};

/**
 * What the code can see of what `createRoll` made, in the form `attachLiveCode` takes. Little
 * needs putting back between runs: the page clears the canvas on every frame, which leaves the
 * zoom and the range of lanes, should the code have changed them.
 *
 * @param {ReturnType<typeof import('./roll').createRoll>} stage
 * @returns {import('../shared/livecode').LiveStage}
 */
export function rollStage({ roll, reset }) {
  return {
    names: [
      {
        name: 'roll',
        about:
          'the canvas. now is the time at the playhead; x(ms) and y(note) say where things are; ' +
          'line(ms, strength, color), label(ms, text), block(note, color, alpha), lane(number, color, alpha) and say(text) draw; ' +
          'color(note) is the colour of its track; context is the 2D context. ' +
          'ahead and behind are the milliseconds in view on either side of the playhead: set them to zoom. ' +
          'Also: longest, low, high, left, right, top, bottom, row, scale',
      },
      { name: 'formatTime', about: 'formatTime(17300) is "0:17"' },
      { name: 'noteName', about: 'noteName(36) is "C2"' },
    ],
    values: () => ({ roll, formatTime, noteName }),
    reset,
  };
}
