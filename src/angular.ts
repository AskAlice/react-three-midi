import { DestroyRef, InjectionToken, NgZone, inject, signal, type Provider, type Signal } from '@angular/core';
import { createEnvelope, type EnvelopeOptions, type MidiEnvelope } from './core/envelope.js';
import type { MidiFilter } from './core/filter.js';
import { initialSnapshot, mirrorPlayer, type MidiSnapshot, type MirrorOptions } from './core/mirror.js';
import type { MidiPlayer, MidiPlayerState } from './core/player.js';
import type { MidiBeat } from './core/tempo.js';
import type { MidiFrame, MidiTick } from './core/types.js';

export const MIDI_PLAYER = new InjectionToken<MidiPlayer>('MIDI_PLAYER');

/** `providers: [provideMidiPlayer(player)]`, for the application or for one component. */
export function provideMidiPlayer(player: MidiPlayer): Provider {
  return { provide: MIDI_PLAYER, useValue: player };
}

/** The player passed in, or the provided one. Like every function here, call it in an injection context. */
export function injectMidiPlayer(player?: MidiPlayer): MidiPlayer {
  const resolved = player ?? inject(MIDI_PLAYER, { optional: true });
  if (!resolved) throw new Error('No MIDI player found. Add provideMidiPlayer(player) to your providers, or pass `player`.');
  return resolved;
}

// The Angular zones in which a change detection pass is already waiting for the frame to end.
const waiting = new WeakSet<NgZone>();

/**
 * Leaving the zone is what starts a change detection pass, and a frame in which a note is played
 * comes into it several times: for a callback, for a beat, for each signal. The zone holds its
 * pass back while a microtask of its own is waiting, and that microtask runs when the frame is
 * over. So the first one in asks for it, and the whole frame is shown in one pass.
 */
function oncePerFrame(zone: NgZone): void {
  if (waiting.has(zone)) return;
  waiting.add(zone);
  void Promise.resolve().then(() => waiting.delete(zone));
}

/**
 * How the functions here live with zone.js, in an application that has it. A player asks for
 * its next animation frame from inside the one before, so a loop that was started inside the
 * Angular zone stays there, and every frame is followed by change detection. So they subscribe
 * through `outside`, which keeps the loop they start out of the zone, and come back in through
 * `inside` only to call a callback or to write a signal: change detection then runs when there
 * is something to show. Without zone.js, and where there is no `NgZone` to inject, both do
 * nothing.
 *
 * It also looks up `DestroyRef`, and does so before anything is subscribed: called outside an
 * injection context, the functions throw without leaving a subscription that nobody can stop.
 */
function context(): {
  destroyRef: DestroyRef;
  outside<T>(work: () => T): T;
  inside<A extends unknown[]>(listener: (...args: A) => void): (...args: A) => void;
} {
  const destroyRef = inject(DestroyRef);
  const zone = inject(NgZone, { optional: true });
  // An application without zone.js has a stand-in that is not an `NgZone` by class.
  if (!(zone instanceof NgZone)) return { destroyRef, outside: (work) => work(), inside: (listener) => listener };
  return {
    destroyRef,
    outside: (work) => zone.runOutsideAngular(work),
    inside:
      (listener) =>
      (...args) => {
        zone.run(() => {
          oncePerFrame(zone);
          listener(...args);
        });
      },
  };
}

export interface InjectMidiActionOptions {
  /**
   * Called on every frame in which nothing matched. With zone.js it runs outside the Angular
   * zone, unlike `callback`: it is there for work done on every frame.
   */
  fallback?: (tick: MidiTick) => void;
  player?: MidiPlayer;
}

/**
 * Runs `callback` on every frame in which an event matching `filter` was played, until the
 * component, directive or service it was called in is destroyed.
 *
 * ```ts
 * export class Pads {
 *   hits = signal(0);
 *   constructor() { injectMidiAction('kick', () => this.hits.update((n) => n + 1)); }
 * }
 * ```
 */
export function injectMidiAction(
  filter: MidiFilter,
  callback: (frame: MidiFrame) => void,
  options: InjectMidiActionOptions = {},
): () => void {
  const player = injectMidiPlayer(options.player);
  const { destroyRef, outside, inside } = context();
  const stop = outside(() => player.on(filter, inside(callback), options.fallback ? { fallback: options.fallback } : undefined));
  destroyRef.onDestroy(stop);
  return stop;
}

export interface InjectMidiBeatOptions {
  /** The player to follow, instead of the provided one. */
  player?: MidiPlayer;
}

/**
 * Runs `callback` on every beat of the music, until the component, directive or service it was
 * called in is destroyed: `player.onBeat` with the cleanup done. It needs a tempo, from the MIDI
 * or from the `bpm` option. Returns the function that stops it early.
 *
 * ```ts
 * export class Position {
 *   label = signal('');
 *   constructor() { injectMidiBeat(({ bar, beat }) => this.label.set(`${bar}.${beat}`)); }
 * }
 * ```
 */
export function injectMidiBeat(callback: (beat: MidiBeat) => void, options: InjectMidiBeatOptions = {}): () => void {
  const player = injectMidiPlayer(options.player);
  const { destroyRef, outside, inside } = context();
  const stop = outside(() => player.onBeat(inside(callback)));
  destroyRef.onDestroy(stop);
  return stop;
}

/**
 * An object whose `current` jumps to 1 (or velocity / 127) on every matching event and eases
 * back to 0. It is deliberately not a signal: read it in your render loop.
 */
export function injectMidiEnvelope(filter: MidiFilter, options: EnvelopeOptions & { player?: MidiPlayer } = {}): MidiEnvelope {
  const player = injectMidiPlayer(options.player);
  const { destroyRef, outside } = context();
  const envelope = outside(() => createEnvelope(player, filter, options));
  destroyRef.onDestroy(() => envelope.dispose());
  return envelope;
}

/** Player state as a signal: `state = injectMidiState()`, then `state().playing` in the template. */
export function injectMidiState(player?: MidiPlayer): Signal<MidiPlayerState> {
  const resolved = injectMidiPlayer(player);
  const { destroyRef, inside } = context();
  const state = signal(resolved.getState());
  // Listening to the state starts no frame loop, but the state also changes in the middle of a frame.
  destroyRef.onDestroy(resolved.subscribe(inside((next) => state.set(next))));
  return state.asReadonly();
}

/** A signal with the player state plus `time`, `activeNotes`, `lastNote`, `bar`, `beat` and `bpm`. */
export function injectMidiSnapshot(player?: MidiPlayer, options: MirrorOptions = {}): Signal<MidiSnapshot> {
  const resolved = injectMidiPlayer(player);
  const { destroyRef, outside, inside } = context();
  const snapshot = signal(initialSnapshot(resolved));
  const apply = inside((patch: Partial<MidiSnapshot>) => snapshot.update((current) => ({ ...current, ...patch })));
  destroyRef.onDestroy(outside(() => mirrorPlayer(resolved, apply, options)));
  return snapshot.asReadonly();
}
