// The library without any framework: one player, one canvas, plain DOM events.
import { createMidiPlayer, noteName } from 'react-three-midi';
import '../shared/demo.css';
import { formatTime, song } from '../shared/song';
import './roll.css';

const player = createMidiPlayer(song);

const canvas = document.getElementById('roll');
const context = canvas.getContext('2d');
const info = document.getElementById('info');
const playButton = document.getElementById('play');
const clock = document.getElementById('clock');
const seek = document.getElementById('seek');
const keyboardButton = document.getElementById('keyboard');

const AHEAD = 4000; // milliseconds of music visible to the right of the playhead
const BEHIND = 1200;
const PLAYHEAD = BEHIND / (AHEAD + BEHIND);
const TRACK_COLORS = ['#ff69b4', '#ffd23f', '#3ee6d0', '#9d7bff', '#ff8a5c', '#7be0ff'];

let notes = []; // noteOn events with a duration, sorted by time
let low = 36;
let high = 84;
const live = new Map(); // note number -> velocity, for notes played by hand
let described = null; // the timeline the info line currently describes
let currentName = 'Drum part of the demo track';
let seeking = false;

function describe(timeline, name) {
  notes = timeline.events.filter((event) => event.type === 'noteOn');
  low = Math.min(...notes.map((event) => event.note), 127);
  high = Math.max(...notes.map((event) => event.note), 0);
  if (low > high) [low, high] = [48, 72];
  low = Math.max(0, low - 2);
  high = Math.min(127, high + 2);

  const parts = [name];
  if (timeline.format !== null) parts.push(`format ${timeline.format}`);
  parts.push(`${timeline.tracks.length || 1} ${timeline.tracks.length === 1 ? 'track' : 'tracks'}`);
  parts.push(`${notes.length} notes`);
  if (timeline.bpm) parts.push(`${Math.round(timeline.bpm)} bpm`);
  const names = timeline.tracks.map((track) => track.name).filter(Boolean);
  info.textContent = parts.join(', ') + (names.length ? `. ${names.slice(0, 8).join(', ')}` : '');
}

function resize() {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(canvas.clientWidth * ratio);
  canvas.height = Math.round(canvas.clientHeight * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
}
window.addEventListener('resize', resize);
resize();

/** Index of the first note that starts at or after `time`. */
function firstNoteFrom(time) {
  let from = 0;
  let to = notes.length;
  while (from < to) {
    const middle = (from + to) >>> 1;
    if (notes[middle].time < time) from = middle + 1;
    else to = middle;
  }
  return from;
}

function draw({ time }) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight - 84; // leave room for the control strip
  const rows = high - low + 1;
  const rowHeight = height / rows;
  const pxPerMs = width / (AHEAD + BEHIND);
  const playheadX = width * PLAYHEAD;
  const xOf = (ms) => playheadX + (ms - time) * pxPerMs;
  const yOf = (note) => (high - note) * rowHeight;

  context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);

  // Lanes: the black keys are a shade darker, every C is labelled.
  context.font = '12px Bahnschrift, "DIN Alternate", sans-serif';
  context.textBaseline = 'middle';
  for (let note = low; note <= high; note++) {
    const black = [1, 3, 6, 8, 10].includes(note % 12);
    context.fillStyle = black ? 'rgba(10, 0, 20, 0.55)' : 'rgba(48, 0, 93, 0.35)';
    context.fillRect(0, yOf(note), width, rowHeight - 1);
    if (note % 12 === 0 && rowHeight >= 7) {
      context.fillStyle = '#a892c4';
      context.fillText(noteName(note), 6, yOf(note) + rowHeight / 2);
    }
  }

  // Notes in view. A long note that began before the window is found by starting a little early.
  const windowStart = time - BEHIND;
  for (let index = firstNoteFrom(windowStart - 20000); index < notes.length; index++) {
    const note = notes[index];
    if (note.time > time + AHEAD) break;
    const length = note.duration ?? 120;
    if (note.time + length < windowStart) continue;
    const sounding = note.time <= time && time < note.time + length;
    context.globalAlpha = sounding ? 1 : 0.35 + (0.5 * (note.velocity ?? 100)) / 127;
    context.fillStyle = sounding ? '#ffffff' : TRACK_COLORS[(note.track ?? note.channel ?? 0) % TRACK_COLORS.length];
    context.fillRect(xOf(note.time), yOf(note.note) + 1, Math.max(3, length * pxPerMs - 1), Math.max(2, rowHeight - 3));
  }
  context.globalAlpha = 1;

  // Notes played by hand light up their whole lane.
  for (const [note, velocity] of live) {
    if (note < low || note > high) continue;
    context.fillStyle = `rgba(255, 210, 63, ${0.25 + (0.6 * velocity) / 127})`;
    context.fillRect(0, yOf(note), width, rowHeight - 1);
  }

  context.fillStyle = '#ffd23f';
  context.fillRect(playheadX - 1, 0, 2, height);

  if (!seeking) {
    seek.value = String(Math.min(time, player.duration));
    clock.textContent = `${formatTime(time)} / ${formatTime(player.duration)}`;
  }
}

