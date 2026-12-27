import { parseNote } from './notes.js';
import { pairNotes, parseMidi, type ParseOptions } from './parseMidi.js';
import type { MidiEvent, MidiEventInput, MidiEventType, MidiTimeline, MidiTrackInfo } from './types.js';

/** An object from the `midifile` package (anything with its `getEvents()`). */
export interface MidiFileLike {
  getEvents(): Array<{
    type: number;
    subtype?: number;
    channel?: number;
    param1?: number;
    param2?: number;
    playTime?: number;
    track?: number;
    data?: ArrayLike<number>;
  }>;
}

/** A `Midi` object from `@tonejs/midi`, or its `toJSON()` output. */
export interface ToneMidiLike {
  header?: { tempos?: Array<{ bpm: number }> };
  tracks: Array<{
    name?: string;
    channel?: number;
    notes: Array<{ midi: number; time: number; duration?: number; velocity?: number }>;
    controlChanges?: Record<string, Array<{ number: number; value: number; time: number }>>;
  }>;
}

/** Anything that can be turned into a timeline without I/O. */
export type MidiSource =
  | ArrayBuffer
  | ArrayBufferView
  | MidiTimeline
  | MidiEventInput[]
  | MidiFileLike
  | ToneMidiLike;

/** Anything `player.load()` accepts: a source, or something to fetch one from. */
export type MidiLoadable = MidiSource | string | URL | Blob | Response | Promise<MidiSource | Blob | Response>;

const LEGACY_SUBTYPES: Record<number, MidiEventType> = {
  0x8: 'noteOff',
  0x9: 'noteOn',
  0xa: 'noteAftertouch',
  0xb: 'controlChange',
  0xc: 'programChange',
  0xd: 'channelAftertouch',
  0xe: 'pitchBend',
};

/** Maps a `midifile`-style subtype number (8 = noteOff, 9 = noteOn, ...) to an event type. */
export function legacySubtype(subtype: number): MidiEventType | undefined {
  return LEGACY_SUBTYPES[subtype];
}

/**
 * Builds a timeline from hand-written events. `type` defaults to "noteOn", `velocity` to 100 and
 * `channel` to 0. A noteOn with a `duration` gets its noteOff generated, so give either a
 * duration or explicit noteOff events, not both.
 */
export function createTimeline(
  input: MidiEventInput[],
  info: Partial<Pick<MidiTimeline, 'format' | 'ticksPerBeat' | 'bpm' | 'tracks'>> = {},
): MidiTimeline {
  const events: MidiEvent[] = [];
  // Where a generated noteOff goes among events at the same time: first, so a note that is
  // struck again the moment it ends is released and then held, not held and then released.
  // The noteOff of a note without length goes last, after its own noteOn.
  const rank = new Map<MidiEvent, number>();
  for (const raw of input) {
    const { note: noteSpec, ...rest } = raw;
    const event: MidiEvent = { ...rest, type: raw.type ?? 'noteOn', time: raw.time ?? 0 };
    if (!Number.isFinite(event.time)) throw new TypeError(`Event time must be a number of milliseconds, got ${raw.time}.`);
    const note = noteSpec === undefined ? null : parseNote(noteSpec);
    if (note !== null) event.note = note;
    if (event.type === 'noteOn' || event.type === 'noteOff') {
      if (note === null) throw new TypeError(`Event at ${event.time}ms has no valid note (got ${String(noteSpec)}).`);
      event.channel ??= 0;
      event.velocity ??= event.type === 'noteOn' ? 100 : 0;
    }
    events.push(event);
    if (event.type === 'noteOn' && event.duration !== undefined) {
      const off: MidiEvent = {
        type: 'noteOff',
        time: event.time + event.duration,
        note: event.note,
        channel: event.channel,
        velocity: 0,
        ...(event.track !== undefined ? { track: event.track } : null),
      };
      rank.set(off, event.duration > 0 ? 0 : 2);
      events.push(off);
    }
  }
  events.sort((a, b) => a.time - b.time || (rank.get(a) ?? 1) - (rank.get(b) ?? 1));
  pairNotes(events);
  return {
    events,
    duration: events.length ? events[events.length - 1].time : 0,
    format: info.format ?? null,
    ticksPerBeat: info.ticksPerBeat ?? null,
    bpm: info.bpm ?? null,
    tracks: info.tracks ?? [],
  };
}

