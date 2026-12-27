import { getContext, hasContext, onDestroy, setContext } from 'svelte';
import { readable, type Readable } from 'svelte/store';
import { createEnvelope, type EnvelopeOptions, type MidiEnvelope } from './core/envelope.js';
import type { MidiFilter } from './core/filter.js';
import { initialSnapshot, mirrorPlayer, type MidiSnapshot, type MirrorOptions } from './core/mirror.js';
import type { MidiPlayer, MidiPlayerState } from './core/player.js';
import type { MidiBeat } from './core/tempo.js';
import type { MidiFrame, MidiTick } from './core/types.js';

const KEY = Symbol('midi-player');

/** Makes a player available to this component and everything below it. Call during init. */
export function setMidiPlayer(player: MidiPlayer): MidiPlayer {
  setContext(KEY, player);
  return player;
}

/** The player passed in, or the one set by `setMidiPlayer` further up the tree. */
export function getMidiPlayer(player?: MidiPlayer): MidiPlayer {
  if (player) return player;
  let found: MidiPlayer | undefined;
  try {
    if (hasContext(KEY)) found = getContext<MidiPlayer>(KEY);
  } catch {
    // Not inside a component: there is no context to look in.
  }
  if (!found) throw new Error('No MIDI player found. Call setMidiPlayer(player) in a parent component, or pass `player`.');
  return found;
}

/** Runs `stop` when the surrounding component is destroyed, if there is one. */
function untilDestroyed(stop: () => void): void {
  try {
    onDestroy(stop);
  } catch {
    // Called outside component initialisation: the caller keeps the returned function.
  }
}

export interface OnMidiOptions {
  /** Called on every frame in which nothing matched. */
  fallback?: (tick: MidiTick) => void;
  player?: MidiPlayer;
}

/**
 * Runs `callback` on every frame in which an event matching `filter` was played. Inside a
 * component it stops when the component is destroyed; anywhere else, call the returned function.
 *
 * ```svelte
 * <script>
 *   let hits = $state(0)
 *   onMidi('kick', () => hits++)
 * </script>
 * ```
 */
export function onMidi(filter: MidiFilter, callback: (frame: MidiFrame) => void, options: OnMidiOptions = {}): () => void {
  const stop = getMidiPlayer(options.player).on(filter, callback, options.fallback ? { fallback: options.fallback } : undefined);
  untilDestroyed(stop);
  return stop;
}

export interface OnMidiBeatOptions {
  /** The player to follow, instead of the one set by `setMidiPlayer`. */
  player?: MidiPlayer;
}

/**
 * Runs `callback` on every beat of the music: `player.onBeat` with the cleanup done. Inside a
 * component it stops when the component is destroyed; anywhere else, call the returned function.
 * It needs a tempo, from the MIDI or from the `bpm` option.
 *
 * ```svelte
 * <script>
 *   let position = $state('')
 *   onMidiBeat(({ bar, beat }) => (position = `${bar}.${beat}`))
 * </script>
 * ```
 */
export function onMidiBeat(callback: (beat: MidiBeat) => void, options: OnMidiBeatOptions = {}): () => void {
  const stop = getMidiPlayer(options.player).onBeat(callback);
  untilDestroyed(stop);
  return stop;
}

/**
 * An object whose `current` jumps to 1 (or velocity / 127) on every matching event and eases
 * back to 0. It is deliberately not reactive: read it in your render loop.
 */
export function midiEnvelope(filter: MidiFilter, options: EnvelopeOptions & { player?: MidiPlayer } = {}): MidiEnvelope {
  const envelope = createEnvelope(getMidiPlayer(options.player), filter, options);
  untilDestroyed(() => envelope.dispose());
  return envelope;
}

/** Player state as a readable store: `const state = midiState(); $state.playing`. */
export function midiState(player?: MidiPlayer): Readable<MidiPlayerState> {
  const resolved = getMidiPlayer(player);
  return readable(resolved.getState(), (set) => {
    set(resolved.getState());
    return resolved.subscribe(set);
  });
}

/**
 * A readable store with the player state plus `time`, `activeNotes`, `lastNote`, `bar`, `beat`
 * and `bpm`. It only follows the player while something is subscribed.
 */
export function midiStore(player?: MidiPlayer, options: MirrorOptions = {}): Readable<MidiSnapshot> {
  const resolved = getMidiPlayer(player);
  return readable(initialSnapshot(resolved), (set) => {
    let snapshot = initialSnapshot(resolved);
    set(snapshot);
    return mirrorPlayer(resolved, (patch) => set((snapshot = { ...snapshot, ...patch })), options);
  });
}
