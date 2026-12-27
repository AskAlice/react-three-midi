// The library without any framework: one player, one canvas, plain DOM events.
import { createMidiPlayer, initialSnapshot, mirrorPlayer } from 'react-three-midi';
import '../shared/demo.css';
import { attachLiveCode } from '../shared/livecode';
import {
  curtainState,
  DRUMS,
  formatBar,
  formatTime,
  SEEK_STEP,
  seekText,
  song,
  spaceToggles,
  startMusic,
  toggleMusic,
} from '../shared/song';
import { ROLL_PANEL, rollStage } from './reactions';
import { createRoll } from './roll';
import './roll.css';

const DEMO_NAME = 'Drum part of the demo track';

const canvas = document.getElementById('roll');
const info = document.getElementById('info');
const strip = document.getElementById('strip');
const playButton = document.getElementById('play');
const clock = document.getElementById('clock');
const beat = document.getElementById('beat');
const seek = document.getElementById('seek');
const fileInput = document.getElementById('file');
const keyboardButton = document.getElementById('keyboard');
const curtain = document.getElementById('curtain');

const player = createMidiPlayer(song);
// The page advances the player itself, once per frame, between painting the lanes and painting
// the playhead: see the loop below.
player.setAutoUpdate(false);

const stage = createRoll(canvas, { avoid: [strip], below: info });

// ---- What the page knows

// One plain object holds everything the controls show. `mirrorPlayer` keeps it up to date; it is
// what the store bindings of the frameworks are built on, and all a page without one needs.
const midi = initialSnapshot(player);
let name = DEMO_NAME; // of the MIDI file that is loaded
let opened = DEMO_NAME; // what was opened last, for the error message
let own = false; // a visitor's file, not the demo
let described = null; // the timeline the info line describes
let started = false; // the music has played at some point
let starting = true; // the first play() has not settled yet
let seeking = false;
let inputs = midi.inputs;

const setText = (element, text) => {
  if (element.textContent !== text) element.textContent = text;
};
const say = (text) => setText(info, text);
const make = (tag, properties, children = []) => {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
};

function describe(timeline) {
  let notes = 0;
  for (const event of timeline.events) if (event.type === 'noteOn') notes++;
  const parts = [name];
  if (timeline.format !== null) parts.push(`format ${timeline.format}`);
  const tracks = timeline.tracks.length || 1;
  parts.push(`${tracks} ${tracks === 1 ? 'track' : 'tracks'}`);
  parts.push(`${notes} ${notes === 1 ? 'note' : 'notes'}`);
  if (timeline.bpm) parts.push(`${Math.round(timeline.bpm)} bpm`);
  const names = timeline.tracks.map((track) => track.name).filter(Boolean);
  say(parts.join(', ') + (names.length ? `. ${names.slice(0, 8).join(', ')}` : ''));
}

function listening() {
  say(
    midi.inputs.length
      ? `Listening to ${midi.inputs.join(', ')}. Play something.`
      : 'No MIDI device found yet. Plug one in and it is picked up automatically.',
  );
}

// ---- The curtain: what lies over the roll until the music plays

let curtainKey = 'loading '; // what index.html starts with

function renderCurtain() {
  const state = curtainState(midi, { started, starting });
  // What the curtain shows, in a word or two: it is only built again when that changes.
  const detail = state === 'error' ? `${opened} ${midi.error.message}` : state === 'loading' && own ? name : '';
  const key = `${state} ${detail}`;
  if (key === curtainKey) return;
  curtainKey = key;
  // A button that is about to go must not take the keyboard focus with it.
  if (curtain.contains(document.activeElement)) playButton.focus();
  curtain.hidden = state === null;
  curtain.dataset.state = state ?? '';
  curtain.removeAttribute('role');
  if (state === 'error') {
    // Audio that did load must not play on behind the message that the track did not.
    player.pause();
    // The real reason, and a way out: the demo again.
    const retry = make('button', { type: 'button', className: 'key', textContent: own ? 'Back to the demo track' : 'Try again' });
    retry.addEventListener('click', loadDemo);
    curtain.setAttribute('role', 'alert');
    curtain.replaceChildren(
      make('p', { className: 'curtain-title', textContent: own ? `${opened} could not be played` : 'The track could not be loaded' }),
      make('p', { className: 'curtain-detail', textContent: midi.error.message }),
      retry,
    );
  } else if (state === 'loading') {
    curtain.setAttribute('role', 'status');
    curtain.replaceChildren(make('p', { textContent: own ? `Loading ${name}` : 'Loading the track' }));
  } else if (state) {
    const start = make('button', { type: 'button', className: 'start', textContent: 'Start the music' });
    start.addEventListener('click', () => startMusic(player));
    curtain.replaceChildren(start);
    if (state === 'blocked') curtain.append(make('p', { textContent: 'Your browser plays sound only after a click.' }));
  } else {
    curtain.replaceChildren();
  }
}

