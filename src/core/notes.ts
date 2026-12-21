/** General MIDI percussion map (channel 10), usable anywhere a note is expected. */
export const GM_DRUMS = {
  kick2: 35,
  kick: 36,
  sideStick: 37,
  snare: 38,
  clap: 39,
  snare2: 40,
  lowFloorTom: 41,
  closedHat: 42,
  highFloorTom: 43,
  pedalHat: 44,
  lowTom: 45,
  openHat: 46,
  lowMidTom: 47,
  highMidTom: 48,
  crash: 49,
  highTom: 50,
  ride: 51,
  china: 52,
  rideBell: 53,
  tambourine: 54,
  splash: 55,
  cowbell: 56,
  crash2: 57,
  ride2: 59,
} as const;

export type DrumName = keyof typeof GM_DRUMS;

/** A note number (0-127), a pitch name like "C4" / "F#2" / "Bb3", or a GM drum name like "kick". */
export type NoteSpec = number | string;

const SEMITONES: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PITCH = /^([a-g])(#|b|♯|♭)?(-?\d+)$/i;
const DRUMS_LOWER: Record<string, number> = Object.fromEntries(
  Object.entries(GM_DRUMS).map(([name, note]) => [name.toLowerCase(), note]),
);

/** Returns the note number for a spec, or null when it cannot be read as a note. */
export function parseNote(spec: NoteSpec): number | null {
  if (typeof spec === 'number') return Number.isInteger(spec) && spec >= 0 && spec <= 127 ? spec : null;
  const text = spec.trim();
  const pitch = PITCH.exec(text);
  if (pitch) {
    const accidental = pitch[2] === '#' || pitch[2] === '♯' ? 1 : pitch[2] ? -1 : 0;
    // Scientific pitch notation: C4 is middle C, note 60.
    const note = (Number(pitch[3]) + 1) * 12 + SEMITONES[pitch[1].toLowerCase()] + accidental;
    return note >= 0 && note <= 127 ? note : null;
  }
  const drum = DRUMS_LOWER[text.toLowerCase()];
  if (drum !== undefined) return drum;
  if (/^\d+$/.test(text)) return parseNote(Number(text));
  return null;
}

/** Like `parseNote`, but throws on input that is not a note. */
export function noteNumber(spec: NoteSpec): number {
  const note = parseNote(spec);
  if (note === null) {
    throw new TypeError(
      `"${spec}" is not a MIDI note. Use a number 0-127, a pitch such as "C4", or a GM drum name such as "kick".`,
    );
  }
  return note;
}

/** 60 -> "C4". */
export function noteName(note: number): string {
  return `${NAMES[((note % 12) + 12) % 12]}${Math.floor(note / 12) - 1}`;
}
