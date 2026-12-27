import { defineStore, skipHydrate, type Pinia, type Store, type StoreDefinition, type StoreGeneric } from 'pinia';
import { hasInjectionContext, inject, markRaw, onScopeDispose, shallowReactive, ssrContextKey, toRefs } from 'vue';
import { initialSnapshot, mirrorPlayer, type MidiSnapshot, type MirrorOptions } from './core/mirror.js';
import type { MidiPlayer, MidiSources } from './core/player.js';

export interface MidiStoreOptions extends MirrorOptions {
  /** Store id. Default "midi". */
  id?: string;
}

/** The actions of the store. Each one calls the player. */
export interface MidiStoreActions {
  /** Starts or resumes playback, see `player.play()`. */
  play(): Promise<boolean>;
  /** Pauses playback. */
  pause(): void;
  /** Plays when paused and pauses when playing, see `player.toggle()`. */
  toggle(): Promise<boolean>;
  /** Pauses and rewinds to the start. */
  stop(): void;
  /** Moves playback to `ms` milliseconds. */
  seek(ms: number): void;
  /** Loads new MIDI, audio or both, see `player.load()`. */
  load(sources: MidiSources): Promise<void>;
}

/** The store itself: a `MidiSnapshot` as its state, the actions, and the player. */
export type MidiStore = Store<string, MidiSnapshot, {}, MidiStoreActions> & {
  /**
   * The player itself, for per-frame reads that should not go through reactivity. It is not
   * state: read it from the store (`midi.player`), `storeToRefs` does not return it.
   */
  readonly player: MidiPlayer;
};

/**
 * What `defineMidiStore` returns: the `useMidiStore` function.
 *
 * Written out by hand, and in names that every supported version of Vue and Pinia has, so that
 * the published types do not depend on the versions this package was built with.
 */
export interface MidiStoreDefinition extends StoreDefinition<string, MidiSnapshot, {}, MidiStoreActions> {
  /** Returns the store, creating it on first use. `pinia` is only needed outside components. */
  (pinia?: Pinia | null, hot?: StoreGeneric): MidiStore;
}

/**
 * Defines a Pinia store that mirrors a player:
 *
 * ```js
 * export const useMidiStore = defineMidiStore(player)
 * // in a component
 * const midi = useMidiStore()
 * midi.playing, midi.activeNotes, midi.toggle()
 * ```
 *
 * The store holds the player state plus `time`, `activeNotes`, `lastNote`, `bar`, `beat` and
 * `bpm`, and the actions `play`, `pause`, `toggle`, `stop`, `seek` and `load`. Fast-changing values
 * stay out of reactivity on purpose: read `player.time` or an envelope in your render loop, and
 * use the store for what the interface shows.
 *
 * `midi.player` is the player itself. It is not part of the state, so `storeToRefs(midi)` leaves
 * it out.
 *
 * With server rendering: a store made during the render shows the player as it is at that
 * moment and does not follow it, and the state the server put in the page is not written back
 * over the store in the browser, where the player is the one to ask.
 */
export function defineMidiStore(player: MidiPlayer, options: MidiStoreOptions = {}): MidiStoreDefinition {
  const useStore = defineStore(options.id ?? 'midi', () => {
    // Shallow: events and errors are replaced, never mutated, so there is nothing to track inside.
    const snapshot = shallowReactive(initialSnapshot(player));
    // No scope is ever stopped in a server render, so nothing may subscribe there: every request
    // would leave its store on the player for good. Asked through what `renderToString`
    // provides and not through `window`, because a player with a clock of its own runs in Node.
    const onServer = hasInjectionContext() && inject(ssrContextKey, null) != null;
    if (!onServer) onScopeDispose(mirrorPlayer(player, (patch) => Object.assign(snapshot, patch), options));
    const state = toRefs(snapshot);
    // The snapshot comes from the player, not from the application: what a server render saw
    // (often a player that could not load there) must not replace what the player says here.
    for (const key in state) skipHydrate(state[key as keyof MidiSnapshot]);
    const actions: MidiStoreActions = {
      play: () => player.play(),
      pause: () => player.pause(),
      toggle: () => player.toggle(),
      stop: () => player.stop(),
      seek: (ms) => player.seek(ms),
      load: async (sources: MidiSources) => {
        await player.load(sources);
      },
    };
    return { ...state, player: markRaw(player), ...actions };
  });
  // Pinia's own types count every member that is not a function as state, the raw `player` too,
  // although `storeToRefs` and `$state` do not have it. The declared type says what is there.
  return useStore as unknown as MidiStoreDefinition;
}
