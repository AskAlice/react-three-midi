import { createComponent, createContext, createSignal, onCleanup, useContext, type Accessor, type JSX } from 'solid-js';
import { createStore } from 'solid-js/store';
import { createEnvelope, type EnvelopeOptions, type MidiEnvelope } from './core/envelope.js';
import type { MidiFilter } from './core/filter.js';
import { initialSnapshot, mirrorPlayer, type MidiSnapshot, type MirrorOptions } from './core/mirror.js';
import type { MidiPlayer, MidiPlayerState } from './core/player.js';
import type { MidiBeat } from './core/tempo.js';
import type { MidiFrame, MidiTick } from './core/types.js';

const MidiContext = createContext<MidiPlayer>();

/** `<MidiProvider player={player}>` makes a player available to the primitives below. */
export function MidiProvider(props: { player: MidiPlayer; children?: JSX.Element }): JSX.Element {
  return createComponent(MidiContext.Provider, {
    get value() {
      return props.player;
    },
    get children() {
      return props.children;
    },
  });
}

/** The player passed in, or the one from the nearest `<MidiProvider>`. */
export function useMidiPlayer(player?: MidiPlayer): MidiPlayer {
  const resolved = player ?? useContext(MidiContext);
  if (!resolved) throw new Error('No MIDI player found. Wrap the tree in <MidiProvider>, or pass `player`.');
  return resolved;
}

export interface CreateMidiActionOptions {
  /** Called on every frame in which nothing matched. */
  fallback?: (tick: MidiTick) => void;
  player?: MidiPlayer;
}

/**
 * Runs `callback` on every frame in which an event matching `filter` was played, until the
 * owning component or root is disposed.
 *
 * ```jsx
 * const [hits, setHits] = createSignal(0)
 * createMidiAction('kick', () => setHits((n) => n + 1))
 * ```
 */
export function createMidiAction(
  filter: MidiFilter,
  callback: (frame: MidiFrame) => void,
  options: CreateMidiActionOptions = {},
): () => void {
  const stop = useMidiPlayer(options.player).on(filter, callback, options.fallback ? { fallback: options.fallback } : undefined);
  onCleanup(stop);
  return stop;
}

export interface CreateMidiBeatOptions {
  /** The player to follow, instead of the one from `<MidiProvider>`. */
  player?: MidiPlayer;
}

/**
 * Runs `callback` on every beat of the music, until the owning component or root is disposed:
 * `player.onBeat` with the cleanup done. It needs a tempo, from the MIDI or from the `bpm`
 * option. Returns the function that stops it early.
 *
 * ```jsx
 * const [position, setPosition] = createSignal('')
 * createMidiBeat(({ bar, beat }) => setPosition(`${bar}.${beat}`))
 * ```
 */
export function createMidiBeat(callback: (beat: MidiBeat) => void, options: CreateMidiBeatOptions = {}): () => void {
  const stop = useMidiPlayer(options.player).onBeat(callback);
  onCleanup(stop);
  return stop;
}

/**
 * An object whose `current` jumps to 1 (or velocity / 127) on every matching event and eases
 * back to 0. It is deliberately not a signal: read it in your render loop.
 */
export function createMidiEnvelope(filter: MidiFilter, options: EnvelopeOptions & { player?: MidiPlayer } = {}): MidiEnvelope {
  const envelope = createEnvelope(useMidiPlayer(options.player), filter, options);
  onCleanup(() => envelope.dispose());
  return envelope;
}

/** Player state as a signal: `const state = createMidiState(); state().playing`. */
export function createMidiState(player?: MidiPlayer): Accessor<MidiPlayerState> {
  const resolved = useMidiPlayer(player);
  const [state, setState] = createSignal(resolved.getState());
  onCleanup(resolved.subscribe((next) => setState(() => next)));
  return state;
}

/**
 * A Solid store with the player state plus `time`, `activeNotes`, `lastNote`, `bar`, `beat` and
 * `bpm`, updated field by field so each binding re-runs only for what it reads.
 */
export function createMidiStore(player?: MidiPlayer, options: MirrorOptions = {}): MidiSnapshot {
  const resolved = useMidiPlayer(player);
  const [store, setStore] = createStore<MidiSnapshot>(initialSnapshot(resolved));
  onCleanup(mirrorPlayer(resolved, (patch) => setStore(patch), options));
  return store;
}
