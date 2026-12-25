// The only file that talks to the WebAssembly module built from crates/midi-core.
//
// Rust does the MIDI work: parsing, tempo maps, note pairing, filters, and deciding each frame
// which events have been reached. Results stay in WebAssembly memory and are read here through
// typed-array views, so a frame costs a few calls and no serialisation.
import type { MetaName, MidiEvent, MidiEventType, MidiTimeline, MidiTrackInfo } from './types';
import { WASM_BASE64 } from './wasm-bytes';

interface Exports {
  memory: WebAssembly.Memory;
  mc_alloc(len: number): number;
  mc_free(ptr: number, len: number): void;
  mc_new(): number;
  mc_drop(handle: number): void;
  mc_load_smf(handle: number, ptr: number, len: number, bpm: number): number;
  mc_begin_events(handle: number): void;
  mc_push_event(handle: number, time: number, kind: number, channel: number, a: number, b: number, duration: number, track: number): void;
  mc_finish_events(handle: number): void;
  mc_clear(handle: number): void;
  mc_error_ptr(handle: number): number;
  mc_error_len(handle: number): number;
  mc_event_count(handle: number): number;
  mc_duration(handle: number): number;
  mc_format(handle: number): number;
  mc_ticks_per_beat(handle: number): number;
  mc_bpm(handle: number): number;
  mc_track_count(handle: number): number;
  mc_track_note_count(handle: number, track: number): number;
  mc_track_name_ptr(handle: number, track: number): number;
  mc_track_name_len(handle: number, track: number): number;
  mc_column(handle: number, column: number): number;
  mc_blob_len(handle: number): number;
  mc_set_max_catch_up(handle: number, ms: number): void;
  mc_resync(handle: number, position: number, offset: number): void;
  mc_advance(handle: number, position: number, offset: number, running: number, looping: number): number;
  mc_fired_ptr(handle: number): number;
  mc_fired_len(handle: number): number;
  mc_live_ptr(handle: number): number;
  mc_live_len(handle: number): number;
  mc_push_live(handle: number, kind: number, channel: number, a: number, b: number): void;
  mc_push_live_raw(handle: number, ptr: number, len: number): number;
  mc_held_version(handle: number): number;
  mc_is_note_on(handle: number, note: number, channel: number): number;
  mc_active_notes(handle: number): number;
  mc_scratch_ptr(handle: number): number;
  mc_filter_new(handle: number): number;
  mc_filter_remove(handle: number, id: number): void;
  mc_filter_add(handle: number, id: number, field: number, value: number): void;
  mc_matches_ptr(handle: number, id: number): number;
  mc_matches_len(handle: number, id: number): number;
  mc_parse_note(ptr: number, len: number): number;
}

let instance: Exports | null = null;

/** Instantiates the module on first use. It is small enough to compile synchronously. */
function wasm(): Exports {
  if (!instance) {
    const binary = atob(WASM_BASE64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports as unknown as Exports;
  }
  return instance;
}

/** Event kinds, in the order of the Rust `Kind` enum. */
export const KINDS: MidiEventType[] = [
  'noteOn',
  'noteOff',
  'noteAftertouch',
  'controlChange',
  'programChange',
  'channelAftertouch',
  'pitchBend',
  'sysex',
  'meta',
];
export const KIND_INDEX = Object.fromEntries(KINDS.map((kind, index) => [kind, index])) as Record<MidiEventType, number>;

export const META_NAMES: Record<number, MetaName> = {
  0x00: 'sequenceNumber',
  0x01: 'text',
  0x02: 'copyright',
  0x03: 'trackName',
  0x04: 'instrumentName',
  0x05: 'lyrics',
  0x06: 'marker',
  0x07: 'cuePoint',
  0x20: 'channelPrefix',
  0x21: 'midiPort',
  0x2f: 'endOfTrack',
  0x51: 'setTempo',
  0x54: 'smpteOffset',
  0x58: 'timeSignature',
  0x59: 'keySignature',
  0x7f: 'sequencerSpecific',
};
export const META_TYPES = Object.fromEntries(Object.entries(META_NAMES).map(([type, name]) => [name, Number(type)])) as Record<string, number>;

/** Fields of `mc_filter_add`. */
export const FilterField = {
  kind: 0,
  note: 1,
  channel: 2,
  track: 3,
  controller: 4,
  meta: 5,
  channelOnly: 6,
  minNote: 7,
  maxNote: 8,
  minVelocity: 9,
  maxVelocity: 10,
} as const;

/** An event ready to hand to the Rust timeline builder. */
export interface RawEvent {
  time: number;
  kind: number;
  channel: number;
  a: number;
  b: number;
  duration: number;
  track: number;
}

const NO_TICK = 0xffffffff;
const NO_TRACK = 0xffff;
const NO_CHANNEL = 0xff;
const utf8 = new TextEncoder();

function decodeText(data: Uint8Array): string {
  let text = '';
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    for (let i = 0; i < data.length; i++) text += String.fromCharCode(data[i]); // Latin-1
  }
  return text.replace(/\0+/g, '').trim();
}

