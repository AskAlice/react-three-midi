import { KIND_INDEX, META_TYPES, type MidiCore, type RawEvent } from './core';
import { legacySubtype, parseNote } from './filter';
import type { MidiEvent, MidiEventInput, MidiTimeline } from './types';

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
export type MidiSource = ArrayBuffer | ArrayBufferView | MidiTimeline | MidiEventInput[] | MidiFileLike | ToneMidiLike;

/** Anything `player.load()` accepts: a source, or something to fetch one from. */
export type MidiLoadable = MidiSource | string | URL | Blob | Response | Promise<MidiSource | Blob | Response>;

/**
 * Turns a hand-written event into what the core's timeline builder takes. `type` defaults to
 * "noteOn", `velocity` to 100 and `channel` to 0. A meta event may say its kind by name alone
 * (`meta: 'setTempo'`). What a meta or sysex event carries (`bpm`, `timeSignature`, `text`,
 * `data`) is not for the core: `loadSource` puts it back on the events of the timeline.
 */
export function toRaw(input: MidiEventInput): RawEvent {
  const type = input.type ?? 'noteOn';
  const time = input.time ?? 0;
  if (!Number.isFinite(time)) throw new TypeError(`Event time must be a number of milliseconds, got ${input.time}.`);
  const raw: RawEvent = { time, kind: KIND_INDEX[type], channel: input.channel ?? -1, a: 0, b: 0, duration: NaN, track: input.track ?? -1 };
  if (raw.kind === undefined) throw new TypeError(`Unknown MIDI event type "${type}".`);
  const note = input.note === undefined ? null : parseNote(input.note);
  switch (type) {
    case 'noteOn':
    case 'noteOff':
      if (note === null) throw new TypeError(`Event at ${time}ms has no valid note (got ${String(input.note)}).`);
      raw.a = note;
      raw.b = input.velocity ?? (type === 'noteOn' ? 100 : 0);
      raw.channel = input.channel ?? 0;
      if (type === 'noteOn' && input.duration !== undefined) raw.duration = input.duration;
      break;
    case 'noteAftertouch':
      raw.a = note ?? 0;
      raw.b = input.value ?? 0;
      break;
    case 'controlChange':
      raw.a = input.controller ?? 0;
      raw.b = input.value ?? 0;
      break;
    case 'meta':
      raw.a = input.metaType ?? (input.meta === undefined ? undefined : META_TYPES[input.meta]) ?? 0;
      break;
    default:
      raw.b = input.value ?? 0;
  }
  return raw;
}

function fromMidiFile(source: MidiFileLike): MidiEventInput[] {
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
      events.push({ ...base, type: 'meta', metaType: raw.subtype });
    }
  }
  return events;
}

