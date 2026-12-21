import {
  hasInjectionContext,
  inject,
  isRef,
  onScopeDispose,
  provide,
  readonly,
  shallowRef,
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

export interface UseMidiActionOptions {
  /** Called on every frame in which nothing matched. */
  fallback?: (tick: MidiTick) => void;
  player?: MidiPlayer;
}

/**
 * Runs `callback` on every frame in which an event matching `filter` was played, until the
 * surrounding component or effect scope goes away. Pass a ref to change the filter later.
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
  let off: (() => void) | null = null;
  const subscribe = (): void => {
    off?.();
    off = player.on(unref(filter), callback, options.fallback ? { fallback: options.fallback } : undefined);
  };
  subscribe();
  const stopWatching = isRef(filter) ? watch(() => filterKey(filter.value), subscribe) : null;
  const stop = (): void => {
    stopWatching?.();
    off?.();
    off = null;
  };
  onScopeDispose(stop);
  return stop;
}

export interface UseMidiEnvelopeOptions extends EnvelopeOptions {
  player?: MidiPlayer;
}

/**
 * An object whose `current` jumps to 1 (or velocity / 127) on every matching event and eases
 * back to 0. It is deliberately not reactive: read it in your render loop.
 *
 * ```js
 * const kick = useMidiEnvelope('kick', { decay: 200 })
 * onBeforeRender(() => { mesh.value.scale.setScalar(1 + kick.current * 0.5) })
 * ```
 */
export function useMidiEnvelope(filter: MidiFilter, options: UseMidiEnvelopeOptions = {}): MidiEnvelope {
  const envelope = createEnvelope(useMidiPlayer(options.player), filter, options);
  onScopeDispose(() => envelope.dispose());
  return envelope;
}

/** Player state as a read-only ref, for templates and computed values. */
export function useMidiState(player?: MidiPlayer): DeepReadonly<ShallowRef<MidiPlayerState>> {
  const resolved = useMidiPlayer(player);
  const state = shallowRef(resolved.getState());
  onScopeDispose(resolved.subscribe((next) => (state.value = next)));
  return readonly(state) as DeepReadonly<ShallowRef<MidiPlayerState>>;
}