/** Copies bytes into WebAssembly memory for the duration of one call. */
function withBytes<T>(bytes: Uint8Array, call: (ptr: number, len: number) => T): T {
  const w = wasm();
  const ptr = w.mc_alloc(bytes.length);
  try {
    new Uint8Array(w.memory.buffer, ptr, bytes.length).set(bytes);
    return call(ptr, bytes.length);
  } finally {
    w.mc_free(ptr, bytes.length);
  }
}

/** Note number for a name such as "C4" or "kick", or null. Parsed by the Rust core. */
export function parseNoteName(name: string): number | null {
  const note = withBytes(utf8.encode(name), (ptr, len) => wasm().mc_parse_note(ptr, len));
  return note < 0 ? null : note;
}

// Frees the Rust side of players that were garbage collected without `free()`.
const registry =
  typeof FinalizationRegistry === 'undefined' ? null : new FinalizationRegistry<number>((handle) => wasm().mc_drop(handle));

const EMPTY_TIMELINE: MidiTimeline = { events: [], duration: 0, format: null, ticksPerBeat: null, bpm: null, tracks: [] };

/** One player's state inside the WebAssembly module. */
export class MidiCore {
  private readonly w = wasm();
  private handle = this.w.mc_new();
  private events: MidiEvent[] = [];
  private live: MidiEvent[] = [];
  /** The loaded timeline as plain objects, built once per load. */
  timeline: MidiTimeline = EMPTY_TIMELINE;

  constructor() {
    registry?.register(this, this.handle, this);
  }

  /** Parses a Standard MIDI File. Throws with the parser's reason when it is not one. */
  loadSmf(bytes: Uint8Array, bpm?: number): MidiTimeline {
    if (bpm !== undefined && !(bpm > 0)) throw new RangeError(`bpm must be a positive number, got ${bpm}.`);
    const failed = withBytes(bytes, (ptr, len) => this.w.mc_load_smf(this.handle, ptr, len, bpm ?? NaN));
    if (failed) {
      const message = new Uint8Array(this.w.memory.buffer, this.w.mc_error_ptr(this.handle), this.w.mc_error_len(this.handle));
      throw new Error(new TextDecoder().decode(message));
    }
    return this.materialize();
  }

  /** Builds a timeline from events in any order; the core sorts them and pairs the notes. */
  loadEvents(events: RawEvent[]): MidiTimeline {
    const { w, handle } = this;
    w.mc_begin_events(handle);
    for (const event of events) {
      w.mc_push_event(handle, event.time, event.kind, event.channel, event.a, event.b, event.duration, event.track);
    }
    w.mc_finish_events(handle);
    return this.materialize();
  }

  clear(): void {
    this.w.mc_clear(this.handle);
    this.events = [];
    this.timeline = EMPTY_TIMELINE;
  }

