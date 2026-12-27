// Decisions the elements share, kept apart from their rendering so that they can be tested
// without a browser: what to show, where a key press goes, where the bar lines fall.
import type { MidiEvent, MidiPlayer, MidiPlayerState, MidiSources, TempoMap } from '../midi';
import { MidiCore } from '../midi/core';
import { formatTime, parsePads, type Pad } from '../utils/player';

export const toError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

/** A pad list from a `notes` attribute. A list that cannot be read gives no pads and the reason, instead of throwing. */
export function readPads(spec: string | null | undefined): { pads: Pad[]; error: Error | null } {
  try {
    return { pads: parsePads(spec ?? ''), error: null };
  } catch (error) {
    return { pads: [], error: toError(error) };
  }
}

// ---------------------------------------------------------------------------------------------
// Keys

// Elements that do something of their own with the Space key, or that text is typed into.
// Sliders are not among them: neither a range input nor the ARIA slider does anything with the
// key, and focus is left on one after every seek, which is just when the shortcut is wanted.
const USES_SPACE = [
  'button',
  'input:not([type="range"])',
  'select',
  'textarea',
  'summary',
  'a[href]',
  'audio[controls]',
  'video[controls]',
  'dialog[open]',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="tab"]',
].join(', ');

/**
 * True when a key press belongs to what it was pressed on: a field someone is typing in, a
 * button, an open dialog. Takes `event.composedPath()`, which also sees into shadow roots.
 */
export function usesSpace(path: readonly unknown[]): boolean {
  for (const node of path) {
    const element = node as { matches?: (selector: string) => boolean; isContentEditable?: boolean };
    if (typeof element?.matches !== 'function') continue; // the window, the document, a shadow root
    if (element.isContentEditable === true || element.matches(USES_SPACE)) return true;
  }
  return false;
}

const claimed = new WeakSet<object>();

/**
 * Lets one listener out of several act on an event: true the first time it is asked, false
 * after that. Every transport on a page hears the Space key, and one press must not toggle a
 * player twice, or start every player there is. An event that someone else has already handled
 * is left to them.
 */
export function claimKey(event: { defaultPrevented: boolean }): boolean {
  if (claimed.has(event)) return false;
  claimed.add(event);
  return !event.defaultPrevented;
}

/** Something a key press may be meant for. */
export interface KeyCandidate {
  /**
   * The elements it stands for (a transport, and the player it controls), each as the list of
   * what it is inside of: the element first, the document last.
   */
  chains: ReadonlyArray<readonly unknown[]>;
}

/**
 * Which of several candidates a key press is for: the one that the element the key was pressed
 * on is inside of, or else the one that shares the most of the page with it, which is the one
 * nearest to it. Among equals, and with the key pressed on the page itself, the first wins, so
 * pass them in page order. `path` is `event.composedPath()`.
 */