// ---- The controls, drawn from the snapshot

function render() {
  if (midi.playing) started = true;
  setText(playButton, midi.playing ? 'Pause' : 'Play');
  playButton.classList.toggle('on', midi.playing);

  const time = Math.min(midi.time, midi.duration);
  setText(clock, `${formatTime(time)} / ${formatTime(midi.duration)}`);
  setText(beat, formatBar(midi.bar, midi.beat));
  beat.classList.toggle('down', midi.beat === 1);

  const max = String(Math.max(1, Math.round(midi.duration)));
  if (seek.max !== max) seek.max = max;
  // While the slider is being dragged it shows where the hand is, not where the music was.
  if (!seeking) seek.value = String(time);
  const spoken = seekText(time, midi.duration);
  if (seek.getAttribute('aria-valuetext') !== spoken) seek.setAttribute('aria-valuetext', spoken);

  renderCurtain();

  // Another file: fit the lanes to it, say what it is, and let the code start over with it.
  if (midi.status === 'ready' && player.timeline && player.timeline !== described) {
    described = player.timeline;
    stage.setTimeline(described, own ? undefined : DRUMS);
    describe(described);
    panel.ready.then(() => panel.run());
  }
  if (midi.inputs !== inputs) {
    inputs = midi.inputs;
    if (disconnect) listening();
  }
}

// ---- The roll

// What the roll draws for the notes and the beats is the code in the panel (./reactions.js). The
// panel runs it, and again after every edit.
const panel = attachLiveCode(player, rollStage(stage), ROLL_PANEL);
// The open panel covers part of the canvas: the roll moves over into what is left.
stage.avoid(panel.element);

// One frame: the lanes, then the player (the code in the panel draws from its `onFrame`), then
// the playhead on top. Notes are played at `time + offset`, so that is the time at the playhead.
let frame = requestAnimationFrame(function loop() {
  frame = requestAnimationFrame(loop);
  stage.begin(player.time + player.offset);
  player.update();
  stage.end();
});

const stopMirror = mirrorPlayer(player, (patch) => {
  Object.assign(midi, patch);
  render();
});

// The panel ends where the strip begins, however many rows the strip takes.
const stripSize = new ResizeObserver(() => {
  document.documentElement.style.setProperty('--livecode-bottom', `${strip.offsetHeight + 4}px`);
});
stripSize.observe(strip);

// ---- Transport

playButton.addEventListener('click', () => toggleMusic(player));
seek.step = String(SEEK_STEP);
seek.addEventListener('input', () => {
  seeking = true;
  player.seek(Number(seek.value));
});
seek.addEventListener('change', () => {
  seeking = false;
});
const removeShortcut = spaceToggles(player);

// ---- Files

const isMidi = (file) => /\.(mid|midi|rmi|kar)$/i.test(file.name) || file.type.includes('mid');
const isAudio = (file) => !isMidi(file) && (file.type.startsWith('audio/') || /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i.test(file.name));

