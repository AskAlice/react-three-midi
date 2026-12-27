// The canvas of the piano roll: the lanes, the row of bar numbers above them, the playhead, and
// the handful of drawing helpers that the code in the panel works with (`roll` in reactions.js).
// What is drawn for the notes and the beats is not in here: that is the code in the panel.
import { noteName } from 'react-three-midi';

const AHEAD = 4000; // milliseconds of music in view to the right of the playhead
const BEHIND = 1200;
const RULER = 20; // height of the row of bar numbers above the lanes
// The top of the page belongs to the code panel's button, the info line and the link back.
const CHROME = 56;
const WIRE = '#ff69b4';
const AMBER = '#ffd23f';
const INK = '#f3e9ff';
const DIM = '#a892c4';
const LABEL = '#cdbbe6';
const TRACK_COLORS = [WIRE, AMBER, '#3ee6d0', '#9d7bff', '#ff8a5c', '#7be0ff'];
const BLACK_KEY = [false, true, false, true, false, false, true, false, true, false, true, false];
// Worked out once: the lanes are named on every frame.
const NOTE_NAMES = Array.from({ length: 128 }, (_, note) => noteName(note));
const FAMILY = 'Bahnschrift, "DIN Alternate", "Avenir Next Condensed", "Roboto Condensed", sans-serif';
const FONT = `12px ${FAMILY}`;
const LARGE_FONT = `600 16px ${FAMILY}`;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/**
 * @typedef {object} Roll What the code in the panel draws with. Sizes are CSS pixels.
 * @property {CanvasRenderingContext2D} context For anything the helpers below do not cover.
 * @property {number} now The time at the playhead, in milliseconds: where notes are being played.
 * @property {number} ahead Milliseconds in view to the right of the playhead. Set it to zoom.
 * @property {number} behind Milliseconds in view to the left of it. Set it to move the playhead.
 * @property {number} longest The longest note of the file, in milliseconds.
 * @property {number} low The lowest note that has a lane.
 * @property {number} high The highest.
 * @property {number} left The lanes, as a rectangle: left, right, top and bottom.
 * @property {number} right
 * @property {number} top
 * @property {number} bottom
 * @property {number} row The height of one lane.
 * @property {number} scale Pixels per millisecond.
 * @property {(ms: number) => number} x Where a time is on screen.
 * @property {(note: number) => number} y The top of a note's lane.
 * @property {(event: object) => string} color The colour of an event's track; of its drum in the demo.
 * @property {(ms: number, strength?: number, color?: string) => void} line A line down the lanes at a time.
 * @property {(ms: number, text: unknown) => void} label A few characters above the lanes at a time.
 * @property {(event: object, color?: string, alpha?: number) => void} block The rectangle of a note.
 * @property {(note: number, color?: string, alpha?: number) => void} lane Fills the whole lane of a note.
 * @property {(text: string) => void} say A line of text over the lanes, ahead of the playhead.
 */

/**
 * @param {HTMLCanvasElement} canvas Sized by CSS; the drawing follows its size.
 * @param {object} [options]
 * @param {Element[]} [options.avoid] What lies over the canvas from the start; see `avoid()`.
 * @param {Element} [options.below] The lanes start below this element (the info line).
 */
