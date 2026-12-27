import type { MetaName, MidiEvent, MidiTimeline, MidiTrackInfo } from './types.js';

export interface ParseOptions {
  /**
   * Play the file at this constant tempo and ignore the tempo events inside it.
   * Handy for loops exported without tempo information.
   */
  bpm?: number;
}

const META_NAMES: Record<number, MetaName> = {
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

const DEFAULT_US_PER_BEAT = 500000; // 120 bpm, the SMF default
// A time signature stores its denominator as a power of two: 2 is a quarter note, 3 an eighth.
// 7, a 128th note, is as far as music goes; a byte beyond it (2 to the 64th, say) is not a
// denominator, and is left for the reader of `data` rather than turned into a number.
const MAX_DENOMINATOR_POWER = 7;

function toBytes(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return new Uint8Array(input);
}

function tag(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

function u32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

function u16(bytes: Uint8Array, at: number): number {
  return (bytes[at] << 8) | bytes[at + 1];
}

function decodeText(data: Uint8Array): string {
  let text = '';
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    // Most pre-Unicode files are Latin-1.
    for (let i = 0; i < data.length; i++) text += String.fromCharCode(data[i]);
  }
  // Some sequencers pad or terminate text with NUL bytes.
  return text.replace(/\0+/g, '').trim();
}

/** Unwraps RIFF-MIDI (.rmi) and skips any junk in front of the header chunk. */
function findHeader(bytes: Uint8Array): { bytes: Uint8Array; at: number } {
  if (bytes.length >= 20 && tag(bytes, 0) === 'RIFF' && tag(bytes, 8) === 'RMID') {
    let at = 12;
    while (at + 8 <= bytes.length) {
      const size = bytes[at + 4] | (bytes[at + 5] << 8) | (bytes[at + 6] << 16) | (bytes[at + 7] << 24);
      if (tag(bytes, at) === 'data') {
        bytes = bytes.subarray(at + 8, at + 8 + size);
        break;
      }
      at += 8 + size + (size & 1);
    }
  }
  const limit = Math.min(bytes.length - 14, 1024);
  for (let at = 0; at <= limit; at++) {
    if (bytes[at] === 0x4d && tag(bytes, at) === 'MThd') return { bytes, at };
  }
  throw new Error('Not a MIDI file: no "MThd" header found.');
}

function parseTrack(bytes: Uint8Array, start: number, end: number, track: number): MidiEvent[] {
  const events: MidiEvent[] = [];
  let at = start;
  let tick = 0;
  let running = 0;

  const vlq = (): number => {
    let value = 0;
    for (let i = 0; i < 4 && at < end; i++) {
      const byte = bytes[at++];
      value = (value << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) break;
    }
    return value;
  };

  while (at < end) {
    tick += vlq();
    if (at >= end) break;

    let status = bytes[at];
    if (status & 0x80) at++;
    else if (running) status = running;
    else break; // data byte with no status to apply it to: the track is corrupt from here on

    if (status === 0xff) {
      const metaType = bytes[at++];
      const length = vlq();
      const data = bytes.subarray(at, Math.min(at + length, end));
      at += length;
      const event: MidiEvent = {
        type: 'meta',
        time: 0,
        tick,
        track,
        meta: META_NAMES[metaType] ?? 'unknown',
        metaType,
        data,
      };
      if (metaType >= 0x01 && metaType <= 0x0f) event.text = decodeText(data);
      else if (metaType === 0x51 && data.length >= 3) {
        event.bpm = 60000000 / (((data[0] << 16) | (data[1] << 8) | data[2]) || DEFAULT_US_PER_BEAT);
      } else if (metaType === 0x58 && data.length >= 2 && data[1] <= MAX_DENOMINATOR_POWER) {
        event.timeSignature = [data[0], 2 ** data[1]];
      }
      events.push(event);
      if (metaType === 0x2f) break;
    } else if (status === 0xf0 || status === 0xf7) {
      const length = vlq();
      events.push({ type: 'sysex', time: 0, tick, track, data: bytes.subarray(at, Math.min(at + length, end)) });
      at += length;
    } else if (status >= 0xf0) {
      break; // system common / realtime bytes do not belong in a file
    } else {
      running = status;
      const kind = status >> 4;
      const channel = status & 0x0f;
      const a = bytes[at++] & 0x7f;
      const b = kind === 0xc || kind === 0xd ? 0 : bytes[at++] & 0x7f;
      if (at > end) break;
      const event: MidiEvent = { type: 'noteOn', time: 0, tick, track, channel };
      switch (kind) {
        case 0x8:
          event.type = 'noteOff';
          event.note = a;
          event.velocity = b;
          break;
        case 0x9:
          // A note-on with velocity 0 is how many files and keyboards say "note off".
          event.type = b === 0 ? 'noteOff' : 'noteOn';
          event.note = a;
          event.velocity = b;
          break;
        case 0xa:
          event.type = 'noteAftertouch';
          event.note = a;
          event.value = b;
          break;
        case 0xb:
          event.type = 'controlChange';
          event.controller = a;
          event.value = b;
          break;
        case 0xc:
          event.type = 'programChange';
          event.value = a;
          break;
        case 0xd:
          event.type = 'channelAftertouch';
          event.value = a;
          break;
        default:
          event.type = 'pitchBend';
          event.value = ((b << 7) | a) - 8192;
      }
      events.push(event);
    }
  }
  return events;
}

/**
 * Fills in `time` for events that are already sorted by tick. Each time is computed from the
 * start of its tempo segment rather than accumulated event by event, so rounding never adds up.
 */
function assignTimes(events: MidiEvent[], toMs: (ticks: number, usPerBeat: number) => number, fixedTempo: boolean): void {
  let usPerBeat = DEFAULT_US_PER_BEAT;
  let segmentTick = 0;
  let segmentTime = 0;
  for (const event of events) {
    const tick = event.tick as number;
    event.time = segmentTime + toMs(tick - segmentTick, usPerBeat);
    if (!fixedTempo && event.metaType === 0x51 && event.bpm) {
      usPerBeat = 60000000 / event.bpm;
      segmentTick = tick;
      segmentTime = event.time;
    }
  }
}

/** Sets `duration` on each noteOn that has a matching noteOff. Expects events sorted by time. */
export function pairNotes(events: MidiEvent[]): void {
  const open = new Map<number, MidiEvent[]>();
  for (const event of events) {
    if (event.type !== 'noteOn' && event.type !== 'noteOff') continue;
    const key = ((event.track ?? 0) << 11) | ((event.channel ?? 0) << 7) | (event.note ?? 0);
    if (event.type === 'noteOn') {
      const stack = open.get(key);
      if (stack) stack.push(event);
      else open.set(key, [event]);
    } else {
      const started = open.get(key)?.shift();
      if (started) started.duration = event.time - started.time;
    }
  }
}

/**
 * Parses a Standard MIDI File (format 0, 1 or 2, optionally RIFF-wrapped) into a timeline
 * whose events carry their playback time in milliseconds.
 */
export function parseMidi(input: ArrayBuffer | ArrayBufferView, options: ParseOptions = {}): MidiTimeline {
  const located = findHeader(toBytes(input));
  const bytes = located.bytes;
  let at = located.at;

  const headerLength = u32(bytes, at + 4);
  const format = u16(bytes, at + 8);
  const division = u16(bytes, at + 12);
  at += 8 + headerLength;

  // Division is either ticks per quarter note, or (high bit set) SMPTE frames and ticks per frame.
  const smpte = (division & 0x8000) !== 0;
  let ticksPerBeat: number | null = null;
  let toMs: (ticks: number, usPerBeat: number) => number;
  if (smpte) {
    const fps = 256 - (division >> 8);
    const ticksPerSecond = (fps === 29 ? 29.97 : fps) * ((division & 0xff) || 1);
    toMs = (ticks) => (ticks * 1000) / ticksPerSecond;
  } else {
    const resolution = division || 96;
    ticksPerBeat = resolution;
    toMs = (ticks, usPerBeat) => (ticks * usPerBeat) / (resolution * 1000);
  }
  if (options.bpm !== undefined && !(options.bpm > 0)) {
    throw new RangeError(`bpm must be a positive number, got ${options.bpm}.`);
  }
  const fixedTempo = smpte || options.bpm !== undefined;
  if (options.bpm !== undefined && !smpte) {
    const usPerBeat = 60000000 / options.bpm;
    const base = toMs;
    toMs = (ticks) => base(ticks, usPerBeat);
  }

  const perTrack: MidiEvent[][] = [];
  while (at + 8 <= bytes.length) {
    const id = tag(bytes, at);
    const length = u32(bytes, at + 4);
    const start = at + 8;
    const end = Math.min(start + length, bytes.length);
    if (id === 'MTrk') perTrack.push(parseTrack(bytes, start, end, perTrack.length));
    at = start + length;
  }
  if (perTrack.length === 0) throw new Error('MIDI file contains no tracks.');

  let events: MidiEvent[];
  if (format === 2) {
    // Format 2 tracks are independent sequences, each with its own tempo.
    for (const track of perTrack) assignTimes(track, toMs, fixedTempo);
    events = perTrack.flat().sort((a, b) => a.time - b.time);
  } else {
    // Formats 0 and 1 share one tempo map across every track.
    events = perTrack.flat().sort((a, b) => (a.tick as number) - (b.tick as number));
    assignTimes(events, toMs, fixedTempo);
  }
  pairNotes(events);

  const tracks: MidiTrackInfo[] = perTrack.map((track, index) => {
    let noteCount = 0;
    for (const event of track) if (event.type === 'noteOn') noteCount++;
    const info: MidiTrackInfo = { index, noteCount };
    const name = track.find((event) => event.meta === 'trackName')?.text;
    if (name) info.name = name;
    return info;
  });

  const firstTempo = events.find((event) => event.meta === 'setTempo' && event.time === 0);
  return {
    events,
    duration: events.length ? events[events.length - 1].time : 0,
    format,
    ticksPerBeat,
    bpm: smpte ? null : (options.bpm ?? firstTempo?.bpm ?? 120),
    tracks,
  };
}