function fromMidiFile(source: MidiFileLike): MidiTimeline {
  const events: MidiEventInput[] = [];
  for (const raw of source.getEvents()) {
    const base = { time: raw.playTime ?? 0, ...(raw.track !== undefined ? { track: raw.track } : null) };
    if (raw.type === 0x8) {
      const type = legacySubtype(raw.subtype ?? -1);
      if (!type) continue;
      const a = raw.param1 ?? 0;
      const b = raw.param2 ?? 0;
      const channel = raw.channel ?? 0;
      if (type === 'noteOn' || type === 'noteOff') {
        events.push({ ...base, type: type === 'noteOn' && b === 0 ? 'noteOff' : type, channel, note: a, velocity: b });
      } else if (type === 'noteAftertouch') events.push({ ...base, type, channel, note: a, value: b });
      else if (type === 'controlChange') events.push({ ...base, type, channel, controller: a, value: b });
      else if (type === 'pitchBend') events.push({ ...base, type, channel, value: ((b << 7) | a) - 8192 });
      else events.push({ ...base, type, channel, value: a });
    } else if (raw.type === 0xff) {
      const event: MidiEventInput = { ...base, type: 'meta', metaType: raw.subtype, meta: 'unknown' };
      if (raw.data) event.data = Uint8Array.from(raw.data);
      events.push(event);
    }
  }
  return createTimeline(events);
}

function fromTone(source: ToneMidiLike): MidiTimeline {
  const events: MidiEventInput[] = [];
  const tracks: MidiTrackInfo[] = [];
  source.tracks.forEach((track, index) => {
    const channel = track.channel ?? 0;
    tracks.push({ index, noteCount: track.notes.length, ...(track.name ? { name: track.name } : null) });
    for (const note of track.notes) {
      events.push({
        type: 'noteOn',
        time: note.time * 1000,
        duration: (note.duration ?? 0) * 1000,
        note: note.midi,
        velocity: Math.round((note.velocity ?? 0.8) * 127),
        channel,
        track: index,
      });
    }
    for (const changes of Object.values(track.controlChanges ?? {})) {
      for (const cc of changes) {
        events.push({
          type: 'controlChange',
          time: cc.time * 1000,
          controller: cc.number,
          value: Math.round(cc.value * 127),
          channel,
          track: index,
        });
      }
    }
  });
  return createTimeline(events, { tracks, bpm: source.header?.tempos?.[0]?.bpm ?? null });
}

function isTimeline(value: object): value is MidiTimeline {
  const candidate = value as Partial<MidiTimeline>;
  return Array.isArray(candidate.events) && typeof candidate.duration === 'number';
}

/**
 * Turns any supported in-memory source into a timeline: SMF bytes, an array of events,
 * a `midifile` instance, a `@tonejs/midi` object, or a timeline (returned as is).
 * `options.bpm` only applies to SMF bytes; the other sources already carry their times.
 */
export function toTimeline(source: MidiSource, options: ParseOptions = {}): MidiTimeline {
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) return parseMidi(source, options);
  if (Array.isArray(source)) return createTimeline(source);
  if (source && typeof source === 'object') {
    if (isTimeline(source)) return source;
    if (typeof (source as MidiFileLike).getEvents === 'function') return fromMidiFile(source as MidiFileLike);
    const tracks = (source as ToneMidiLike).tracks;
    if (Array.isArray(tracks) && tracks.every((track) => Array.isArray(track?.notes))) {
      return fromTone(source as ToneMidiLike);
    }
  }
  throw new TypeError(
    'Unsupported MIDI source. Pass SMF bytes (ArrayBuffer or typed array), an array of events, ' +
      'a midifile instance, a @tonejs/midi object, or a timeline.',
  );
}

/** Like `toTimeline`, but also accepts a URL, Blob / File, Response, or a promise of any source. */
export async function loadMidi(source: MidiLoadable, options: ParseOptions = {}): Promise<MidiTimeline> {
  let resolved = await source;
  if (typeof resolved === 'string' || resolved instanceof URL) {
    const response = await fetch(resolved);
    if (!response.ok) throw new Error(`Could not load MIDI from ${resolved}: HTTP ${response.status}.`);
    resolved = response;
  }
  if (typeof Response !== 'undefined' && resolved instanceof Response) resolved = await resolved.arrayBuffer();
  else if (typeof Blob !== 'undefined' && resolved instanceof Blob) resolved = await resolved.arrayBuffer();
  return toTimeline(resolved as MidiSource, options);
}