export function createRoll(canvas, options = {}) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser has no 2D canvas to draw the piano roll on.');
  const covers = new Set(options.avoid ?? []);
  const below = options.below ?? null;
  // The part of the canvas that nothing covers. One object, reused.
  const free = { left: 0, top: CHROME, right: 0, bottom: 0 };
  let ratio = 1;
  let width = 0;
  let height = 0;
  let playheadX = 0;
  // What the loaded file says: its range of notes, the names of its lanes, how to colour it.
  const range = { low: 48, high: 72 };
  let laneNames = null;
  let laneColors = null;
  let byChannel = false;

  /** @type {Roll} */
  const roll = {
    context,
    now: 0,
    ahead: AHEAD,
    behind: BEHIND,
    longest: 120,
    low: 48,
    high: 72,
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    row: 0,
    scale: 0,
    x: (ms) => playheadX + (ms - roll.now) * roll.scale,
    y: (note) => roll.top + (roll.high - note) * roll.row,
    color(event) {
      const own = laneColors?.get(event.note);
      if (own) return own;
      const index = (byChannel ? event.channel : event.track) ?? 0;
      return TRACK_COLORS[index % TRACK_COLORS.length];
    },
    line(ms, strength = 0.2, color = WIRE) {
      const x = Math.round(roll.x(ms));
      if (!(x >= roll.left && x <= roll.right)) return;
      context.globalAlpha = clamp(strength, 0, 1);
      context.fillStyle = color;
      context.fillRect(x, roll.top, 1, roll.bottom - roll.top);
      context.globalAlpha = 1;
    },
    label(ms, text) {
      const x = Math.round(roll.x(ms));
      if (!(x >= roll.left && x <= roll.right)) return;
      context.font = FONT;
      context.textAlign = 'left';
      context.textBaseline = 'middle';
      context.fillStyle = DIM;
      context.fillRect(x, roll.top - 6, 1, 6);
      context.fillText(String(text), x + 4, roll.top - RULER / 2);
    },
    block(event, color = roll.color(event), alpha = 1) {
      const note = event.note;
      if (!(note >= roll.low && note <= roll.high)) return;
      const x = roll.x(event.time);
      const length = Math.max(3, (event.duration ?? 120) * roll.scale - 1);
      if (!(x + length >= roll.left && x <= roll.right)) return;
      context.globalAlpha = clamp(alpha, 0, 1);
      context.fillStyle = color;
      context.fillRect(x, roll.y(note) + 1, length, Math.max(2, roll.row - 3));
      context.globalAlpha = 1;
    },
    lane(note, color = AMBER, alpha = 0.3) {
      if (!(note >= roll.low && note <= roll.high)) return;
      context.globalAlpha = clamp(alpha, 0, 1);
      context.fillStyle = color;
      context.fillRect(0, roll.y(note), width, Math.max(1, roll.row - 1));
      context.globalAlpha = 1;
    },
    say(text) {
      const x = (playheadX + roll.right) / 2;
      // Below the middle, which belongs to the start button while there is one.
      const y = roll.top + (roll.bottom - roll.top) * 0.78;
      context.font = LARGE_FONT;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      const half = context.measureText(text).width / 2 + 16;
      context.fillStyle = 'rgba(10, 0, 20, 0.78)';
      context.fillRect(x - half, y - 18, half * 2, 36);
      context.fillStyle = INK;
      context.fillText(text, x, y + 1);
      context.textAlign = 'left';
    },
  };

  /** Works out `free`: the canvas, less the bands and columns that the covering elements take from its edges. */
  const measure = () => {
    const box = canvas.getBoundingClientRect();
    free.left = 0;
    free.top = Math.max(CHROME, below ? below.getBoundingClientRect().bottom - box.top + 6 : 0);
    free.right = width;
    free.bottom = height;
    for (const cover of covers) {
      const rect = cover.getBoundingClientRect();
      const left = Math.max(0, rect.left - box.left);
      const right = Math.min(width, rect.right - box.left);
      const top = Math.max(0, rect.top - box.top);
      const bottom = Math.min(height, rect.bottom - box.top);
      if (right - left >= width * 0.9) {
        // As wide as the canvas: a band along the bottom (the strip, the code panel as a sheet).
        if (top + bottom > height) free.bottom = Math.min(free.bottom, top);
      } else if (bottom - top >= height * 0.5) {
        // Tall: a column on the left (the code panel on a wide screen) or on the right.
        if (left + right < width) free.left = Math.max(free.left, right);
        else free.right = Math.min(free.right, left);
      }
    }
    // Something that leaves next to nothing is not worth squeezing the roll for.
    if (free.right - free.left < width * 0.3) {
      free.left = 0;
      free.right = width;
    }
    if (free.bottom - free.top < 80) free.bottom = height;
  };

  // Sized by the element, not the window, and the same observer watches what covers the canvas:
  // an element that is shown or hidden changes size too.
  const resize = () => {
    ratio = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const pixelsWide = Math.round(width * ratio);
    const pixelsHigh = Math.round(height * ratio);
    // Setting the size clears the canvas, so only when it really changed.
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
    measure();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  for (const cover of covers) observer.observe(cover);
  if (below) observer.observe(below);
  resize();

  /** The code may leave the context in any state: start from a clean one, whatever it did. */
  const clean = () => {
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = 'source-over';
    context.shadowBlur = 0;
    context.filter = 'none';
  };

  return {
    /** What the code in the panel is handed as `roll`. */
    roll,

    /** First half of a frame: an empty canvas, the lanes and their names. Call it before `player.update()`. */
    begin(now) {
      // `reset()` also empties the stack of saved states, which code that calls `save()` without
      // `restore()` would otherwise grow on every frame.
      if (context.reset) context.reset();
      else {
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, canvas.width, canvas.height);
      }
      clean();

      roll.now = now;
      roll.left = free.left;
      roll.right = free.right;
      roll.top = free.top + RULER;
      roll.bottom = free.bottom;
      roll.row = (roll.bottom - roll.top) / Math.max(1, roll.high - roll.low + 1);
      // `ahead` and `behind` are the code's to change: anything that is not a span of time shows nothing.
      const span = roll.ahead + roll.behind;
      roll.scale = span > 0 ? (roll.right - roll.left) / span : 0;
      playheadX = roll.left + roll.behind * roll.scale;

      // The lanes of the black keys are a shade darker.
      for (let note = roll.low; note <= roll.high; note++) {
        context.fillStyle = BLACK_KEY[note % 12] ? 'rgba(10, 0, 20, 0.55)' : 'rgba(48, 0, 93, 0.35)';
        context.fillRect(0, roll.y(note), width, Math.max(1, roll.row - 1));
      }
    },

    /** Second half of a frame: the playhead, on top of what the code drew. Call it after `player.update()`. */
    end() {
      clean();
      // The lanes are named when there is room: those that have a name of their own (the drums
      // of the demo), or else every C, and every lane once the lanes are tall enough. On top of
      // the notes and outlined, so that a name stays readable while a note passes under it.
      if (roll.row >= 9) {
        context.font = FONT;
        context.textAlign = 'left';
        context.textBaseline = 'middle';
        context.lineJoin = 'round';
        context.lineWidth = 3;
        context.strokeStyle = 'rgba(10, 0, 20, 0.8)';
        context.fillStyle = LABEL;
        for (let note = roll.low; note <= roll.high; note++) {
          const name = laneNames ? laneNames.get(note) : note % 12 === 0 || roll.row >= 22 ? NOTE_NAMES[note] : null;
          if (!name) continue;
          const y = roll.y(note) + roll.row / 2;
          context.strokeText(name, roll.left + 8, y);
          context.fillText(name, roll.left + 8, y);
        }
      }
      context.fillStyle = AMBER;
      context.fillRect(playheadX - 1, roll.top - RULER + 4, 2, roll.bottom - roll.top + RULER - 4);
      context.beginPath();
      context.moveTo(playheadX - 6, roll.top - RULER + 4);
      context.lineTo(playheadX + 6, roll.top - RULER + 4);
      context.lineTo(playheadX, roll.top - RULER + 12);
      context.fill();
    },

    /**
     * Fits the lanes to a file: from its lowest note to its highest, with a little air.
     *
     * @param {{ events: object[], tracks: object[] } | null} timeline
     * @param {{ note: number, name: string, color: string }[]} [drums] Names and colours for the lanes of these notes.
     */
    setTimeline(timeline, drums) {
      let low = 127;
      let high = 0;
      let longest = 120;
      // A loop, not Math.min(...notes): a long file has more notes than a call takes arguments.
      for (const event of timeline?.events ?? []) {
        if (event.type !== 'noteOn') continue;
        if (event.note < low) low = event.note;
        if (event.note > high) high = event.note;
        if (event.duration > longest) longest = event.duration;
      }
      if (low > high) [low, high] = [50, 70];
      roll.low = range.low = Math.max(0, low - 2);
      roll.high = range.high = Math.min(127, high + 2);
      roll.longest = longest;
      // A file of one track is told apart by channel instead.
      byChannel = (timeline?.tracks.length ?? 0) <= 1;
      laneNames = drums ? new Map(drums.map((drum) => [drum.note, drum.name])) : null;
      laneColors = drums ? new Map(drums.map((drum) => [drum.note, drum.color])) : null;
    },

    /** Makes room for a note outside the lanes: one played by hand. */
    show(note) {
      if (!(note >= 0 && note <= 127)) return;
      roll.low = range.low = Math.min(range.low, note);
      roll.high = range.high = Math.max(range.high, note);
    },

    /** Puts back what the code in the panel may have changed: the zoom and the range of lanes. */
    reset() {
      roll.ahead = AHEAD;
      roll.behind = BEHIND;
      roll.low = range.low;
      roll.high = range.high;
    },

    /** The note whose lane is at this height of the canvas, or null above and below the lanes. */
    noteAt(y) {
      if (!(y >= roll.top && y < roll.bottom && roll.row > 0)) return null;
      return clamp(roll.high - Math.floor((y - roll.top) / roll.row), roll.low, roll.high);
    },

    /**
     * Keeps the roll clear of an element that lies over the canvas, such as the open code panel:
     * the lanes and the playhead move into what is left, whenever it appears, goes or changes size.
     */
    avoid(element) {
      covers.add(element);
      observer.observe(element);
    },

    dispose() {
      observer.disconnect();
    },
  };
}
