import type { EnvelopeOptions, MidiEnvelope } from './envelope.js';
import type { MidiFilter } from './filter.js';
import type { MidiPlayer } from './player.js';
import type { MidiEvent } from './types.js';

export interface MidiScopeOptions {
  /**
   * Called with whatever a callback registered through the scope throws, or a filter function
   * given to its `on()`. Without it, errors are reported as usual.
   */
  onError?: (error: unknown) => void;
}

/**
 * A view of a player that remembers what was subscribed through it, so all of it can be removed
 * in one call: for a component, a plugin, or code that is run again and again. Everything else
 * reads and writes straight through to the player.
 */
export type MidiScope = Omit<MidiPlayer, 'dispose' | 'scope'> & {
  /** The player this is a view of. */
  readonly player: MidiPlayer;
  /** True once `dispose()` has been called. */
  readonly disposed: boolean;
  /** `createEnvelope` through the scope: disposed with it. */
  envelope(filter: MidiFilter, options?: EnvelopeOptions): MidiEnvelope;
  /** Registers anything else to undo on dispose. On a scope that is already disposed it runs at once. */
  add(cleanup: () => void): void;
  /** A scope of its own, disposed with this one. It reports errors the same way unless told otherwise. */
  scope(options?: MidiScopeOptions): MidiScope;
  /** Removes everything subscribed through the scope. The player itself is left alone. Idempotent. */
  dispose(): void;
};

/** `createEnvelope`, handed in by the player so that this module needs nothing but types. */
export type EnvelopeFactory = (scope: MidiScope, filter: MidiFilter, options?: EnvelopeOptions) => MidiEnvelope;

const noop = (): void => {};

/** What `player.scope()` returns. */
export function createScope(player: MidiPlayer, options: MidiScopeOptions, createEnvelope: EnvelopeFactory): MidiScope {
  const onError = options.onError;
  // In the order they were made; a Set, so that unsubscribing by hand also forgets the entry.
  const cleanups = new Set<() => void>();
  let disposed = false;

  const failed = (error: unknown): void => {
    if (onError) onError(error);
    else console.error('[midi] error in scope cleanup:', error);
  };

  /** Remembers how to undo something, and returns the function that undoes it early. */
  const track = (undo: () => void): (() => void) => {
    const entry = (): void => {
      if (cleanups.delete(entry)) undo();
    };
    cleanups.add(entry);
    return entry;
  };

  /** With `onError`, what a callback throws goes there and the rest of the frame carries on. */
  const guard = <A extends unknown[]>(callback: (...args: A) => void): ((...args: A) => void) => {
    if (!onError) return callback;
    return (...args) => {
      try {
        callback(...args);
      } catch (error) {
        onError(error);
      }
    };
  };

  /**
   * The same for a filter the caller wrote as code: a predicate, or the `test` of a filter
   * object. One that throws has not matched. Everything else in a filter is checked when it is
   * subscribed, and thrown to whoever subscribes.
   */
  const guardFilter = (filter: MidiFilter): MidiFilter => {
    if (!onError || filter === null || filter === undefined) return filter;
    const safe = (check: (event: MidiEvent) => boolean) => (event: MidiEvent): boolean => {
      try {
        return check(event);
      } catch (error) {
        onError(error);
        return false;
      }
    };
    if (typeof filter === 'function') return safe(filter);
    if (typeof filter === 'object' && typeof filter.test === 'function') return { ...filter, test: safe(filter.test) };
    return filter;
  };

  const own = {
    player,
    get disposed(): boolean {
      return disposed;
    },
    on: ((filter, callback, subscribeOptions = {}) => {
      if (disposed) return noop;
      const fallback = subscribeOptions.fallback;
      return track(player.on(guardFilter(filter), guard(callback), { ...subscribeOptions, fallback: fallback && guard(fallback) }));
    }) as MidiPlayer['on'],
    onFrame: ((listener) => (disposed ? noop : track(player.onFrame(guard(listener))))) as MidiPlayer['onFrame'],
    onBeat: ((callback) => (disposed ? noop : track(player.onBeat(guard(callback))))) as MidiPlayer['onBeat'],
    subscribe: ((listener) => (disposed ? noop : track(player.subscribe(guard(listener))))) as MidiPlayer['subscribe'],
    connectInput: (async (inputOptions) => {
      if (disposed) return noop;
      const disconnect = await player.connectInput(inputOptions);
      // Disposed while the browser was asking for permission: let go of the inputs again.
      if (disposed) {
        disconnect();
        return noop;
      }
      return track(disconnect);
    }) as MidiPlayer['connectInput'],
    envelope(filter: MidiFilter, envelopeOptions?: EnvelopeOptions): MidiEnvelope {
      if (disposed) return { current: 0, dispose: noop };
      // Made on the scope itself, so its subscriptions are tracked and guarded like any other.
      return createEnvelope(scope, filter, envelopeOptions);
    },
    add(cleanup: () => void): void {
      if (!disposed) {
        track(cleanup);
        return;
      }
      try {
        cleanup();
      } catch (error) {
        failed(error);
      }
    },
    scope(childOptions: MidiScopeOptions = {}): MidiScope {
      const child = createScope(player, { onError, ...childOptions }, createEnvelope);
      if (disposed) child.dispose();
      // A child that is disposed by hand takes itself off this list, like a subscription that is
      // removed by hand: a scope that lives long would otherwise keep every child it ever had.
      else child.add(track(() => child.dispose()));
      return child;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      // Last in, first out, and one cleanup that fails does not keep the others from running.
      for (const cleanup of [...cleanups].reverse()) {
        try {
          cleanup();
        } catch (error) {
          failed(error);
        }
      }
      cleanups.clear();
    },
  };

  // Methods of the player are bound to it once, so `scope.play === scope.play` and a method that
  // was taken off the scope still works.
  const bound = new Map<PropertyKey, { from: unknown; to: unknown }>();

  const scope = new Proxy(own, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key);
      const value: unknown = Reflect.get(player, key, player);
      if (typeof value !== 'function') return value;
      let entry = bound.get(key);
      if (entry?.from !== value) bound.set(key, (entry = { from: value, to: value.bind(player) }));
      return entry.to;
    },
    set(target, key, value) {
      // What the scope adds is not for assigning; everything else is a setting of the player.
      if (key in target) return false;
      return Reflect.set(player, key, value, player);
    },
    has: (target, key) => key in target || key in player,
  }) as unknown as MidiScope;
  return scope;
}
