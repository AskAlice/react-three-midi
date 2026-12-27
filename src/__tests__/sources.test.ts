import { describe, expect, it } from 'vitest';
import { cachedMatcher, createMatcher, filterKey, type MidiFilterObject } from '../core/filter.js';
import { decodeMidiMessage } from '../core/input.js';
import { noteName, noteNumber, parseNote } from '../core/notes.js';
import { createTimeline, loadMidi, toTimeline } from '../core/timeline.js';
import type { MetaName, MidiEvent } from '../core/types.js';
import { END, smf } from './smf.js';

describe('notes', () => {
  it('reads numbers, pitch names and drum names', () => {
    expect(noteNumber(36)).toBe(36);
    expect(noteNumber('C4')).toBe(60);
    expect(noteNumber('c2')).toBe(36);
    expect(noteNumber('F#3')).toBe(54);
    expect(noteNumber('Bb3')).toBe(58);
    expect(noteNumber('C-1')).toBe(0);
    expect(noteNumber('kick')).toBe(36);
    expect(noteNumber('closedHat')).toBe(42);
    expect(noteNumber('40')).toBe(40);
    expect(noteName(60)).toBe('C4');
    expect(noteName(36)).toBe('C2');
  });

  it('rejects what is not a note', () => {
    expect(parseNote('H2')).toBeNull();
    expect(parseNote(128)).toBeNull();
    expect(parseNote(1.5)).toBeNull();
    expect(() => noteNumber('snaer')).toThrow(/not a MIDI note/);
  });
});

describe('toTimeline', () => {
  it('builds a timeline from hand-written events', () => {
    const timeline = toTimeline([
      { time: 500, note: 'D2', duration: 100 },
      { time: 0, note: 'kick' },
      { time: 250, type: 'controlChange', controller: 1, value: 64 },
    ]);
    expect(timeline.events.map((e) => [e.time, e.type, e.note])).toEqual([
      [0, 'noteOn', 36],
      [250, 'controlChange', undefined],
      [500, 'noteOn', 38],
      [600, 'noteOff', 38],
    ]);
    expect(timeline.events[0]).toMatchObject({ velocity: 100, channel: 0 });
    expect(timeline.duration).toBe(600);
  });

  it('releases a repeated note before striking it again', () => {
    // Out of order on purpose: what happens at 100 ms must not depend on the order given.
    const timeline = createTimeline([
      { time: 100, note: 36, duration: 100 },
      { time: 0, note: 36, duration: 100 },
      { time: 300, note: 40, duration: 0 },
    ]);
    expect(timeline.events.map((event) => [event.time, event.type])).toEqual([
      [0, 'noteOn'],
      [100, 'noteOff'],
      [100, 'noteOn'],
      [200, 'noteOff'],
      [300, 'noteOn'],
      [300, 'noteOff'],
    ]);
    expect(timeline.events.filter((event) => event.type === 'noteOn').map((event) => event.duration)).toEqual([100, 100, 0]);
  });

  it('refuses events without a usable note or time', () => {
    expect(() => createTimeline([{ time: 0 }])).toThrow(/no valid note/);
    expect(() => createTimeline([{ time: NaN, note: 60 }])).toThrow(/milliseconds/);
  });

  it('accepts midifile instances', () => {
    const timeline = toTimeline({
      getEvents: () => [
        { type: 0xff, subtype: 0x51, playTime: 0, data: [7, 161, 32] },
        { type: 8, subtype: 9, channel: 9, param1: 36, param2: 100, playTime: 0 },
        { type: 8, subtype: 9, channel: 9, param1: 36, param2: 0, playTime: 120 }, // velocity 0
        { type: 8, subtype: 0xb, channel: 0, param1: 7, param2: 90, playTime: 130 },
        { type: 8, subtype: 0xe, channel: 0, param1: 0, param2: 0x40, playTime: 140 },
      ],
    });
    expect(timeline.events.map((e) => e.type)).toEqual(['meta', 'noteOn', 'noteOff', 'controlChange', 'pitchBend']);
    expect(timeline.events[1].duration).toBe(120);
    expect(timeline.events[4].value).toBe(0);
  });

  it('accepts @tonejs/midi objects', () => {
    const timeline = toTimeline({
      header: { tempos: [{ bpm: 98 }] },
      tracks: [
        {
          name: 'Lead',
          channel: 2,
          notes: [{ midi: 64, time: 1.5, duration: 0.25, velocity: 0.5 }],
          controlChanges: { 64: [{ number: 64, value: 1, time: 1 }] },
        },
      ],
    });
    expect(timeline.bpm).toBe(98);
    expect(timeline.tracks).toEqual([{ index: 0, noteCount: 1, name: 'Lead' }]);
    expect(timeline.events.map((e) => [e.time, e.type])).toEqual([
      [1000, 'controlChange'],
      [1500, 'noteOn'],
      [1750, 'noteOff'],
    ]);
    expect(timeline.events[1]).toMatchObject({ note: 64, velocity: 64, channel: 2, track: 0, duration: 250 });
  });

  it('passes timelines through and rejects the rest', () => {
    const timeline = createTimeline([{ time: 0, note: 60 }]);
    expect(toTimeline(timeline)).toBe(timeline);
    expect(() => toTimeline({ nope: true } as never)).toThrow(/Unsupported MIDI source/);
  });

  it('loads from Blob, Response and promises', async () => {
    const bytes = smf(0, 96, [[[0, 0x90, 60, 100], [0, ...END]]]);
    const copy = bytes.slice();
    expect((await loadMidi(new Blob([copy]))).events).toHaveLength(2);
    expect((await loadMidi(new Response(copy))).events).toHaveLength(2);
    expect((await loadMidi(Promise.resolve(copy.buffer))).events).toHaveLength(2);
  });
});