function fromTone(source: ToneMidiLike): MidiEventInput[] {
  const events: MidiEventInput[] = [];
  source.tracks.forEach((track, index) => {
    const channel = track.channel ?? 0;
    for (const note of track.notes) {
      events.push({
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
        events.push({ type: 'controlChange', time: cc.time * 1000, controller: cc.number, value: Math.round(cc.value * 127), channel, track: index });
      }
    }
  });
  return events;
}

/** An event on its way into the core, with the event it was written as. */
interface Entry {
  raw: RawEvent;
  /** Where it goes among events at the same time, as in the core's timeline builder. */
  rank: number;
  /** Null for a note-off that was generated from a duration. */
  from: MidiEventInput | null;
}

/**
 * Loads events into the core and puts back on the result what the core does not hold: the tempo
 * of a tempo event, a time signature, text, raw bytes, ticks. Without these, hand-written tempo
 * and time signature events could not say where the bars and beats are.
 *
 * To know which event of the result came from which entry, the events are put in their final
 * order here: by time, and at the same time by rank. The core's sort is stable and then has
 * nothing left to move.
 */
function loadEntries(core: MidiCore, entries: Entry[]): MidiTimeline {
  // The core tells -0 from 0 when it sorts; here they are the same moment.
  for (const entry of entries) entry.raw.time += 0;
  entries.sort((a, b) => a.raw.time - b.raw.time || a.rank - b.rank);
  const loaded = core.loadEvents(entries.map((entry) => entry.raw));
  loaded.events.forEach((event: MidiEvent, index) => {
    const from = entries[index].from;
    if (!from) return;
    if (from.tick !== undefined) event.tick = from.tick;
    if (from.data !== undefined) event.data = from.data;
    if (from.text !== undefined) event.text = from.text;
    if (from.bpm !== undefined) event.bpm = from.bpm;
    if (from.timeSignature !== undefined) event.timeSignature = from.timeSignature;
    if (from.meta !== undefined) event.meta = from.meta;
  });
  return loaded;
}

/**
 * Builds a timeline from hand-written events. A noteOn with a `duration` gets its noteOff
 * generated, so give either a duration or explicit noteOff events, not both.
 */
function fromEvents(core: MidiCore, inputs: MidiEventInput[]): MidiTimeline {
  const entries: Entry[] = [];
  for (const input of inputs) {
    const raw = toRaw(input);
    const duration = raw.duration;
    raw.duration = NaN;
    entries.push({ raw, rank: 1, from: input });
    // The note-off goes first among events at its time, so a note that is struck again the
    // moment it ends is released and then held. The note-off of a note without length follows
    // its own note-on.
    if (Number.isFinite(duration)) {
      entries.push({ raw: { ...raw, time: raw.time + duration, kind: KIND_INDEX.noteOff, b: 0 }, rank: duration > 0 ? 0 : 2, from: null });
    }
  }
  return loadEntries(core, entries);
}

/**
 * Loads a timeline that already exists, such as another player's. The core only takes what it
 * schedules by, so everything else the timeline knows is put back on the result afterwards.
 */
function fromTimeline(core: MidiCore, source: MidiTimeline): MidiTimeline {
  // Note-offs are already in the list, so durations must not generate a second set.
  const loaded = loadEntries(
    core,
    source.events.map((event) => ({ raw: toRaw({ ...event, duration: undefined }), rank: 1, from: event })),
  );
  loaded.format = source.format ?? null;
  loaded.ticksPerBeat = source.ticksPerBeat ?? null;
  loaded.bpm = source.bpm ?? null;
  loaded.tracks = (source.tracks ?? []).map((track) => ({ ...track }));
  return loaded;
}

/**
 * Loads any in-memory source into a core and returns the resulting timeline: SMF bytes, an
 * array of events, a `midifile` instance, a `@tonejs/midi` object, or another timeline.
 * `bpm` only applies to SMF bytes; the other sources already carry their times.
 */
export function loadSource(core: MidiCore, source: MidiSource, bpm?: number): MidiTimeline {
  if (source instanceof ArrayBuffer) return core.loadSmf(new Uint8Array(source), bpm);
  if (ArrayBuffer.isView(source)) return core.loadSmf(new Uint8Array(source.buffer, source.byteOffset, source.byteLength), bpm);
  if (Array.isArray(source)) return fromEvents(core, source);
  if (source && typeof source === 'object') {
    const timeline = source as Partial<MidiTimeline>;
    if (Array.isArray(timeline.events) && typeof timeline.duration === 'number') return fromTimeline(core, source as MidiTimeline);
    if (typeof (source as MidiFileLike).getEvents === 'function') return fromEvents(core, fromMidiFile(source as MidiFileLike));
    const tone = source as ToneMidiLike;
    if (Array.isArray(tone.tracks) && tone.tracks.every((track) => Array.isArray(track?.notes))) {
      const loaded = fromEvents(core, fromTone(tone));
      loaded.bpm = tone.header?.tempos?.[0]?.bpm ?? null;
      loaded.tracks = tone.tracks.map((track, index) => ({ index, noteCount: track.notes.length, ...(track.name ? { name: track.name } : null) }));
      return loaded;
    }
  }
  throw new TypeError(
    'Unsupported MIDI source. Pass SMF bytes (ArrayBuffer or typed array), an array of events, ' +
      'a midifile instance, a @tonejs/midi object, or a timeline.',
  );
}

/** Fetches or reads whatever stands between a loadable and an in-memory source. */
export async function resolveSource(source: MidiLoadable): Promise<MidiSource> {
  let resolved = await source;
  if (typeof resolved === 'string' || resolved instanceof URL) {
    const response = await fetch(resolved);
    if (!response.ok) throw new Error(`Could not load MIDI from ${resolved}: HTTP ${response.status}.`);
    resolved = response;
  }
  if (typeof Response !== 'undefined' && resolved instanceof Response) return resolved.arrayBuffer();
  if (typeof Blob !== 'undefined' && resolved instanceof Blob) return resolved.arrayBuffer();
  return resolved as MidiSource;
}