// Any MIDI file can replace the built-in part. Without audio the player keeps time itself.
async function open(files) {
  const list = [...files];
  const midiFile = list.find(isMidi);
  const audioFile = list.find(isAudio);
  if (!midiFile && !audioFile) {
    if (list.length) {
      const names = list.map((file) => file.name).join(', ');
      say(`${names}: not a MIDI file. Open a .mid file, on its own or together with the audio that belongs to it.`);
    }
    return;
  }
  player.pause();
  own = true;
  opened = [midiFile, audioFile].filter(Boolean).map((file) => file.name).join(' and ');
  try {
    if (midiFile) {
      name = midiFile.name;
      // The demo's offset and tempo belong to its recording: the new file plays at its own
      // tempo (`bpm: null` drops the override) and on time.
      player.offset = 0;
      await player.load({ midi: midiFile, audio: audioFile ?? null, bpm: null });
    } else {
      await player.load({ audio: audioFile });
      say(`${audioFile.name} now plays under the notes of ${name}.`);
    }
  } catch {
    // The reason is in the player's state, and the curtain shows it.
    return;
  }
  player.seek(0);
  startMusic(player);
}

/** The demo again, from the start: the way out of a file that could not be played. */
function loadDemo() {
  name = opened = DEMO_NAME;
  own = false;
  player.offset = song.offset;
  return player.load({ midi: song.midi, audio: song.audio, bpm: song.bpm }).then(
    () => {
      player.seek(0);
      return startMusic(player);
    },
    () => {}, // as above: the curtain shows why
  );
}

fileInput.addEventListener('change', () => {
  open(fileInput.files);
  // So that choosing the same file again counts as a change.
  fileInput.value = '';
});
const allowDrop = (event) => event.preventDefault();
const drop = (event) => {
  event.preventDefault();
  open(event.dataTransfer.files);
};
window.addEventListener('dragover', allowDrop);
window.addEventListener('drop', drop);

// ---- Notes played by hand

// A connected keyboard, or a press on a lane. What such a note looks like is up to the code in
// the panel; the page makes room for it, and remembers it so that it can be let go of.
const BY_HAND = { type: ['noteOn', 'noteOff'], test: (event) => event.live === true };
const byHand = new Map(); // channel and note -> the noteOn that holds it
player.on(BY_HAND, ({ events }) => {
  for (const event of events) {
    const key = (event.channel << 7) | event.note;
    if (event.type === 'noteOn') {
      byHand.set(key, event);
      stage.show(event.note);
    } else byHand.delete(key);
  }
});

// A press on a lane plays its note for as long as it lasts. The pointer is captured, so the note
// also ends when the press ends somewhere else.
let pressed = null;
const release = () => {
  if (pressed === null) return;
  player.trigger({ type: 'noteOff', note: pressed });
  pressed = null;
};
canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  const note = stage.noteAt(event.offsetY);
  if (note === null) return;
  release();
  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {
    // A pointer that is already gone: pointerup or pointercancel still ends the note.
  }
  pressed = note;
  player.trigger({ type: 'noteOn', note });
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, release);

// Web MIDI: whatever a connected keyboard or pad sends arrives through the same `on()` as the file.
let disconnect = null;
keyboardButton.addEventListener('click', async () => {
  if (disconnect) {
    disconnect();
    disconnect = null;
    // A key that was down when the keyboard went would never come up again.
    for (const event of byHand.values()) player.trigger({ type: 'noteOff', note: event.note, channel: event.channel });
    setText(keyboardButton, 'Connect a keyboard');
    if (described) describe(described);
    return;
  }
  // The browser may be asking for permission: one question at a time.
  keyboardButton.disabled = true;
  try {
    disconnect = await player.connectInput();
    setText(keyboardButton, 'Disconnect the keyboard');
    listening();
  } catch (error) {
    say(`No keyboard could be connected. ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    keyboardButton.disabled = false;
  }
});

// ---- Go

render();
startMusic(player).then(() => {
  starting = false;
  render();
});

// On a hot reload the old page is taken down whole: the panel first, then what it drew on, then the player.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    panel.dispose();
    cancelAnimationFrame(frame);
    stopMirror();
    stripSize.disconnect();
    stage.dispose();
    removeShortcut();
    window.removeEventListener('dragover', allowDrop);
    window.removeEventListener('drop', drop);
    player.dispose();
  });
}
