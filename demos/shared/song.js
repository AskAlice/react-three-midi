import audio from './tesselated.mp3';
import midi from './drums.mid?url';

/**
 * The demo track and the drum part that was programmed for it.
 *
 * The MIDI file carries no tempo, so it is played at the song's 174 bpm. Measured against the
 * audio (onset detection on the kick and the snare, correlated with their notes), the drums
 * sound 48 ms after their MIDI times, the same at the start and the end of the song. The
 * negative offset delays the events by that much, so a note-on lands on the hit you hear.
 */
export const song = { midi, audio, bpm: 174, offset: -48 };

/** The four drums in the part, by MIDI note number. */
export const DRUMS = [
  { note: 36, name: 'Kick' },
  { note: 40, name: 'Snare' },
  { note: 41, name: 'Tom' },
  { note: 42, name: 'Hat' },
];

export function formatTime(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
