import type { MidiPlayer, MidiPlayerState } from './player';
import type { MidiEvent } from './types';

/** Player state plus the slower-moving values an interface usually shows. */
export interface MidiSnapshot extends MidiPlayerState {
  /** Transport position in milliseconds, rounded down to `timeStep`. */
  time: number;
  /** Note numbers currently held, ascending. */
  activeNotes: number[];
  /** The most recent noteOn. */
  lastNote: MidiEvent | null;
}

export interface MirrorOptions {
  /**
   * How often `time` changes, in milliseconds. A seek bar does not need 60 updates a second;
   * the default of 100 gives it 10. Pass 0 to leave `time` alone.
   */
  timeStep?: number;
}

export function initialSnapshot(player: MidiPlayer): MidiSnapshot {
  return { ...player.getState(), time: 0, activeNotes: player.getActiveNotes(), lastNote: null };
}

/**
 * Reports every change of a player's snapshot as a patch, which is all a store needs to follow
 * a player: the components use it for theirs, and it feeds any other store the same way.
 * Returns the function that stops it. It listens to every frame, so stop it when done.
 */
export function mirrorPlayer(
  player: MidiPlayer,
  listener: (patch: Partial<MidiSnapshot>) => void,
  options: MirrorOptions = {},
): () => void {
  const timeStep = options.timeStep ?? 100;
  let time = 0;
  let notesVersion = player.activeNotesVersion;
  const offs = [
    player.subscribe((state) => listener(state)),
    player.on('noteOn', ({ event }) => listener({ lastNote: event })),
    player.onFrame((tick) => {
      if (timeStep > 0) {
        const stepped = Math.floor(tick.time / timeStep) * timeStep;
        if (stepped !== time) listener({ time: (time = stepped) });
      }
      if (player.activeNotesVersion !== notesVersion) {
        notesVersion = player.activeNotesVersion;
        listener({ activeNotes: player.getActiveNotes() });
      }
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
