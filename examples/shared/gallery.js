// The landing page draws the whole drum part, with the same parser and the same tempo map that
// the examples use: one lane per drum, a line every few bars, and the legend that names the lanes.
import { createTempoMap, loadMidi } from 'react-three-midi';
import { DRUMS, formatTime, song } from './song';

const canvas = document.getElementById('part');
const legend = document.getElementById('part-legend');
const caption = document.getElementById('part-caption');

// Height of the row of bar numbers above the lanes. gallery.css pads the legend by as much, so
// that each name sits next to its lane.
const RULER = 20;
const FONT = '12px Bahnschrift, "DIN Alternate", "Avenir Next Condensed", "Roboto Condensed", sans-serif';
const lanes = new Map(DRUMS.map((drum, index) => [drum.note, index]));

// The legend is the key to the colours and the label of the lanes at once. Each entry gets the
// number of notes of its drum once the part is loaded.
const counts = DRUMS.map((drum) => {
  const count = document.createElement('span');
  count.className = 'count';
  const item = document.createElement('li');
  item.style.setProperty('--key', drum.color);
  item.append(drum.name, ' ', count);
  legend.append(item);
  return count;
});

/** The bar the part ends in. A part that ends on a bar line does not reach into the bar after it. */
const lastBarOf = (timeline, tempo) => tempo.at(Math.max(0, timeline.duration - 1)).bar;

function draw(timeline, tempo) {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);

  const laneHeight = (height - RULER) / DRUMS.length;
  const x = (ms) => (ms / timeline.duration) * width;

  // Each lane as a faint band of its drum's colour, so that an empty stretch still reads as a lane.
  DRUMS.forEach((drum, lane) => {
    context.globalAlpha = 0.08;
    context.fillStyle = drum.color;
    context.fillRect(0, RULER + lane * laneHeight + 2, width, laneHeight - 4);
  });

  if (tempo) {
    // A numbered line where there is room for the number, in steps a drummer would count in
    // (bar 1, 17, 33...), and three fainter lines in between.
    const lastBar = lastBarOf(timeline, tempo);
    let step = 1;
    while ((step * width) / lastBar < 44) step *= 2;
    const between = step >= 4 ? step / 4 : step;
    context.font = FONT;
    context.textBaseline = 'middle';
    context.fillStyle = '#a892c4';
    for (let bar = 1; bar <= lastBar; bar += between) {
      const numbered = (bar - 1) % step === 0;
      const at = Math.round(x(tempo.timeOf(bar)));
      context.globalAlpha = numbered ? 0.6 : 0.2;
      context.fillRect(at, numbered ? 0 : RULER, 1, numbered ? height : height - RULER);
      // The last number is left out where it would run off the edge.
      if (numbered && at < width - 26) {
        context.globalAlpha = 1;
        context.fillText(String(bar), at + 5, RULER / 2);
      }
    }
  }

  // The notes: a tick each, and louder ones are more solid.
  for (const event of timeline.events) {
    if (event.type !== 'noteOn') continue;
    const lane = lanes.get(event.note);
    if (lane === undefined) continue;
    context.globalAlpha = 0.45 + (0.55 * (event.velocity ?? 100)) / 127;
    context.fillStyle = DRUMS[lane].color;
    context.fillRect(x(event.time), RULER + lane * laneHeight + 5, 1.5, laneHeight - 10);
  }
  context.globalAlpha = 1;
}

loadMidi(song.midi, { bpm: song.bpm }).then(
  (timeline) => {
    const tempo = createTempoMap(timeline, song.bpm);
    const perDrum = DRUMS.map(() => 0);
    let first = null;
    for (const event of timeline.events) {
      const lane = event.type === 'noteOn' ? lanes.get(event.note) : undefined;
      if (lane === undefined) continue;
      perDrum[lane]++;
      first ??= event;
    }
    const notes = perDrum.reduce((sum, count) => sum + count, 0);
    counts.forEach((count, lane) => {
      // "277" for the eye, "277 notes" for a screen reader.
      const unit = document.createElement('span');
      unit.className = 'visually-hidden';
      unit.textContent = ' notes';
      count.replaceChildren(String(perDrum[lane]), unit);
    });

    const bars = tempo ? `${lastBarOf(timeline, tempo)} bars` : 'four lanes';
    const entry = tempo && first ? `: the drums come in at bar ${tempo.at(first.time).bar}` : '';
    canvas.setAttribute(
      'aria-label',
      `The drum part of the demo track: ${notes} notes over ${bars}, one lane each for ` +
        `${DRUMS.map((drum) => drum.name.toLowerCase()).join(', ')}${entry}.`,
    );
    caption.textContent =
      `The drum part that drives every example: ${notes} notes over ${formatTime(timeline.duration)}, at ${song.bpm} beats a minute. ` +
      (tempo ? `The numbers along the top are bars${entry}.` : '');

    // Drawn for the size the canvas has, and again whenever that changes.
    new ResizeObserver(() => draw(timeline, tempo)).observe(canvas);
  },
  (error) => {
    caption.textContent = `The drum part could not be loaded. ${error instanceof Error ? error.message : String(error)}`;
  },
);
