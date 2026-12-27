import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createEnvelope, type EnvelopeOptions, type MidiEnvelope } from './core/envelope.js';
import { filterKey, type MidiFilter } from './core/filter.js';
import { MidiPlayer, type AudioSource, type MidiPlayerOptions, type MidiPlayerState, type MidiSources } from './core/player.js';
import type { MidiBeat } from './core/tempo.js';
import type { MidiLoadable } from './core/timeline.js';
import type { MidiEvent, MidiFrame, MidiTick } from './core/types.js';

const MidiContext = createContext<MidiPlayer | null>(null);

export interface MidiProviderProps extends MidiPlayerOptions {
  /**
   * A player you created yourself, for example at module level next to your store. Without it
   * the provider creates one from the other props and disposes it on unmount.
   *
   * Pass it on every render or on none: which of the two it is, is settled by the first render,
   * and the provider throws when the prop goes away or turns up later. It may change from one
   * player to another. To switch between a player of your own and the provider's, give the
   * provider a new `key`.
   */
  player?: MidiPlayer;
  children?: ReactNode;
}

/** What a provider last asked its player to load. */
interface LoadedSources {
  player: MidiPlayer;
  midi: MidiLoadable | null | undefined;
  audio: AudioSource | null | undefined;
  bpm: number | null | undefined;
}

/**
 * Makes a player available to the hooks below. It can sit outside `<Canvas>`: current
 * @react-three/fiber forwards React context into the canvas.
 *
 * These props are followed after the first render too: `midi`, `audio` and `bpm` (only what
 * changed is loaded again, so a new `midi` leaves the audio playing), `offset`, `loop`,
 * `loopStart` / `loopEnd` and `playbackRate`. The others are read once, when the provider
 * creates its player.
 */