  /** Reads the timeline out of WebAssembly memory, column by column, into event objects. */
  private materialize(): MidiTimeline {
    const { w, handle } = this;
    const count = w.mc_event_count(handle);
    const buffer = w.memory.buffer;
    const column = (index: number): number => w.mc_column(handle, index);
    const times = new Float64Array(buffer, column(0), count);
    const durations = new Float64Array(buffer, column(1), count);
    const ticks = new Uint32Array(buffer, column(2), count);
    const dataStart = new Uint32Array(buffer, column(3), count);
    const dataLength = new Uint32Array(buffer, column(4), count);
    const tracks = new Uint16Array(buffer, column(5), count);
    const b = new Int16Array(buffer, column(6), count);
    const kinds = new Uint8Array(buffer, column(7), count);
    const channels = new Uint8Array(buffer, column(8), count);
    const a = new Uint8Array(buffer, column(9), count);
    const blob = new Uint8Array(buffer, column(10), w.mc_blob_len(handle));

    const events: MidiEvent[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const event: MidiEvent = { type: KINDS[kinds[i]], time: times[i] };
      if (ticks[i] !== NO_TICK) event.tick = ticks[i];
      if (tracks[i] !== NO_TRACK) event.track = tracks[i];
      if (channels[i] !== NO_CHANNEL) event.channel = channels[i];
      this.fill(event, kinds[i], a[i], b[i]);
      if (!Number.isNaN(durations[i])) event.duration = durations[i];
      if (kinds[i] >= 7) {
        // Copied out: views into WebAssembly memory do not survive the next allocation.
        const data = blob.slice(dataStart[i], dataStart[i] + dataLength[i]);
        if (data.length || kinds[i] === 7 || ticks[i] !== NO_TICK) event.data = data;
        if (kinds[i] === 8) {
          if (a[i] >= 0x01 && a[i] <= 0x0f) event.text = decodeText(data);
          else if (a[i] === 0x51 && data.length >= 3) event.bpm = 60000000 / (((data[0] << 16) | (data[1] << 8) | data[2]) || 500000);
          else if (a[i] === 0x58 && data.length >= 2) event.timeSignature = [data[0], 2 ** data[1]];
        }
      }
      events[i] = event;
    }

    const trackInfo: MidiTrackInfo[] = [];
    for (let index = 0, total = w.mc_track_count(handle); index < total; index++) {
      const info: MidiTrackInfo = { index, noteCount: w.mc_track_note_count(handle, index) };
      const length = w.mc_track_name_len(handle, index);
      if (length) info.name = new TextDecoder().decode(new Uint8Array(w.memory.buffer, w.mc_track_name_ptr(handle, index), length));
      trackInfo.push(info);
    }

    const format = w.mc_format(handle);
    const ticksPerBeat = w.mc_ticks_per_beat(handle);
    const bpm = w.mc_bpm(handle);
    this.events = events;
    this.timeline = {
      events,
      duration: w.mc_duration(handle),
      format: format < 0 ? null : format,
      ticksPerBeat: ticksPerBeat < 0 ? null : ticksPerBeat,
      bpm: Number.isNaN(bpm) ? null : bpm,
      tracks: trackInfo,
    };
    return this.timeline;
  }

  /** Sets the kind-specific fields of an event from the core's generic `a` and `b`. */
  private fill(event: MidiEvent, kind: number, a: number, b: number): void {
    switch (kind) {
      case 0:
      case 1:
        event.note = a;
        event.velocity = b;
        break;
      case 2:
        event.note = a;
        event.value = b;
        break;
      case 3:
        event.controller = a;
        event.value = b;
        break;
      case 4:
      case 5:
      case 6:
        event.value = b;
        break;
      case 8:
        event.metaType = a;
        event.meta = META_NAMES[a] ?? 'unknown';
        break;
    }
  }

  set maxCatchUp(ms: number) {
    this.w.mc_set_max_catch_up(this.handle, ms);
  }

