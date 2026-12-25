import { KIND_INDEX, type MidiCore, type RawEvent } from './core';
import { legacySubtype, parseNote } from './filter';
import type { MidiEventInput, MidiTimeline } from './types';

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
 * "noteOn", `velocity` to 100 and `channel` to 0. Meta and sysex payloads are not carried over.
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
      raw.a = input.metaType ?? 0;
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

/**
 * Loads a timeline that already exists, such as another player's. The core only takes what it
 * schedules by, so everything else the timeline knows is put back on the result afterwards.
 */
function fromTimeline(core: MidiCore, source: MidiTimeline): MidiTimeline {
  // Sorted here (the sort is stable, like the core's) so both sides agree on the order.
  const events = [...source.events].sort((a, b) => a.time - b.time);
  // Note-offs are already in the list, so durations must not generate a second set.
  const loaded = core.loadEvents(events.map((event) => toRaw({ ...event, duration: undefined })));
  loaded.events.forEach((event, index) => {
    const from = events[index];
    if (from.tick !== undefined) event.tick = from.tick;
    if (from.data !== undefined) event.data = from.data;
    if (from.text !== undefined) event.text = from.text;
    if (from.bpm !== undefined) event.bpm = from.bpm;
    if (from.timeSignature !== undefined) event.timeSignature = from.timeSignature;
    if (from.meta !== undefined) event.meta = from.meta;
  });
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
  if (Array.isArray(source)) return core.loadEvents(source.map(toRaw));
  if (source && typeof source === 'object') {
    const timeline = source as Partial<MidiTimeline>;
    if (Array.isArray(timeline.events) && typeof timeline.duration === 'number') return fromTimeline(core, source as MidiTimeline);
    if (typeof (source as MidiFileLike).getEvents === 'function') return core.loadEvents(fromMidiFile(source as MidiFileLike).map(toRaw));
    const tone = source as ToneMidiLike;
    if (Array.isArray(tone.tracks) && tone.tracks.every((track) => Array.isArray(track?.notes))) {
      const loaded = core.loadEvents(fromTone(tone).map(toRaw));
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
