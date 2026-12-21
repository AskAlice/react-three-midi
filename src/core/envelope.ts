import { noteOffFilter, type MidiFilter } from './filter.js';
import type { MidiPlayer } from './player.js';

export interface EnvelopeOptions {
  /** Milliseconds for the value to fall back to 0 after a hit. Default 300. */
  decay?: number;
  /** Stay at the peak for as long as the note is held, and decay from its noteOff. */
  hold?: boolean;
  /** Peak at velocity / 127 instead of always 1. Default true. */
  velocity?: boolean;
}

export interface MidiEnvelope {
  /** 0-1: jumps up on every matching event and eases back down. Read it in your render loop. */
  current: number;
  /** Stops following the player. */
  dispose(): void;
}

/**
 * The usual thing you want from a drum hit: a number that spikes and fades, ready to multiply
 * into a scale, an emissive intensity or a shader uniform.
 */
export function createEnvelope(player: MidiPlayer, filter: MidiFilter, options: EnvelopeOptions = {}): MidiEnvelope {
  const decay = Math.max(1, options.decay ?? 300);
  const useVelocity = options.velocity ?? true;
  let peak = 0;
  let age = decay;
  let held = 0;
  // Set by a hit or release; the frame it happens in shows the peak and does not count as decay.
  let fresh = false;

  const envelope: MidiEnvelope = {
    current: 0,
    dispose() {
      for (const off of offs) off();
    },
  };

  const offs = [
    player.on(filter, ({ events }) => {
      let top = 0;
      for (const event of events) top = Math.max(top, useVelocity ? (event.velocity ?? 127) / 127 : 1);
      peak = top;
      age = 0;
      fresh = true;
      if (options.hold) held += events.filter((event) => event.type === 'noteOn').length;
      envelope.current = peak;
    }),
    player.onFrame(({ dt }) => {
      if (fresh) {
        fresh = false;
        return;
      }
      if (held > 0) return;
      if (age >= decay) {
        envelope.current = 0;
        return;
      }
      age += dt;
      const left = Math.max(0, 1 - age / decay);
      envelope.current = peak * left * left;
    }),
  ];

  const release = options.hold ? noteOffFilter(filter) : null;
  if (release) {
    offs.push(
      player.on(release, ({ events }) => {
        held = Math.max(0, held - events.length);
        fresh = true;
      }),
    );
  }
  return envelope;
}