// One subscription redraws the roll every frame; two more follow live notes.
player.onFrame(draw);
player.on((event) => event.live === true && (event.type === 'noteOn' || event.type === 'noteOff'), ({ events }) => {
  for (const event of events) {
    if (event.type === 'noteOn') {
      live.set(event.note, event.velocity);
      // Grow the visible range so the played note is on screen.
      low = Math.min(low, event.note);
      high = Math.max(high, event.note);
    } else live.delete(event.note);
  }
});

// Player state drives the controls.
player.subscribe((state) => {
  playButton.textContent = state.playing ? 'Pause' : 'Play';
  playButton.setAttribute('aria-pressed', String(state.playing));
  seek.max = String(Math.max(1, Math.round(state.duration)));
  if (state.error) info.textContent = `That file could not be read. ${state.error.message}`;
  else if (state.status === 'ready' && player.timeline && player.timeline !== described) {
    described = player.timeline;
    describe(player.timeline, currentName);
  }
});

playButton.addEventListener('click', () => player.toggle());
seek.addEventListener('input', () => {
  seeking = true;
  player.seek(Number(seek.value));
});
seek.addEventListener('change', () => {
  seeking = false;
});
window.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || event.target.closest('button, input')) return;
  event.preventDefault();
  player.toggle();
});

// Any MIDI file can replace the built-in part. Without audio the player keeps time itself.
async function open(files) {
  const list = [...files];
  const midi = list.find((file) => /\.(mid|midi|rmi|kar)$/i.test(file.name) || file.type.includes('midi'));
  const audio = list.find((file) => file.type.startsWith('audio/') && file !== midi);
  if (!midi && !audio) {
    info.textContent = 'Drop a MIDI file (.mid), optionally together with the audio that belongs to it.';
    return;
  }
  player.pause();
  if (midi) currentName = midi.name;
  try {
    // `bpm: null` drops the demo track's tempo override, so the new file plays at its own tempo.
    await player.load(midi ? { midi, audio: audio ?? null, bpm: null } : { audio });
    player.seek(0);
    await player.play();
  } catch {
    // The reason is in player state and already on screen.
  }
}
document.getElementById('file').addEventListener('change', (event) => open(event.target.files));
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => {
  event.preventDefault();
  open(event.dataTransfer.files);
});

// Web MIDI: whatever a connected keyboard or pad sends arrives through the same `on()` as the file.
let disconnect = null;
keyboardButton.addEventListener('click', async () => {
  if (disconnect) {
    disconnect();
    disconnect = null;
    live.clear();
    keyboardButton.textContent = 'Connect a keyboard';
    return;
  }
  try {
    disconnect = await player.connectInput();
    const names = player.getState().inputs;
    keyboardButton.textContent = 'Disconnect the keyboard';
    info.textContent = names.length
      ? `Listening to ${names.join(', ')}. Play something.`
      : 'No MIDI device found yet. Plug one in and it is picked up automatically.';
  } catch (error) {
    info.textContent = `MIDI input is not available here. ${error.message}`;
  }
});

if (import.meta.hot) import.meta.hot.dispose(() => player.dispose());
