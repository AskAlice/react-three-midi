import type { MidiFilter } from './filter.js';
import type { MidiPlayer } from './player.js';

export interface EnvelopeOptions {
  /** Milliseconds to rise to the peak. Default 0: the peak is reached on the frame of the hit. */
  attack?: number;
  /** Milliseconds to fall from the peak to 0 (or to the sustain level while held). Default 300. */
  decay?: number;
  /** Stay up while a matching note is held, and fall once it is released. Default false. */
  hold?: boolean;
  /** With `hold`: the level kept while held, as a fraction of the peak. Default 1. */
  sustain?: number;
  /** Scale the peak by the note's velocity. Default true. */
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
 * into a scale, an emissive intensity or a shader uniform. Every matching event is a hit except
 * a note-off, which only ever lets go.
 *
 * `player` may be a scope (`player.scope()`); the envelope then goes when the scope does.
 */
export function createEnvelope(
  player: Pick<MidiPlayer, 'on' | 'onFrame' | 'isNoteOn' | 'activeNotesVersion'>,
  filter: MidiFilter,
  options: EnvelopeOptions = {},
): MidiEnvelope {
  const attack = Math.max(0, options.attack ?? 0);
  const decay = Math.max(1, options.decay ?? 300);
  const hold = options.hold ?? false;
  const sustain = Math.min(1, Math.max(0, options.sustain ?? 1));
  const useVelocity = options.velocity ?? true;

  // The value rises from `from` to `peak` over `attack`, then falls from `peak` to `floor` over
  // `decay`. `floor` is the sustain level while a note is held and 0 otherwise.
  let peak = 0;
  let floor = 0;
  let from = 0;
  let rising = false;
  let age = decay;
  // Set by a hit or a release; the frame it happens in shows the value as it is and does not
  // count as time passed.
  let fresh = false;
  // The notes (channel and note number) that raised the envelope and may still be held, each
  // with the level it holds the envelope at. The player is asked about them, rather than
  // counting note-offs: a seek or a loop restart lets go of every note without sending one.
  const keys = new Map<number, number>();
  let notesVersion = -1;

  /** Forgets the notes that are no longer down. */
  const prune = (): void => {
    for (const key of keys.keys()) if (!player.isNoteOn(key & 0x7f, key >> 7)) keys.delete(key);
  };
  /** The level the notes still down hold the envelope at: that of the loudest. 0 when none is. */
  const heldLevel = (): number => {
    let level = 0;
    for (const value of keys.values()) level = Math.max(level, value);
    return level;
  };

  const envelope: MidiEnvelope = {
    current: 0,
    dispose() {
      for (const off of offs) off();
    },
  };

  const offs = [
    player.on(filter, ({ events }) => {
      let top = 0;
      let struck = false;
      for (const event of events) {
        // A release is never a hit, also when the note-off carries a velocity of its own, as it
        // does in many files. An open filter or a predicate lets them through.
        if (event.type === 'noteOff') continue;
        const level = useVelocity ? (event.velocity ?? 127) / 127 : 1;
        top = Math.max(top, level);
        if (hold && event.type === 'noteOn' && event.note !== undefined) {
          // A louder note that was let go in this same frame must not go on holding the level:
          // this runs before the frame listener has had its look.
          if (!struck) prune();
          struck = true;
          keys.set(((event.channel ?? 0) << 7) | event.note, level * sustain);
        }
      }
      // Have the frame listener look, even if this note is let go within the same frame.
      if (struck) notesVersion = -1;
      // An event without any level is not a hit.
      if (!(top > 0)) return;
      floor = heldLevel();
      if (rising) {
        // Already on the way up: a louder hit raises where it is going, and the rise carries on.
        peak = Math.max(peak, top);
        return;
      }
      fresh = true;
      if (attack > 0 && top > envelope.current) {
        rising = true;
        from = envelope.current;
        peak = top;
        age = 0;
      } else {
        // A softer hit never pulls the value down: it falls on from where it is.
        peak = Math.max(top, envelope.current);
        age = 0;
        envelope.current = peak;
      }
    }),
    player.onFrame(({ dt }) => {
      if (keys.size > 0 && player.activeNotesVersion !== notesVersion) {
        notesVersion = player.activeNotesVersion;
        prune();
        const level = heldLevel();
        if (keys.size === 0 || level < floor) {
          // Released: fall from wherever the value is, to 0 or to the level of a softer note
          // that is still down. A rise is allowed to finish first.
          floor = level;
          if (!rising) {
            peak = envelope.current;
            age = 0;
            fresh = true;
          }
        }
      }
      if (fresh) {
        fresh = false;
        return;
      }
      if (rising) {
        age += dt;
        if (age < attack) {
          envelope.current = from + (peak - from) * (age / attack);
          return;
        }
        rising = false;
        age = 0;
        envelope.current = peak;
        return;
      }
      if (age >= decay) {
        envelope.current = floor;
        return;
      }
      age += dt;
      const left = Math.max(0, 1 - age / decay);
      envelope.current = floor + (peak - floor) * left * left;
    }),
  ];
  return envelope;
}
