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
  /** Bar being played, from 1; 0 when no tempo is known. */
  bar: number;
  /** Beat within that bar, from 1; 0 when no tempo is known. */
  beat: number;
  /** Tempo where playback is, in quarter notes per minute; null when no tempo is known. */
  bpm: number | null;
}

export interface MirrorOptions {
  /**
   * How often `time` changes, in milliseconds. A seek bar does not need 60 updates a second;
   * the default of 100 gives it 10. Pass 0 to leave `time` alone.
   */
  timeStep?: number;
}

/** Bar, beat and tempo where notes are being played, as the snapshot holds them. */
function musicalFields(player: MidiPlayer): Pick<MidiSnapshot, 'bar' | 'beat' | 'bpm'> {
  const musical = player.getMusicalTime();
  return musical ? { bar: musical.bar, beat: musical.beat, bpm: musical.bpm } : { bar: 0, beat: 0, bpm: null };
}

/** The snapshot of a player as it is now: what a store starts from before `mirrorPlayer` patches it. */
export function initialSnapshot(player: MidiPlayer): MidiSnapshot {
  return { ...player.getState(), time: 0, activeNotes: player.getActiveNotes(), lastNote: null, ...musicalFields(player) };
}

/**
 * Reports every change of a player's snapshot as a patch, which is all a store needs to follow
 * a player: the components use it for theirs, and it feeds any other store the same way.
 * Returns the function that stops it. It listens to every frame, so stop it when done.
 *
 * `bar`, `beat` and `bpm` arrive together in one patch, and only when one of them changes: once
 * a beat, not once a frame.
 */
export function mirrorPlayer(
  player: MidiPlayer,
  listener: (patch: Partial<MidiSnapshot>) => void,
  options: MirrorOptions = {},
): () => void {
  const timeStep = options.timeStep ?? 100;
  let time = 0;
  let notesVersion = player.activeNotesVersion;
  let musical = musicalFields(player);
  // The beat and the tempo as plain numbers, to tell without creating anything that neither moved.
  let beatIndex = NaN;
  let bpm = NaN;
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
      const tempo = player.tempo;
      const now = tick.time + player.offset;
      const nextIndex = tempo ? Math.floor(tempo.beatIndexAt(Math.max(0, now))) : -1;
      const nextBpm = tempo ? tempo.bpmAt(Math.max(0, now)) : -1;
      if (nextIndex !== beatIndex || nextBpm !== bpm) {
        beatIndex = nextIndex;
        bpm = nextBpm;
        const next = musicalFields(player);
        if (next.bar !== musical.bar || next.beat !== musical.beat || next.bpm !== musical.bpm) listener((musical = next));
      }
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
