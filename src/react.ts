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
import { MidiPlayer, type MidiPlayerOptions, type MidiPlayerState, type MidiSources } from './core/player.js';
import type { MidiEvent, MidiFrame, MidiTick } from './core/types.js';

const MidiContext = createContext<MidiPlayer | null>(null);

export interface MidiProviderProps extends MidiPlayerOptions {
  /**
   * A player you created yourself, for example at module level next to your store. Without it
   * the provider creates one from the other props and disposes it on unmount.
   */
  player?: MidiPlayer;
  children?: ReactNode;
}

/**
 * Makes a player available to the hooks below. It can sit outside `<Canvas>`: current
 * @react-three/fiber forwards React context into the canvas.
 */
export function MidiProvider({ player: given, children, ...options }: MidiProviderProps): ReactElement {
  const [owned] = useState(() => {
    if (given) return null;
    // Sources are loaded in an effect, so a render React throws away starts no download.
    const { midi: _midi, audio: _audio, ...settings } = options;
    return new MidiPlayer(settings);
  });
  const player = given ?? (owned as MidiPlayer);
  const { midi, audio, bpm, offset, loop, playbackRate } = options;

  useEffect(() => {
    if (midi === undefined && audio === undefined) return;
    const sources: MidiSources = { midi, audio };
    if (bpm !== undefined) sources.bpm = bpm;
    player.load(sources).catch(() => {}); // reported through player state
  }, [player, midi, audio, bpm]);

  useEffect(() => {
    if (offset !== undefined) player.offset = offset;
    if (loop !== undefined) player.loop = loop;
    if (playbackRate !== undefined) player.playbackRate = playbackRate;
  }, [player, offset, loop, playbackRate]);

  useEffect(() => () => owned?.dispose(), [owned]);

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
 * Runs `callback` on every frame in which an event matching `filter` was played.
 * The callback and filter may be inline; the subscription is only renewed when the filter's
 * meaning changes.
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
    const current = latest.current.filter;
    const stable: MidiFilter =
      typeof current === 'function' ? (event: MidiEvent) => (latest.current.filter as (event: MidiEvent) => boolean)(event) : current;
    return player.on(
      stable,
      (frame) => latest.current.callback(frame),
      hasFallback ? { fallback: (tick) => latest.current.fallback?.(tick) } : undefined,
    );
    // `key` stands in for the filter: it changes exactly when the filter's meaning does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, key, hasFallback]);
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
  const player = useMidiPlayer(options.player);
  const [handle] = useState(() => {
    const state: { envelope: MidiEnvelope | null; readonly current: number } = {
      envelope: null,
      get current() {
        return state.envelope ? state.envelope.current : 0;
      },
    };
    return state;
  });
  const latest = useRef(filter);
  useEffect(() => {
    latest.current = filter;
  });

  const key = filterKey(filter);
  const { decay, hold, velocity } = options;
  useEffect(() => {
    const current = latest.current;
    const stable: MidiFilter =
      typeof current === 'function' ? (event: MidiEvent) => (latest.current as (event: MidiEvent) => boolean)(event) : current;
    const envelope = createEnvelope(player, stable, { decay, hold, velocity });
    handle.envelope = envelope;
    return () => {
      envelope.dispose();
      if (handle.envelope === envelope) handle.envelope = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, handle, key, decay, hold, velocity]);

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
