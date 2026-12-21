import { defineStore } from 'pinia';
import { markRaw, onScopeDispose, shallowReactive, toRefs } from 'vue';
import { initialSnapshot, mirrorPlayer, type MirrorOptions } from './core/mirror.js';
import type { MidiPlayer, MidiSources } from './core/player.js';

export interface MidiStoreOptions extends MirrorOptions {
  /** Store id. Default "midi". */
  id?: string;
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
 * The store holds the player state plus `time`, `activeNotes` and `lastNote`. Fast-changing
 * values stay out of reactivity on purpose: read `player.time` or an envelope in your render
 * loop, and use the store for what the interface shows.
 */
export function defineMidiStore(player: MidiPlayer, options: MidiStoreOptions = {}) {
  return defineStore(options.id ?? 'midi', () => {
    // Shallow: events and errors are replaced, never mutated, so there is nothing to track inside.
    const snapshot = shallowReactive(initialSnapshot(player));
    onScopeDispose(mirrorPlayer(player, (patch) => Object.assign(snapshot, patch), options));
    return {
      ...toRefs(snapshot),
      /** The player itself, for per-frame reads that should not go through reactivity. */
      player: markRaw(player),
      play: () => player.play(),
      pause: () => player.pause(),
      toggle: () => player.toggle(),
      seek: (ms: number) => player.seek(ms),
      load: async (sources: MidiSources): Promise<void> => {
        await player.load(sources);
      },
    };
  });
}