  /** Points the scheduler at a position without firing anything. */
  resync(position: number, offset: number): void {
    this.w.mc_resync(this.handle, position, offset);
  }

  /**
   * Advances one frame and returns the milliseconds of timeline covered. What was reached is
   * then available through `firedCount`, `eventAt` and `matches` until the next call.
   */
  advance(position: number, offset: number, running: boolean, looping: boolean): number {
    const { w, handle } = this;
    const delta = w.mc_advance(handle, position, offset, running ? 1 : 0, looping ? 1 : 0);
    const liveCount = w.mc_live_len(handle);
    if (liveCount || this.live.length) {
      const packed = new Int32Array(w.memory.buffer, w.mc_live_ptr(handle), liveCount * 4);
      this.live = [];
      for (let i = 0; i < liveCount; i++) {
        const kind = packed[i * 4];
        const event: MidiEvent = { type: KINDS[kind], time: position, live: true };
        if (packed[i * 4 + 1] !== NO_CHANNEL) event.channel = packed[i * 4 + 1];
        this.fill(event, kind, packed[i * 4 + 2], packed[i * 4 + 3]);
        this.live.push(event);
      }
    }
    return delta;
  }

  /** How many events the last `advance` reached. */
  get firedCount(): number {
    return this.w.mc_fired_len(this.handle);
  }

  /** Every event of the last `advance`, oldest first. */
  fired(): MidiEvent[] {
    return this.collect(this.w.mc_fired_ptr(this.handle), this.w.mc_fired_len(this.handle));
  }

  /** The events of the last `advance` that matched a filter. */
  matches(filter: number): MidiEvent[] {
    const count = this.w.mc_matches_len(this.handle, filter);
    return count ? this.collect(this.w.mc_matches_ptr(this.handle, filter), count) : NONE;
  }

  private collect(ptr: number, count: number): MidiEvent[] {
    const indices = new Uint32Array(this.w.memory.buffer, ptr, count);
    const out: MidiEvent[] = new Array(count);
    const timelineLength = this.events.length;
    for (let i = 0; i < count; i++) {
      const index = indices[i];
      out[i] = index < timelineLength ? this.events[index] : this.live[index - timelineLength];
    }
    return out;
  }

  /** Queues an event as if it had just been played; it arrives with the next `advance`. */
  pushLive(kind: number, channel: number, a: number, b: number): void {
    this.w.mc_push_live(this.handle, kind, channel, a, b);
  }

  /** Queues a raw MIDI message from a keyboard. False when it carried nothing to act on. */
  pushLiveRaw(message: Uint8Array): boolean {
    return withBytes(message, (ptr, len) => this.w.mc_push_live_raw(this.handle, ptr, len)) === 1;
  }

  /** Increases whenever the set of held notes changes. */
  get heldVersion(): number {
    return this.w.mc_held_version(this.handle);
  }

  isNoteOn(note: number, channel?: number): boolean {
    return this.w.mc_is_note_on(this.handle, note, channel ?? -1) === 1;
  }

  /** Note numbers currently held on any channel, ascending. */
  activeNotes(): number[] {
    const count = this.w.mc_active_notes(this.handle);
    return Array.from(new Uint8Array(this.w.memory.buffer, this.w.mc_scratch_ptr(this.handle), count));
  }

  /** Registers a filter and returns its id. `narrow` is called with a function that adds criteria. */
  addFilter(narrow: (add: (field: number, value: number) => void) => void): number {
    const id = this.w.mc_filter_new(this.handle);
    narrow((field, value) => this.w.mc_filter_add(this.handle, id, field, value));
    return id;
  }

  removeFilter(id: number): void {
    this.w.mc_filter_remove(this.handle, id);
  }

  /** Releases the Rust side. The object must not be used afterwards. */
  free(): void {
    if (!this.handle) return;
    registry?.unregister(this);
    this.w.mc_drop(this.handle);
    this.handle = 0;
  }
}

const NONE: MidiEvent[] = [];