export function MidiProvider({ player: given, children, ...options }: MidiProviderProps): ReactElement {
  const [owned] = useState(() => {
    if (given) return null;
    // Sources are loaded in an effect, so a render React throws away starts no download.
    const { midi: _midi, audio: _audio, ...settings } = options;
    return new MidiPlayer(settings);
  });
  // Said here, because what follows otherwise is misleading: with no player left, every hook
  // below reports a missing provider, and a player that turns up late leaves the provider's own
  // one loaded and playing where nothing can reach it.
  if (given ? owned !== null : owned === null) {
    throw new Error(
      given
        ? '<MidiProvider> was first rendered without `player` and now has one, so it has made a player of its own already. ' +
            'Pass `player` from the first render on, or give the provider a new `key` when the player arrives.'
        : '<MidiProvider> was first rendered with `player` and now has none. ' +
            'Pass `player` on every render, or give the provider a new `key` to start again without one.',
    );
  }
  const player = given ?? (owned as MidiPlayer);
  const { midi, audio, bpm, offset, loop, loopStart, loopEnd, playbackRate } = options;

  const loaded = useRef<LoadedSources | null>(null);
  useEffect(() => {
    const previous = loaded.current?.player === player ? loaded.current : null;
    loaded.current = { player, midi, audio, bpm };
    const sources: MidiSources = {};
    // A tempo the provider set and no longer gets is taken back, like any other changed value.
    const bpmChanged = bpm !== previous?.bpm;
    if (bpmChanged) sources.bpm = bpm ?? null;
    // Passing the audio again would replace the element and restart the music, so each source is
    // loaded only when it changed itself. The fixed tempo is applied when MIDI bytes are read,
    // which is why a new `bpm` reads them again.
    if (midi !== undefined && (midi !== previous?.midi || bpmChanged)) sources.midi = midi;
    if (audio !== undefined && audio !== previous?.audio) sources.audio = audio;
    if (sources.midi === undefined && sources.audio === undefined) {
      // Only the tempo is left to pass on: not when it is the same, and not to a player that was
      // made with it a moment ago (loading nothing would still report it "ready").
      if (!bpmChanged || (!previous && owned)) return;
    }
    player.load(sources).catch(() => {}); // reported through player state
    // `owned` goes with `player`: it is that player, or null for good.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, midi, audio, bpm]);

  useEffect(() => {
    if (offset !== undefined) player.offset = offset;
    if (loop !== undefined) player.loop = loop;
    if (playbackRate !== undefined) player.playbackRate = playbackRate;
  }, [player, offset, loop, playbackRate]);

  // The player whose region came from these props. A region set by other code is left alone.
  const regionOn = useRef<MidiPlayer | null>(null);
  useEffect(() => {
    if (loopEnd !== undefined) {
      player.setLoopRegion(loopStart ?? 0, loopEnd);
      regionOn.current = player;
    } else if (regionOn.current === player) {
      player.clearLoopRegion();
      regionOn.current = null;
    }
  }, [player, loopStart, loopEnd]);

  useEffect(
    () => () => {
      if (!owned) return;
      owned.dispose();
      // Disposing let go of everything: if these effects run again (as under StrictMode), load it all again.
      loaded.current = null;
    },
    [owned],
  );

  return createElement(MidiContext.Provider, { value: player }, children);
}

/** The player from the nearest `<MidiProvider>`, or the one passed in. */
export function useMidiPlayer(player?: MidiPlayer): MidiPlayer {
  const fromContext = useContext(MidiContext);
  const resolved = player ?? fromContext;
  if (!resolved) {
    throw new Error('No MIDI player found. Wrap the tree in <MidiProvider>, or pass `player` to the hook.');
  }
  return resolved;
}

export interface UseMidiActionOptions {
  /** Called on every frame in which nothing matched. */
  fallback?: (tick: MidiTick) => void;
  player?: MidiPlayer;
}

/**
 * The filter a hook subscribes with. A predicate, and the `test` of a filter object, are written
 * inline and close over state and props, and `filterKey` cannot tell one function from the next:
 * so the function subscribed here calls the one from the latest render.
 */
function liveFilter(read: () => MidiFilter): MidiFilter {
  const first = read();
  if (typeof first === 'function') {
    return (event: MidiEvent) => {
      const now = read();
      // The key changes with the kind of filter, and the hook then subscribes again. Until it
      // has, the function it was given stands.
      return (typeof now === 'function' ? now : first)(event);
    };
  }
  if (first !== null && typeof first === 'object' && typeof first.test === 'function') {
    const firstTest = first.test;
    return {
      ...first,
      test: (event: MidiEvent) => {
        const now = read();
        const test = now !== null && typeof now === 'object' ? now.test : undefined;
        return (typeof test === 'function' ? test : firstTest)(event);
      },
    };
  }
  return first;
}

/**
 * Runs `callback` on every frame in which an event matching `filter` was played.
 * The callback and filter may be inline; the subscription is only renewed when the filter's
 * meaning changes. A predicate, or the `test` of a filter object, is never stale: the one from
 * the latest render is called.
 *
 * ```jsx
 * useMidiAction('kick', ({ event }) => { mesh.current.scale.setScalar(1 + event.velocity / 127) })
 * ```
 */
export function useMidiAction(
  filter: MidiFilter,
  callback: (frame: MidiFrame) => void,
  options?: UseMidiActionOptions | ((tick: MidiTick) => void),
): void {
  const { fallback, player: given } = typeof options === 'function' ? { fallback: options, player: undefined } : (options ?? {});
  const player = useMidiPlayer(given);
  const latest = useRef({ filter, callback, fallback });
  useEffect(() => {
    latest.current = { filter, callback, fallback };
  });

  const key = filterKey(filter);
  const hasFallback = fallback !== undefined;
  useEffect(() => {
    return player.on(
      liveFilter(() => latest.current.filter),
      (frame) => latest.current.callback(frame),
      hasFallback ? { fallback: (tick) => latest.current.fallback?.(tick) } : undefined,
    );
    // `key` stands in for the filter: it changes exactly when the filter's meaning does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, key, hasFallback]);
}

export interface UseMidiBeatOptions {
  /** The player to follow, instead of the one from `<MidiProvider>`. */
  player?: MidiPlayer;
}

/**
 * Runs `callback` on every beat of the music: `player.onBeat` for the lifetime of the component.
 * The callback may be inline. It needs a tempo, from the MIDI or from the `bpm` option.
 *
 * ```jsx
 * useMidiBeat(({ downbeat }) => { light.current.intensity = downbeat ? 3 : 1.5 })
 * ```
 */
export function useMidiBeat(callback: (beat: MidiBeat) => void, options: UseMidiBeatOptions = {}): void {
  const player = useMidiPlayer(options.player);
  const latest = useRef(callback);
  useEffect(() => {
    latest.current = callback;
  });
  useEffect(() => player.onBeat((beat) => latest.current(beat)), [player]);
}

export interface UseMidiEnvelopeOptions extends EnvelopeOptions {
  player?: MidiPlayer;
}

/**
 * A ref-like object whose `current` jumps to 1 (or velocity / 127) on every matching event and
 * eases back to 0. It never causes a re-render: read it in `useFrame` or another render loop.
 *
 * ```jsx
 * const kick = useMidiEnvelope('kick', { decay: 200 })
 * useFrame(() => { mesh.current.scale.setScalar(1 + kick.current * 0.5) })
 * ```
 */
export function useMidiEnvelope(filter: MidiFilter, options: UseMidiEnvelopeOptions = {}): { readonly current: number } {
  // Everything but the player goes to the envelope as it is, so an option added to
  // `EnvelopeOptions` works here without being named.
  const { player: given, ...settings } = options;
  const player = useMidiPlayer(given);
  const [handle] = useState(() => {
    const state: { envelope: MidiEnvelope | null; readonly current: number } = {
      envelope: null,
      get current() {
        return state.envelope ? state.envelope.current : 0;
      },
    };
    return state;
  });
  const latest = useRef({ filter, settings });
  useEffect(() => {
    latest.current = { filter, settings };
  });

  const key = filterKey(filter);
  // The options are numbers and booleans, usually written inline: their text says when they changed.
  const settingsKey = JSON.stringify(settings);
  useEffect(() => {
    const envelope = createEnvelope(
      player,
      liveFilter(() => latest.current.filter),
      latest.current.settings,
    );
    handle.envelope = envelope;
    return () => {
      envelope.dispose();
      if (handle.envelope === envelope) handle.envelope = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, handle, key, settingsKey]);

  return handle;
}

/**
 * Player state for UI: `const playing = useMidiState((s) => s.playing)`.
 * Select primitives or whole state fields; a selector that builds a new object re-renders forever.
 */
export function useMidiState(): MidiPlayerState;
export function useMidiState<T>(selector: (state: MidiPlayerState) => T, player?: MidiPlayer): T;
export function useMidiState<T>(selector?: (state: MidiPlayerState) => T, player?: MidiPlayer): T | MidiPlayerState {
  const resolved = useMidiPlayer(player);
  const read = (): T | MidiPlayerState => (selector ? selector(resolved.getState()) : resolved.getState());
  return useSyncExternalStore(resolved.subscribe, read, read);
}
