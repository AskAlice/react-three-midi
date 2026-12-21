// The landing page draws the whole drum part with the same parser the demos use.
import { loadMidi } from 'react-three-midi';
import { DRUMS, formatTime, song } from './song';

const canvas = document.getElementById('part');
const caption = document.getElementById('part-caption');
const LANE_COLORS = ['#ff69b4', '#ffd23f', '#3ee6d0', '#9d7bff'];

function draw(timeline) {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);

  const laneHeight = height / DRUMS.length;
  for (const event of timeline.events) {
    if (event.type !== 'noteOn') continue;
    const lane = DRUMS.findIndex((drum) => drum.note === event.note);
    if (lane === -1) continue;
    context.fillStyle = LANE_COLORS[lane];
    context.fillRect((event.time / timeline.duration) * width, lane * laneHeight + 5, 1.5, laneHeight - 10);
  }
}

loadMidi(song.midi, { bpm: song.bpm }).then(
  (timeline) => {
    const notes = timeline.events.filter((event) => event.type === 'noteOn').length;
    caption.textContent =
      `The drum part that drives every demo: ${notes} notes over ${formatTime(timeline.duration)}, ` +
      `at ${song.bpm} beats a minute. ${DRUMS.map((drum) => drum.name).join(', ')}, top to bottom.`;
    draw(timeline);
    window.addEventListener('resize', () => draw(timeline));
  },
  () => {
    caption.textContent = 'The drum part could not be loaded.';
  },
);
