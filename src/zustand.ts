import { createStore, type StoreApi } from 'zustand/vanilla';
import { initialSnapshot, mirrorPlayer, type MidiSnapshot, type MirrorOptions } from './core/mirror.js';
import type { MidiPlayer, MidiSources } from './core/player.js';

export interface MidiStoreState extends MidiSnapshot {
  /** The player itself, for per-frame reads that should not go through React. */
  player: MidiPlayer;
  play(): Promise<boolean>;
  pause(): void;
  toggle(): Promise<boolean>;
  /** Pauses and rewinds to the start. */
  stop(): void;
  seek(ms: number): void;
  load(sources: MidiSources): Promise<void>;
}

export type MidiStoreOptions = MirrorOptions;

export type MidiStore = StoreApi<MidiStoreState> & {
  /** Stops mirroring the player. The player itself is left running. */
  dispose(): void;
};

/**
 * Mirrors a player into a vanilla zustand store, so UI can select from it like from any other
 * store:
 *
 * ```js
 * const midiStore = createMidiStore(player)
 * const useMidi = (selector) => useStore(midiStore, selector)
 * const playing = useMidi((s) => s.playing)
 * ```
 *
 * The store holds the player state plus `time`, `activeNotes`, `lastNote`, `bar`, `beat` and
 * `bpm`, and the actions `play`, `pause`, `toggle`, `stop`, `seek` and `load`. Fast-changing values
 * stay out of React on purpose: read `player.time` or an envelope inside `useFrame`, and use the
 * store for what the interface shows.
 */
export function createMidiStore(player: MidiPlayer, options: MidiStoreOptions = {}): MidiStore {
  const store = createStore<MidiStoreState>()(() => ({
    ...initialSnapshot(player),
    player,
    play: () => player.play(),
    pause: () => player.pause(),
    toggle: () => player.toggle(),
    stop: () => player.stop(),
    seek: (ms) => player.seek(ms),
    load: async (sources) => {
      await player.load(sources);
    },
  }));
  const dispose = mirrorPlayer(player, (patch) => store.setState(patch), options);
  return Object.assign(store, { dispose });
}
