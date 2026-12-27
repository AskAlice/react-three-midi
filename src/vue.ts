import {
  hasInjectionContext,
  inject,
  isRef,
  onScopeDispose,
  provide,
  readonly,
  shallowRef,
  ssrContextKey,
  unref,
  watch,
  type App,
  type DeepReadonly,
  type InjectionKey,
  type Plugin,
  type Ref,
  type ShallowRef,
} from 'vue';
import { createEnvelope, type EnvelopeOptions, type MidiEnvelope } from './core/envelope.js';
import { filterKey, type MidiFilter } from './core/filter.js';
import type { MidiPlayer, MidiPlayerState } from './core/player.js';
import type { MidiBeat } from './core/tempo.js';
import type { MidiFrame, MidiTick } from './core/types.js';

export const MIDI_PLAYER_KEY: InjectionKey<MidiPlayer> = Symbol('midi-player');

// Custom renderers such as TresJS run their children in a separate app, where `inject` cannot
// see what the page's app provided. Like Pinia's active store, the installed player is also
// remembered here so the composables keep working inside `<TresCanvas>`.
let activePlayer: MidiPlayer | null = null;

/** `app.use(midiPlugin(player))` makes the player available to every component. */
export function midiPlugin(player: MidiPlayer): Plugin {
  return {
    install(app: App) {
      app.provide(MIDI_PLAYER_KEY, player);
      activePlayer = player;
    },
  };
}

/** Provides a player to the descendants of the current component. */
export function provideMidiPlayer(player: MidiPlayer): MidiPlayer {
  provide(MIDI_PLAYER_KEY, player);
  return player;
}

/** The player passed in, else the nearest provided one, else the one installed with `midiPlugin`. */
export function useMidiPlayer(player?: MidiPlayer): MidiPlayer {
  const resolved = player ?? (hasInjectionContext() ? inject(MIDI_PLAYER_KEY, null) : null) ?? activePlayer;
  if (!resolved) {
    throw new Error('No MIDI player found. Install midiPlugin(player), call provideMidiPlayer(), or pass `player`.');
  }
  return resolved;
}

/**
 * Whether this is a component or a store being rendered on the server. No scope is ever stopped
 * there, so a subscription made in `setup` would stay on the player for good, and each request
 * would leave its own. The composables therefore subscribe to nothing on the server and return
 * the player as it is at that moment.
 *
 * It asks for what `renderToString` provides, not for `window`: a player with a clock of its own
 * is of use in Node too.
 */
function onServer(): boolean {
  return hasInjectionContext() && inject(ssrContextKey, null) != null;
}

const noop = (): void => {};

/**
 * What a filter ref is watched for: its meaning and, on its own, the function inside it (a
 * predicate, or the `test` of a filter object), which `filterKey` cannot tell from another one.
 * Two sources and not one that returns both, which would be a change every time it is looked at.
 */
function filterSources(filter: Ref<MidiFilter>): [() => string, () => unknown] {
  return [
    () => filterKey(filter.value),
    () => {
      const value = filter.value;
      if (typeof value === 'function') return value;
      return value !== null && typeof value === 'object' ? value.test : undefined;
    },
  ];
}

export interface UseMidiActionOptions {
  /** Called on every frame in which nothing matched. */
  fallback?: (tick: MidiTick) => void;
  player?: MidiPlayer;
}

/**
 * Runs `callback` on every frame in which an event matching `filter` was played, until the
 * surrounding component or effect scope goes away. Pass a ref to change the filter later: a new
 * predicate, or a new `test` function in a filter object, counts as a change.
 *
 * In a server render nothing is subscribed, here and in the other composables.
 *
 * ```js
 * useMidiAction('kick', ({ event }) => { hits.value++ })
 * ```
 */
export function useMidiAction(
  filter: MidiFilter | Ref<MidiFilter>,
  callback: (frame: MidiFrame) => void,
  options: UseMidiActionOptions = {},
): () => void {
  const player = useMidiPlayer(options.player);
  if (onServer()) return noop;
  let off: (() => void) | null = null;
  const subscribe = (): void => {
    off?.();
    off = player.on(unref(filter), callback, options.fallback ? { fallback: options.fallback } : undefined);
  };
  subscribe();
  const stopWatching = isRef(filter) ? watch(filterSources(filter), subscribe) : null;
  const stop = (): void => {
    stopWatching?.();
    off?.();
    off = null;
  };
  onScopeDispose(stop);
  return stop;
}

export interface UseMidiBeatOptions {
  /** The player to follow, instead of the provided one. */
  player?: MidiPlayer;
}

/**
 * Runs `callback` on every beat of the music, until the surrounding component or effect scope
 * goes away: `player.onBeat` with the cleanup done. It needs a tempo, from the MIDI or from the
 * `bpm` option. Returns the function that stops it early.
 *
 * ```js
 * useMidiBeat(({ bar, beat }) => { position.value = `${bar}.${beat}` })
 * ```
 */
export function useMidiBeat(callback: (beat: MidiBeat) => void, options: UseMidiBeatOptions = {}): () => void {
  const player = useMidiPlayer(options.player);
  if (onServer()) return noop;
  const stop = player.onBeat(callback);
  onScopeDispose(stop);
  return stop;
}

export interface UseMidiEnvelopeOptions extends EnvelopeOptions {
  player?: MidiPlayer;
}

/**
 * An object whose `current` jumps to 1 (or velocity / 127) on every matching event and eases
 * back to 0. It is deliberately not reactive: read it in your render loop. Pass a ref to change
 * the filter later: the object stays the same one, and starts again from 0 for the new filter.
 * A new predicate, or a new `test` function in a filter object, is a new filter.
 *
 * ```js
 * const kick = useMidiEnvelope('kick', { decay: 200 })
 * onBeforeRender(() => { mesh.value.scale.setScalar(1 + kick.current * 0.5) })
 * ```
 */
export function useMidiEnvelope(filter: MidiFilter | Ref<MidiFilter>, options: UseMidiEnvelopeOptions = {}): MidiEnvelope {
  const player = useMidiPlayer(options.player);
  // Nothing plays during a server render: an envelope at rest is all there is to show.
  if (onServer()) return { current: 0, dispose: noop };
  if (!isRef(filter)) {
    const envelope = createEnvelope(player, filter, options);
    onScopeDispose(() => envelope.dispose());
    return envelope;
  }
  // What the caller holds must outlive each filter, so it forwards to the envelope of the moment.
  let inner: MidiEnvelope | null = createEnvelope(player, filter.value, options);
  const stopWatching = watch(filterSources(filter), () => {
    if (!inner) return; // disposed by hand before its scope ended
    inner.dispose();
    inner = createEnvelope(player, filter.value, options);
  });
  const envelope: MidiEnvelope = {
    get current() {
      return inner ? inner.current : 0;
    },
    set current(value: number) {
      if (inner) inner.current = value;
    },
    dispose() {
      stopWatching();
      inner?.dispose();
      inner = null;
    },
  };
  onScopeDispose(() => envelope.dispose());
  return envelope;
}

/** Player state as a read-only ref, for templates and computed values. */
export function useMidiState(player?: MidiPlayer): DeepReadonly<ShallowRef<MidiPlayerState>> {
  const resolved = useMidiPlayer(player);
  const state = shallowRef(resolved.getState());
  if (!onServer()) onScopeDispose(resolved.subscribe((next) => (state.value = next)));
  return readonly(state) as DeepReadonly<ShallowRef<MidiPlayerState>>;
}
