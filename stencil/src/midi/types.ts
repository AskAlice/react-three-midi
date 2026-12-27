export type MidiEventType =
  | 'noteOn'
  | 'noteOff'
  | 'noteAftertouch'
  | 'controlChange'
  | 'programChange'
  | 'channelAftertouch'
  | 'pitchBend'
  | 'sysex'
  | 'meta';

export type MetaName =
  | 'sequenceNumber'
  | 'text'
  | 'copyright'
  | 'trackName'
  | 'instrumentName'
  | 'lyrics'
  | 'marker'
  | 'cuePoint'
  | 'channelPrefix'
  | 'midiPort'
  | 'endOfTrack'
  | 'setTempo'
  | 'smpteOffset'
  | 'timeSignature'
  | 'keySignature'
  | 'sequencerSpecific'
  | 'unknown';

/** A note number (0-127), a pitch name like "C4" / "F#2" / "Bb3", or a GM drum name like "kick". */
export type NoteSpec = number | string;

/** One normalized MIDI event. Every source (file, array, live input) ends up in this shape. */
export interface MidiEvent {
  type: MidiEventType;
  /** Milliseconds from the start of the timeline. */
  time: number;
  /** Absolute position in ticks (file sources only). */
  tick?: number;
  /** Track index (file sources only). */
  track?: number;
  /** MIDI channel, 0-15. */
  channel?: number;
  /** Note number 0-127 (noteOn, noteOff, noteAftertouch). */
  note?: number;
  /** Velocity 0-127 (noteOn, noteOff). */
  velocity?: number;
  /** Milliseconds until the matching noteOff (noteOn only, when one exists). */
  duration?: number;
  /** Controller number (controlChange). */
  controller?: number;
  /** controlChange / aftertouch: 0-127. programChange: program number. pitchBend: -8192..8191. */
  value?: number;
  /** Meta event name (meta only). */
  meta?: MetaName;
  /** Raw meta type byte (meta only). */
  metaType?: number;
  /** Decoded text of text-like meta events (marker, lyrics, trackName, ...). */
  text?: string;
  /** Tempo in beats per minute (setTempo only). */
  bpm?: number;
  /** [numerator, denominator] (timeSignature only). Absent when a file states a denominator shorter than a 128th note. */
  timeSignature?: [number, number];
  /** Raw payload (meta and sysex). */
  data?: Uint8Array;
  /** True for events that came from a live input or `player.trigger()`. */
  live?: boolean;
}

/** Loose event accepted wherever events are supplied by hand. Notes may be numbers or names. */
export type MidiEventInput = Omit<Partial<MidiEvent>, 'note'> & { note?: NoteSpec };

export interface MidiTrackInfo {
  index: number;
  name?: string;
  noteCount: number;
}

export interface MidiTimeline {
  /** All events, sorted by `time`. */
  events: MidiEvent[];
  /** Milliseconds from the start to the last event. */
  duration: number;
  /** SMF format (0, 1 or 2), or null when the timeline did not come from a file. */
  format: number | null;
  ticksPerBeat: number | null;
  /** Tempo at the start of the timeline, when known. */
  bpm: number | null;
  tracks: MidiTrackInfo[];
}

/** What every `player.on()` callback receives. */
export interface MidiFrame {
  /** Last matching event of this frame. */
  event: MidiEvent;
  /** Every matching event of this frame, oldest first. */
  events: MidiEvent[];
  /** Transport position in milliseconds. */
  time: number;
  /** Milliseconds of timeline covered since the previous frame (0 while paused). */
  delta: number;
  /** Wall-clock milliseconds since the previous frame. */
  dt: number;
}

/** What `player.onFrame()` listeners and `fallback` callbacks receive. */
export type MidiTick = Omit<MidiFrame, 'event' | 'events'>;

/** One entry of `player.upcoming()`. */
export interface MidiUpcoming {
  event: MidiEvent;
  /** Milliseconds of timeline until it is played. */
  delay: number;
}