export function nearestToFocus<T extends KeyCandidate>(candidates: readonly T[], path: readonly unknown[]): T | null {
  const pressedIn = new Set(path);
  let best: T | null = null;
  let bestDepth = -1;
  for (const candidate of candidates) {
    let depth = 0;
    for (const chain of candidate.chains) {
      // How deep in the page the innermost thing lies that holds both this element and the key press.
      const shared = chain.findIndex((node) => pressedIn.has(node));
      if (shared !== -1) depth = Math.max(depth, chain.length - shared);
    }
    if (depth > bestDepth) {
      best = candidate;
      bestDepth = depth;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// <midi-player>

/** What made `<midi-player>` load again: a new `midi` or `audio` URL, or a new tempo. */
export type Reloaded = 'midi' | 'audio' | 'bpm';

/**
 * What `<midi-player>` loads after its attributes changed, and whether `autoplay` starts it.
 * Only what changed is loaded, so a new tempo does not restart the audio. Autoplay is for a
 * track that is new: the element's first load, or another `midi` or `audio` URL. A new tempo
 * for the track that is loaded leaves a paused player paused.
 */
export function reloadPlan(
  changed: ReadonlySet<Reloaded>,
  first: boolean,
  props: { midi?: string | null; audio?: string | null; bpm?: number | null; autoplay: boolean },
): { sources: MidiSources; play: boolean } {
  const sources: MidiSources = {};
  // A tempo is applied by loading the MIDI again.
  if (changed.has('midi') || changed.has('bpm')) {
    sources.midi = props.midi || null;
    sources.bpm = props.bpm ?? null;
  }
  if (changed.has('audio')) sources.audio = props.audio || null;
  return { sources, play: props.autoplay && (first || changed.has('midi') || changed.has('audio')) };
}

// ---------------------------------------------------------------------------------------------
// Readouts

/** "12.3" for bar 12, beat 3; empty when no tempo is known (bar 0). */
export function barBeat(bar: number, beat: number): string {
  return bar > 0 ? `${bar}.${Math.max(1, beat)}` : '';
}

/** What a seek bar tells a screen reader: "1:05 of 4:25". */
export function positionText(time: number, duration: number): string {
  return `${formatTime(Math.min(time, duration))} of ${formatTime(duration)}`;
}

/** Milliseconds an arrow key moves a seek bar: a second, or a tenth of one in a short loop. */
export function seekStep(duration: number): number {
  return duration > 0 && duration < 20000 ? 100 : 1000;
}

/** Time left as "0:17", rounded up so that it reaches 0:00 only on arrival. */
export function countdown(ms: number): string {
  return formatTime(Math.ceil(Math.max(0, ms) / 1000) * 1000);
}

// ---------------------------------------------------------------------------------------------
// <midi-gate>

export type GateView = 'closed' | 'loading' | 'start' | 'error';

export interface GateInput {
  /** Player state, or null while the player has not been found. */
  state: Pick<MidiPlayerState, 'status' | 'error' | 'playing' | 'blocked'> | null;
  /** Playback has started at least once since the sources were loaded. */
  started: boolean;
  /** The visitor closed the gate, and nothing new has happened since. */
  dismissed: boolean;
}

/**
 * What the gate shows. It is up while there is a reason to be: an error to read, a track on its
 * way, or music that has to be started by hand, because the browser refused to (`blocked`) or
 * because nothing has started it yet. A player with nothing loaded has nothing to start.
 */
export function gateView({ state, started, dismissed }: GateInput): GateView {
  if (!state || dismissed) return 'closed';
  if (state.error) return 'error';
  if (state.playing || state.status === 'idle') return 'closed';
  if (state.blocked) return 'start';
  if (started) return 'closed';
  return state.status === 'loading' ? 'loading' : 'start';
}

// ---------------------------------------------------------------------------------------------
// <midi-part-strip>

/**
 * Times of the bar lines to draw across a strip `width` pixels wide: every bar, or every 2nd,
 * 4th, 8th... so that the lines stay at least `minGap` pixels apart. Empty without a tempo.
 */
export function barLines(tempo: TempoMap | null, duration: number, width: number, minGap = 12): number[] {
  const lines: number[] = [];
  if (!tempo || !(duration > 0) || !(width > 0)) return lines;
  const bars = tempo.at(duration).bar;
  const room = Math.max(1, Math.floor(width / minGap));
  let step = 1;
  while (bars / step > room) step *= 2;
  for (let bar = 1 + step; bar <= bars; bar += step) {
    const time = tempo.timeOf(bar);
    if (time >= duration) break;
    lines.push(time);
  }
  return lines;
}

/**
 * Where a key takes a seek control: arrows by a bar (five seconds without a tempo), Page Up and
 * Page Down by a tenth of the piece, Home and End to its ends. Null for every other key.
 */
export function seekByKey(key: string, time: number, duration: number, tempo: TempoMap | null): number | null {
  if (!(duration > 0)) return null;
  const here = Math.min(Math.max(0, time), duration);
  const bar = tempo ? tempo.at(here).bar : 0;
  let target: number;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      target = tempo ? tempo.timeOf(bar + 1) : here + 5000;
      break;
    case 'ArrowLeft':
    case 'ArrowDown':
      // To the line before this bar. Going to the start of this one would get nowhere while
      // the music plays on past it.
      target = tempo ? tempo.timeOf(Math.max(1, bar - 1)) : here - 5000;
      break;
    case 'PageUp':
      target = here + duration / 10;
      break;
    case 'PageDown':
      target = here - duration / 10;
      break;
    case 'Home':
      target = 0;
      break;
    case 'End':
      target = duration;
      break;
    default:
      return null;
  }
  return Math.min(Math.max(0, target), duration);
}

// ---------------------------------------------------------------------------------------------
// <midi-piano-roll>

/** Every beat up to a time, worked out once so that drawing a frame creates nothing. */
export interface BeatGrid {
  /** Milliseconds of each beat, ascending. */
  times: Float64Array;
  /** The bar number on beats that start a bar, empty on the others. */
  labels: string[];
}

/** The beats of a tempo map from the start to `until` milliseconds, at most `limit` of them. */
export function beatGrid(tempo: TempoMap, until: number, limit = 50000): BeatGrid {
  const count = Math.max(0, Math.min(limit, Math.floor(tempo.beatIndexAt(Math.max(0, until))) + 1));
  const times = new Float64Array(count);
  const labels: string[] = [];
  for (let index = 0; index < count; index++) {
    const beat = tempo.beatAt(index);
    times[index] = beat.time;
    labels.push(beat.downbeat ? String(beat.bar) : '');
  }
  return { times, labels };
}

/**
 * Whether the roll may say "First note in 0:17" in its middle. Not while there is something else
 * to read there: `<midi-gate>` puts an error, and its start button when the browser wants a click
 * or nothing has been started yet, in the same place.
 */
export function showsHint(state: Pick<MidiPlayerState, 'error' | 'blocked' | 'playing'>, time: number): boolean {
  return !state.error && !state.blocked && (state.playing || time > 0);
}

/**
 * Why bytes are not a MIDI file that can be played, or null when they are one. They are parsed
 * by a core of their own, so nothing a player has loaded is touched by finding out.
 */
export function unreadableMidi(bytes: ArrayBuffer): Error | null {
  try {
    new MidiCore().loadSmf(new Uint8Array(bytes));
    return null;
  } catch (error) {
    return toError(error);
  }
}

/** Index of the first beat of a grid at or after `time`. */
export function firstBeatFrom(times: Float64Array, time: number): number {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (times[mid] < time) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * The first note that starts at or after `from`, or null when there is none before `end`. It
 * asks the player for a stretch at a time, each twice as long as the last, so that finding a
 * note that is near does not mean reading the whole piece.
 */
export function nextNote(player: Pick<MidiPlayer, 'eventsBetween'>, from: number, end: number): MidiEvent | null {
  let start = Math.max(0, from);
  for (let span = 30000; start <= end; span *= 2) {
    const found = player.eventsBetween(start, start + span, 'noteOn');
    if (found.length) return found[0];
    start += span;
  }
  return null;
}
