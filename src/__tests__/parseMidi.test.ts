import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { parseMidi } from '../core/parseMidi.js';
import { END, smf, tempo, text, vlq } from './smf.js';

const drums = new Uint8Array(readFileSync(new URL('../../examples/shared/drums.mid', import.meta.url)));

describe('parseMidi', () => {
  it('reads the demo drum loop', () => {
    const timeline = parseMidi(drums);
    expect(timeline.format).toBe(0);
    expect(timeline.ticksPerBeat).toBe(96);
    expect(timeline.bpm).toBe(120);
    expect(timeline.duration).toBe(384500);
    const count = (type: string, note: number) => timeline.events.filter((e) => e.type === type && e.note === note).length;
    expect(count('noteOn', 36)).toBe(277);
    expect(count('noteOff', 36)).toBe(277);
    expect(count('noteOn', 40)).toBe(164);
    expect(count('noteOn', 41)).toBe(92);
    expect(count('noteOn', 42)).toBe(12);
    // Its track name is a single NUL byte, which must not surface as a name.
    expect(timeline.tracks).toEqual([{ index: 0, noteCount: 545 }]);
  });

  it('agrees with the midifile package on every channel event', () => {
    const MidiFile = createRequire(import.meta.url)('midifile');
    const reference = new MidiFile(drums.buffer.slice(drums.byteOffset, drums.byteOffset + drums.byteLength))
      .getEvents()
      .filter((e: { type: number }) => e.type === 8);
    const ours = parseMidi(drums).events.filter((e) => e.type !== 'meta');
    expect(ours).toHaveLength(reference.length);
    reference.forEach((expected: { playTime: number; param1: number; subtype: number }, index: number) => {
      expect(ours[index].time).toBeCloseTo(expected.playTime, 6);
      expect(ours[index].note).toBe(expected.param1);
      expect(ours[index].type).toBe(expected.subtype === 9 ? 'noteOn' : 'noteOff');
    });
  });

  it('applies a tempo override exactly, fractional ticks included', () => {
    // 174 bpm on a 96-tick file is 139.2 ticks per beat at 120: not representable in the header.
    const timeline = parseMidi(drums, { bpm: 174 });
    expect(timeline.bpm).toBe(174);
    expect(timeline.duration).toBeCloseTo((384500 * 120) / 174, 6);
  });

  it('rejects a tempo override that is not positive', () => {
    expect(() => parseMidi(drums, { bpm: 0 })).toThrow(RangeError);
  });

  it('handles running status and note-on with velocity 0', () => {
    const file = smf(0, 480, [
      [
        [0, 0x90, 60, 100],
        [480, 62, 90], // running status: still note-on
        [480, 60, 0], // velocity 0: note-off for 60
        [0, 62, 0],
        [0, ...END],
      ],
    ]);
    const events = parseMidi(file).events.filter((e) => e.type !== 'meta');
    expect(events.map((e) => [e.type, e.note, e.time])).toEqual([
      ['noteOn', 60, 0],
      ['noteOn', 62, 500],
      ['noteOff', 60, 1000],
      ['noteOff', 62, 1000],
    ]);
    expect(events[0].duration).toBe(1000);
    expect(events[1].duration).toBe(500);
  });

  it('follows tempo changes', () => {
    const file = smf(0, 480, [
      [
        [0, ...tempo(120)],
        [480, 0x90, 60, 100], // one beat at 120 bpm = 500 ms
        [0, ...tempo(60)],
        [480, 0x80, 60, 0], // one beat at 60 bpm = 1000 ms
        [0, ...END],
      ],
    ]);
    const timeline = parseMidi(file);
    const notes = timeline.events.filter((e) => e.type === 'noteOn' || e.type === 'noteOff');
    expect(notes.map((e) => e.time)).toEqual([500, 1500]);
    expect(timeline.events.filter((e) => e.meta === 'setTempo').map((e) => Math.round(e.bpm as number))).toEqual([120, 60]);
  });

  it('merges format 1 tracks under the tempo map of the conductor track', () => {
    const file = smf(1, 96, [
      [
        [0, ...text(0x03, 'Conductor')],
        [0, ...tempo(60)],
        [96, ...tempo(120)],
        [0, ...END],
      ],
      [
        [0, ...text(0x03, 'Bass')],
        [0, 0x91, 36, 100],
        [96, 0x81, 36, 0],
        [96, 0x91, 38, 100],
        [0, ...END],
      ],
      [
        [48, 0x92, 72, 80],
        [0, ...END],
      ],
    ]);
    const timeline = parseMidi(file);
    expect(timeline.format).toBe(1);
    expect(timeline.bpm).toBe(60);
    expect(timeline.tracks).toEqual([
      { index: 0, name: 'Conductor', noteCount: 0 },
      { index: 1, name: 'Bass', noteCount: 2 },
      { index: 2, noteCount: 1 },
    ]);
    const notes = timeline.events.filter((e) => e.type === 'noteOn');
    // First beat at 60 bpm lasts 1000 ms, the second at 120 bpm lasts 500 ms.
    expect(notes.map((e) => [e.track, e.channel, e.note, e.time])).toEqual([
      [1, 1, 36, 0],
      [2, 2, 72, 500],
      [1, 1, 38, 1500],
    ]);
  });

  it('times format 2 tracks independently, each with its own tempo', () => {
    const file = smf(2, 96, [
      [
        [0, ...tempo(60)],
        [96, 0x90, 60, 100],
        [0, ...END],
      ],
      [
        [0, ...tempo(240)],
        [96, 0x90, 72, 100],
        [0, ...END],
      ],
    ]);
    const notes = parseMidi(file).events.filter((e) => e.type === 'noteOn');
    expect(notes.map((e) => [e.note, e.time])).toEqual([
      [72, 250],
      [60, 1000],
    ]);
  });

  it('decodes the other channel messages and meta text', () => {
    const file = smf(0, 96, [
      [
        [0, ...text(0x06, 'Verse')],
        [0, 0xff, 0x58, 0x04, 6, 3, 24, 8], // 6/8
        [0, 0xb3, 7, 100],
        [0, 0xc3, 12],
        [0, 0xe3, 0x00, 0x40], // centre
        [0, 0xe3, 0x7f, 0x7f], // max
        [0, 0xd3, 55],
        [0, 0xa3, 60, 33],
        [0, 0xf0, ...vlq(3), 0x7e, 0x7f, 0xf7],
        [0, ...END],
      ],
    ]);
    const [marker, signature, cc, program, bendMid, bendMax, pressure, poly, sysex] = parseMidi(file).events;
    expect(marker).toMatchObject({ type: 'meta', meta: 'marker', text: 'Verse' });
    expect(signature.timeSignature).toEqual([6, 8]);
    expect(cc).toMatchObject({ type: 'controlChange', channel: 3, controller: 7, value: 100 });
    expect(program).toMatchObject({ type: 'programChange', value: 12 });
    expect(bendMid.value).toBe(0);
    expect(bendMax.value).toBe(8191);
    expect(pressure).toMatchObject({ type: 'channelAftertouch', value: 55 });
    expect(poly).toMatchObject({ type: 'noteAftertouch', note: 60, value: 33 });
    expect(sysex.type).toBe('sysex');
  });

  it('does not make a time signature out of a denominator no music has', () => {
    // The byte is a power of two: 3 is an eighth note, 7 a 128th. A file may still say 64, or 255.
    const signatures = (power: number) =>
      parseMidi(smf(0, 96, [[[0, 0xff, 0x58, 0x04, 4, power, 24, 8], [0, 0x99, 36, 100], [0, ...END]]])).events[0];
    expect(signatures(7).timeSignature).toEqual([4, 128]);
    for (const power of [8, 64, 255]) {
      const event = signatures(power);
      expect(event).toMatchObject({ type: 'meta', meta: 'timeSignature', metaType: 0x58 });
      expect(event.timeSignature).toBeUndefined();
      expect([...(event.data ?? [])]).toEqual([4, power, 24, 8]); // what the file says is still there to read
    }
  });

  it('supports SMPTE time division', () => {
    // 25 frames per second, 40 ticks per frame: one tick is exactly one millisecond.
    const file = smf(0, ((256 - 25) << 8) | 40, [
      [
        [0, ...tempo(30)], // must be ignored
        [250, 0x90, 60, 100],
        [0, ...END],
      ],
    ]);
    const timeline = parseMidi(file);
    expect(timeline.ticksPerBeat).toBeNull();
    expect(timeline.events.find((e) => e.type === 'noteOn')?.time).toBeCloseTo(250, 9);
  });

  it('unwraps RIFF-MIDI files', () => {
    const inner = smf(0, 96, [[[0, 0x90, 60, 100], [0, ...END]]]);
    const size = inner.length;
    const riff = Uint8Array.from([
      ...[...'RIFF'].map((c) => c.charCodeAt(0)),
      ...[size + 12, 0, 0, 0],
      ...[...'RMID'].map((c) => c.charCodeAt(0)),
      ...[...'data'].map((c) => c.charCodeAt(0)),
      ...[size & 0xff, size >> 8, 0, 0],
      ...inner,
    ]);
    expect(parseMidi(riff).events[0]).toMatchObject({ type: 'noteOn', note: 60 });
  });

  it('accepts ArrayBuffer and other typed array views', () => {
    const file = smf(0, 96, [[[0, 0x90, 60, 100], [0, ...END]]]);
    const padded = new Uint8Array(file.length + 4);
    padded.set(file, 4);
    expect(parseMidi(file.buffer as ArrayBuffer).events).toHaveLength(2);
    expect(parseMidi(new DataView(padded.buffer, 4)).events).toHaveLength(2);
  });

  it('survives a truncated track and says so for non-MIDI data', () => {
    const file = smf(0, 96, [[[0, 0x90, 60, 100], [96, 0x80, 60, 0], [0, ...END]]]);
    expect(parseMidi(file.subarray(0, file.length - 6)).events[0]).toMatchObject({ type: 'noteOn', note: 60 });
    expect(() => parseMidi(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]))).toThrow(/Not a MIDI file/);
  });
});
