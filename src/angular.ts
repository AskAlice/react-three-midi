import { DestroyRef, InjectionToken, inject, signal, type Provider, type Signal } from '@angular/core';
import { createEnvelope, type EnvelopeOptions, type MidiEnvelope } from './core/envelope.js';
import type { MidiFilter } from './core/filter.js';
import { initialSnapshot, mirrorPlayer, type MidiSnapshot, type MirrorOptions } from './core/mirror.js';
import type { MidiPlayer, MidiPlayerState } from './core/player.js';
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

export interface InjectMidiActionOptions {
  /** Called on every frame in which nothing matched. */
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
  const stop = injectMidiPlayer(options.player).on(filter, callback, options.fallback ? { fallback: options.fallback } : undefined);
  inject(DestroyRef).onDestroy(stop);
  return stop;
}

/**
 * An object whose `current` jumps to 1 (or velocity / 127) on every matching event and eases
 * back to 0. It is deliberately not a signal: read it in your render loop.
 */
export function injectMidiEnvelope(filter: MidiFilter, options: EnvelopeOptions & { player?: MidiPlayer } = {}): MidiEnvelope {
  const envelope = createEnvelope(injectMidiPlayer(options.player), filter, options);
  inject(DestroyRef).onDestroy(() => envelope.dispose());
  return envelope;
}

/** Player state as a signal: `state = injectMidiState()`, then `state().playing` in the template. */
export function injectMidiState(player?: MidiPlayer): Signal<MidiPlayerState> {
  const resolved = injectMidiPlayer(player);
  const state = signal(resolved.getState());
  inject(DestroyRef).onDestroy(resolved.subscribe((next) => state.set(next)));
  return state.asReadonly();
}

/** A signal with the player state plus `time`, `activeNotes` and `lastNote`. */
export function injectMidiSnapshot(player?: MidiPlayer, options: MirrorOptions = {}): Signal<MidiSnapshot> {
  const resolved = injectMidiPlayer(player);
  const snapshot = signal(initialSnapshot(resolved));
  inject(DestroyRef).onDestroy(mirrorPlayer(resolved, (patch) => snapshot.update((current) => ({ ...current, ...patch })), options));
  return snapshot.asReadonly();
}