describe('createMatcher', () => {
  const on = (note: number, extra: Partial<MidiEvent> = {}): MidiEvent => ({ type: 'noteOn', time: 0, channel: 0, note, velocity: 100, ...extra });
  const off = (note: number): MidiEvent => ({ type: 'noteOff', time: 0, channel: 0, note, velocity: 0 });

  it('understands the shorthands', () => {
    expect(createMatcher(36)(on(36))).toBe(true);
    expect(createMatcher(36)(off(36))).toBe(false);
    expect(createMatcher('kick')(on(36))).toBe(true);
    expect(createMatcher('C2')(on(36))).toBe(true);
    expect(createMatcher('noteOff')(off(1))).toBe(true);
    expect(createMatcher(null)(off(1))).toBe(true);
    expect(createMatcher((e) => e.note === 5)(on(5))).toBe(true);
  });

  it('infers the type from the fields given', () => {
    expect(createMatcher({ note: 36 })(off(36))).toBe(false);
    expect(createMatcher({ note: 36, type: ['noteOn', 'noteOff'] })(off(36))).toBe(true);
    expect(createMatcher({ controller: 7 })({ type: 'controlChange', time: 0, controller: 7, value: 1 })).toBe(true);
    expect(createMatcher({ meta: 'marker' })({ type: 'meta', time: 0, meta: 'marker', metaType: 6 })).toBe(true);
    expect(createMatcher({ channel: 9 })(off(1))).toBe(false);
  });

  it('matches lists, ranges, channels, tracks and velocity', () => {
    expect(createMatcher({ note: ['kick', 40] })(on(40))).toBe(true);
    expect(createMatcher({ note: ['kick', 40] })(on(41))).toBe(false);
    const range = createMatcher({ note: { min: 'C2', max: 'C3' } });
    expect([35, 36, 48, 49].map((n) => range(on(n)))).toEqual([false, true, true, false]);
    expect(createMatcher({ note: 36, channel: [9, 10] })(on(36, { channel: 9 }))).toBe(true);
    expect(createMatcher({ note: 36, channel: 9 })(on(36))).toBe(false);
    expect(createMatcher({ type: 'noteOn', track: 2 })(on(36, { track: 2 }))).toBe(true);
    expect(createMatcher({ type: 'noteOn', minVelocity: 101 })(on(36))).toBe(false);
    expect(createMatcher({ note: 36, test: (e) => e.velocity === 1 })(on(36))).toBe(false);
  });

  it('keeps working with midifile-style numeric types', () => {
    expect(createMatcher({ type: 8, subtype: 9, note: 40 })(on(40))).toBe(true);
    expect(createMatcher({ type: 8, subtype: 8, note: 40 })(off(40))).toBe(true);
    expect(createMatcher({ type: 8, subtype: 8, note: 40 })(on(40))).toBe(false);
    expect(createMatcher({ type: 0xff, subtype: 0x51 })({ type: 'meta', time: 0, metaType: 0x51 })).toBe(true);
    expect(createMatcher({ type: 8 })({ type: 'meta', time: 0 })).toBe(false);
  });

  it('fails loudly on typos', () => {
    expect(() => createMatcher('snaer')).toThrow(/not a MIDI note/);
    expect(() => createMatcher({ type: 'noteon' as never })).toThrow(/Unknown MIDI event type/);
    // A meta name that does not exist would otherwise be a filter that never matches.
    expect(() => createMatcher({ meta: 'setTmepo' as never })).toThrow(TypeError);
    expect(() => createMatcher({ meta: 'setTmepo' as never })).toThrow(/Unknown meta event "setTmepo".*setTempo.*timeSignature/);
    expect(() => createMatcher({ meta: ['marker', 'markers'] as never })).toThrow(/Unknown meta event "markers"/);
    expect(() => cachedMatcher({ meta: 'markers' as never })).toThrow(/Unknown meta event/);
    // Every name an event can carry is accepted, the one for types the library has no name for included.
    const names: MetaName[] = [
      'sequenceNumber', 'text', 'copyright', 'trackName', 'instrumentName', 'lyrics', 'marker', 'cuePoint', 'channelPrefix',
      'midiPort', 'endOfTrack', 'setTempo', 'smpteOffset', 'timeSignature', 'keySignature', 'sequencerSpecific', 'unknown',
    ];
    expect(() => createMatcher({ meta: names })).not.toThrow();
    expect(createMatcher({ meta: 'unknown' })({ type: 'meta', time: 0, meta: 'unknown', metaType: 0x60 })).toBe(true);
  });

  it('compiles a filter once when asked for the remembered matcher', () => {
    const filter: MidiFilterObject = { note: ['kick', 40], channel: 9 };
    expect(cachedMatcher(filter)).toBe(cachedMatcher(filter));
    expect(cachedMatcher(filter)).not.toBe(cachedMatcher({ ...filter })); // by identity, not by content
    expect(cachedMatcher('kick')).toBe(cachedMatcher('kick'));
    expect(cachedMatcher(36)).toBe(cachedMatcher(36));
    expect(cachedMatcher(36)).not.toBe(cachedMatcher('36'));
    expect(cachedMatcher(null)).toBe(cachedMatcher(undefined));
    const predicate = (event: MidiEvent): boolean => event.note === 5;
    expect(cachedMatcher(predicate)).toBe(predicate);
    // They match like the ones made directly.
    expect(cachedMatcher(filter)(on(40, { channel: 9 }))).toBe(true);
    expect(cachedMatcher(filter)(on(40))).toBe(false);
    expect(cachedMatcher('kick')(on(36))).toBe(true);
    expect(cachedMatcher('kick')(off(36))).toBe(false);
    expect(cachedMatcher(null)(off(1))).toBe(true);
    // A typo is not remembered as something that works.
    expect(() => cachedMatcher('snaer')).toThrow(/not a MIDI note/);
    expect(() => cachedMatcher('snaer')).toThrow(/not a MIDI note/);
  });

  it('derives stable keys', () => {
    expect(filterKey({ note: 36 })).toBe(filterKey({ note: 36 }));
    expect(filterKey({ note: 36 })).not.toBe(filterKey({ note: 37 }));
    expect(filterKey(() => true)).toBe(filterKey(() => false));
  });
});

describe('decodeMidiMessage', () => {
  it('decodes what a keyboard sends', () => {
    expect(decodeMidiMessage([0x99, 36, 127])).toEqual({ type: 'noteOn', channel: 9, note: 36, velocity: 127 });
    expect(decodeMidiMessage([0x90, 60, 0])).toMatchObject({ type: 'noteOff', note: 60 });
    expect(decodeMidiMessage([0x80, 60, 64])).toMatchObject({ type: 'noteOff', velocity: 64 });
    expect(decodeMidiMessage([0xb0, 1, 127])).toMatchObject({ type: 'controlChange', controller: 1, value: 127 });
    expect(decodeMidiMessage([0xe0, 0, 0])).toMatchObject({ type: 'pitchBend', value: -8192 });
    expect(decodeMidiMessage(new Uint8Array([0xc5, 9]))).toMatchObject({ type: 'programChange', channel: 5, value: 9 });
  });

  it('ignores clock, active sensing and empty messages', () => {
    expect(decodeMidiMessage([0xf8])).toBeNull();
    expect(decodeMidiMessage([0xfe])).toBeNull();
    expect(decodeMidiMessage([])).toBeNull();
    expect(decodeMidiMessage(null)).toBeNull();
  });
});
