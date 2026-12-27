import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MidiCore } from '../src/midi/core';
import { compileFilter, noteName, noteNumber, parseNote } from '../src/midi/filter';
import { createMidiPlayer } from '../src/midi/player';
import { loadSource } from '../src/midi/sources';
import type { MidiEvent, MidiFilter } from '../src/midi';

const drums = new Uint8Array(readFileSync(new URL('../../examples/shared/drums.mid', import.meta.url)));

const chunk = (id: string, body: number[]): number[] => [...id].map((c) => c.charCodeAt(0)).concat([0, 0, 0, body.length], body);
/** A format 0 file with one track holding the given bytes. */
const smf = (track: number[]): Uint8Array => Uint8Array.from([...chunk('MThd', [0, 0, 0, 1, 0, 96]), ...chunk('MTrk', track)]);
const END = [0, 0xff, 0x2f, 0];
const oneNote = smf([0, 0x90, 60, 100, ...END]);

describe('the WebAssembly core, from TypeScript', () => {
  it('parses the demo drum loop into event objects', () => {
    const core = new MidiCore();
    const timeline = core.loadSmf(drums, 174);
    expect(timeline).toMatchObject({ format: 0, ticksPerBeat: 96, bpm: 174, tracks: [{ index: 0, noteCount: 545 }] });
    expect(timeline.duration).toBeCloseTo((384500 * 120) / 174, 6);
    const kick = timeline.events.find((event) => event.type === 'noteOn');
    expect(kick).toMatchObject({ type: 'noteOn', note: 36, velocity: 100, channel: 0, track: 0, tick: 6144 });
    expect(kick?.time).toBeCloseTo((32000 * 120) / 174, 6);
    expect(kick?.duration).toBeCloseTo((500 * 120) / 174, 6);
    const meta = timeline.events.filter((event) => event.type === 'meta');
    expect(meta.map((event) => event.meta)).toEqual(['trackName', 'timeSignature', 'timeSignature', 'endOfTrack']);
    expect(meta[1].timeSignature).toEqual([4, 4]);
    expect(meta[0].text).toBe('');
    core.free();
  });

  it('reports why a file could not be parsed', () => {
    const core = new MidiCore();
    expect(() => core.loadSmf(new Uint8Array(32))).toThrow(/Not a MIDI file/);
    expect(() => core.loadSmf(drums, 0)).toThrow(RangeError);
    expect(core.timeline.events).toHaveLength(0);
    core.free();
  });

  it('survives chunk sizes that overflow 32 bits', () => {
    // These wrapped around inside the module: the first froze the scan, the others trapped.
    const core = new MidiCore();
    const riff = Uint8Array.from([...'RIFF', 0, 0, 0, 0, ...'RMIDLIST', 0xf8, 0xff, 0xff, 0xff].map((c) => (typeof c === 'string' ? c.charCodeAt(0) : c)).concat([...oneNote]));
    expect(core.loadSmf(riff).events[0].note).toBe(60);

    const longTrack = oneNote.slice();
    longTrack.set([0xff, 0xff, 0xff, 0xff], 18);
    expect(core.loadSmf(longTrack).events[0].note).toBe(60);

    const longHeader = oneNote.slice();
    longHeader.set([0xff, 0xff, 0xff, 0xff], 4);
    expect(() => core.loadSmf(longHeader)).toThrow(/no tracks/);
    core.free();
  });

  it('does not make a time signature out of a denominator no music has', () => {
    // The byte is a power of two: 3 is an eighth note, 7 a 128th. A file may still say 64, or 255.
    const core = new MidiCore();
    const file = (power: number): Uint8Array => smf([0, 0xff, 0x58, 0x04, 4, power, 24, 8, 0, 0x99, 36, 100, ...END]);
    const signature = (power: number): MidiEvent => core.loadSmf(file(power)).events[0];
    expect(signature(7).timeSignature).toEqual([4, 128]);
    for (const power of [8, 64, 255]) {
      const event = signature(power);
      expect(event).toMatchObject({ type: 'meta', meta: 'timeSignature', metaType: 0x58 });
      expect(event.timeSignature).toBeUndefined();
      expect([...(event.data ?? [])]).toEqual([4, power, 24, 8]); // what the file says is still there to read
    }
    core.free();
  });

  it('keeps many players apart and survives memory growth', () => {
    const cores = Array.from({ length: 40 }, () => new MidiCore());
    cores.forEach((core, index) => core.loadSmf(drums, 100 + index));
    cores.forEach((core, index) => expect(core.timeline.bpm).toBe(100 + index));
    expect(cores[0].timeline.events).toHaveLength(1094);
    cores.forEach((core) => core.free());
  });

  it('has a loop region and says how far it has delivered', () => {
    const core = new MidiCore();
    const timeline = loadSource(core, [
      { time: 0, note: 'kick', duration: 100 },
      { time: 1000, note: 'snare', duration: 1000 },
      { time: 2000, note: 'kick', duration: 100 },
    ]);
    const frame = (position: number): string[] => {
      core.advance(position, 0, true, true);
      return core.fired().map((event) => `${event.type}@${event.time}`);
    };
    core.resync(0, 0);
    expect(core.cursor).toBe(0);
    expect(frame(0)).toEqual(['noteOn@0']);
    expect(core.cursor).toBe(1);
    // A seek passes what lies before it.
    core.resync(1500, 0);
    expect(timeline.events[core.cursor]).toMatchObject({ type: 'noteOff', time: 2000 });

    core.setLoop(1000, 2000);
    expect(frame(1900)).toEqual([]);
    core.playOut(2000, 0);
    // The snare ends on the line; the kick that starts on it stays out; the lap starts with the snare.
    expect(frame(1010)).toEqual(['noteOff@2000', 'noteOn@1000']);
    expect(timeline.events[core.cursor]).toMatchObject({ type: 'noteOff', time: 2000 });

    // Without the region the same frames run to the end of the piece, and start over at 0.
    core.clearLoop();
    expect(frame(1900)).toEqual([]);
    core.playOut(2100, 0);
    expect(frame(10)).toEqual(['noteOff@2000', 'noteOn@2000', 'noteOff@2100', 'noteOn@0']);
    // Values that are no region remove it rather than throw.
    core.setLoop(1000, 2000);
    core.setLoop(5, 5);
    core.resync(1900, 0);
    core.playOut(2100, 0);
    expect(frame(10)).toEqual(['noteOff@2000', 'noteOn@2000', 'noteOff@2100', 'noteOn@0']);
    core.free();
  });

  it('builds timelines from hand-written events, tone.js objects and midifile instances', () => {
    const core = new MidiCore();
    const written = loadSource(core, [
      { time: 500, note: 'D2', duration: 100 },
      { time: 0, note: 'kick' },
      { time: 250, type: 'controlChange', controller: 1, value: 64 },
    ]);
    expect(written.events.map((e) => [e.time, e.type, e.note])).toEqual([
      [0, 'noteOn', 36],
      [250, 'controlChange', undefined],
      [500, 'noteOn', 38],
      [600, 'noteOff', 38],
    ]);
    expect(written.events[0]).toMatchObject({ velocity: 100, channel: 0 });
    expect(written.events[2].duration).toBe(100);
    expect(written).toMatchObject({ duration: 600, format: null, bpm: null });

    const tone = loadSource(core, {
      header: { tempos: [{ bpm: 98 }] },
      tracks: [{ name: 'Lead', channel: 2, notes: [{ midi: 64, time: 1.5, duration: 0.25, velocity: 0.5 }], controlChanges: { 64: [{ number: 64, value: 1, time: 1 }] } }],
    });
    expect(tone.bpm).toBe(98);
    expect(tone.tracks).toEqual([{ index: 0, noteCount: 1, name: 'Lead' }]);
    expect(tone.events.map((e) => [e.time, e.type])).toEqual([[1000, 'controlChange'], [1500, 'noteOn'], [1750, 'noteOff']]);
    expect(tone.events[1]).toMatchObject({ note: 64, velocity: 64, channel: 2, track: 0, duration: 250 });

    const file = loadSource(core, {
      getEvents: () => [
        { type: 8, subtype: 9, channel: 9, param1: 36, param2: 100, playTime: 0 },
        { type: 8, subtype: 9, channel: 9, param1: 36, param2: 0, playTime: 120 },
        { type: 8, subtype: 0xe, channel: 0, param1: 0, param2: 0x40, playTime: 140 },
      ],
    });
    expect(file.events.map((e) => e.type)).toEqual(['noteOn', 'noteOff', 'pitchBend']);
    expect(file.events[0].duration).toBe(120);

    expect(() => loadSource(core, [{ time: 0 }])).toThrow(/no valid note/);
    expect(() => loadSource(core, [{ time: NaN, note: 60 }])).toThrow(/milliseconds/);
    expect(() => loadSource(core, { nope: true } as never)).toThrow(/Unsupported MIDI source/);
    core.free();
  });
});

describe('what hand-written events carry', () => {
  it('keeps tempo, time signature, text and bytes on the events', () => {
    const core = new MidiCore();
    const bytes = Uint8Array.from([1, 2, 3]);
    const timeline = loadSource(core, [
      { time: 1000, note: 'snare', duration: 500 },
      { type: 'meta', meta: 'setTempo', bpm: 90, time: 1000 },
      { type: 'meta', meta: 'marker', text: 'chorus', time: 1500 },
      { type: 'meta', meta: 'timeSignature', timeSignature: [3, 4], time: 0 },
      { time: 0, note: 'kick', duration: 1000 },
      { type: 'meta', meta: 'setTempo', bpm: 120, time: 0 },
      { type: 'sysex', data: bytes, time: 1500 },
      { type: 'meta', metaType: 0x51, bpm: 60, time: 2000 },
      { type: 'meta', meta: 'unknown', metaType: 9, time: 2000 },
    ]);
    // Each event of the result got back what its own source said, also where several share a
    // moment and note-offs were generated in between.
    expect(timeline.events.map((e) => [e.time, e.type, e.meta ?? e.note, e.bpm ?? e.timeSignature ?? e.text ?? e.data])).toEqual([
      [0, 'meta', 'timeSignature', [3, 4]],
      [0, 'noteOn', 36, undefined],
      [0, 'meta', 'setTempo', 120],
      [1000, 'noteOff', 36, undefined],
      [1000, 'noteOn', 38, undefined],
      [1000, 'meta', 'setTempo', 90],
      [1500, 'noteOff', 38, undefined],
      [1500, 'meta', 'marker', 'chorus'],
      [1500, 'sysex', undefined, bytes],
      [2000, 'meta', 'setTempo', 60],
      [2000, 'meta', 'unknown', ''], // a type from the text range (1 to 15) reads as text, here empty
    ]);
    // A name is enough to say which meta event it is, and a type byte to give it its name.
    expect(timeline.events.filter((e) => e.type === 'meta').map((e) => e.metaType)).toEqual([0x58, 0x51, 0x51, 0x06, 0x51, 9]);
    expect(timeline.events.filter((e) => e.type === 'noteOn').map((e) => e.duration)).toEqual([1000, 500]);
    core.free();
  });

  it('orders events like before: by time, a generated note-off first, and -0 is 0', () => {
    const core = new MidiCore();
    const timeline = loadSource(core, [
      { time: 100, note: 36, duration: 100 },
      { type: 'meta', meta: 'marker', text: 'b', time: 0 },
      { time: -0, note: 36, duration: 100 },
      { type: 'meta', meta: 'marker', text: 'a', time: -0 },
      { time: 300, note: 40, duration: 0 },
    ]);
    expect(timeline.events.map((e) => [e.time, e.type, e.text])).toEqual([
      [0, 'meta', 'b'],
      [0, 'noteOn', undefined],
      [0, 'meta', 'a'],
      [100, 'noteOff', undefined],
      [100, 'noteOn', undefined],
      [200, 'noteOff', undefined],
      [300, 'noteOn', undefined],
      [300, 'noteOff', undefined],
    ]);
    core.free();
  });

  it('lets filters find hand-written meta events by name', async () => {
    const clock = { ms: 0 };
    const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false });
    await player.load({
      midi: [
        { type: 'meta', meta: 'setTempo', bpm: 100, time: 0 },
        { type: 'meta', meta: 'marker', text: 'intro', time: 0 },
      ],
    });
    const seen: Array<number | string | undefined> = [];
    player.on({ meta: 'setTempo' }, ({ event }) => seen.push(event.bpm));
    player.on({ meta: 'marker' }, ({ event }) => seen.push(event.text));
    player.update();
    expect(seen).toEqual([100, 'intro']);
    // The tempo they state is the tempo of the bars and beats.
    expect(player.getMusicalTime(1200)).toMatchObject({ bar: 1, beat: 3, bpm: 100 });
  });
});

describe('timelines as a source', () => {
  it('keeps what the timeline already knew', () => {
    const first = new MidiCore();
    const second = new MidiCore();
    const original = first.loadSmf(drums, 174);
    const copy = loadSource(second, original);
    expect(copy).toMatchObject({ format: original.format, ticksPerBeat: original.ticksPerBeat, bpm: 174, duration: original.duration });
    expect(copy.tracks).toEqual(original.tracks);
    expect(copy.events).toEqual(original.events);
    expect(copy.events).not.toBe(original.events);
    first.free();
    second.free();
  });

  it('keeps hand-written tempo and time signature events through a second player', async () => {
    const first = new MidiCore();
    const second = new MidiCore();
    const original = loadSource(first, [
      { type: 'meta', meta: 'setTempo', bpm: 90, time: 0 },
      { type: 'meta', meta: 'timeSignature', timeSignature: [6, 8], time: 0 },
      { time: 0, note: 60, duration: 250 },
    ]);
    const copy = loadSource(second, original);
    expect(copy.events).toEqual(original.events);
    expect(copy.events.map((e) => e.bpm ?? e.timeSignature ?? e.duration)).toEqual([90, [6, 8], 250, undefined]);
    first.free();
    second.free();
  });

  it('holds a note that is struck again the moment it ends', async () => {
    const clock = { ms: 0 };
    const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false });
    // Out of order on purpose: what happens at 100 ms must not depend on the order given.
    await player.load({ midi: [{ time: 100, note: 36, duration: 100 }, { time: 0, note: 36, duration: 100 }, { time: 300, note: 40, duration: 0 }] });
    const held = [50, 150, 250, 350].map((ms) => {
      clock.ms = ms;
      player.update();
      return player.getActiveNotes();
    });
    expect(held).toEqual([[36], [36], [], []]);
  });
});

describe('notes', () => {
  it('reads numbers, pitch names and drum names through the core', () => {
    expect(noteNumber(36)).toBe(36);
    expect(noteNumber('C4')).toBe(60);
    expect(noteNumber('F#3')).toBe(54);
    expect(noteNumber('Bb3')).toBe(58);
    expect(noteNumber('kick')).toBe(36);
    expect(noteNumber('closedHat')).toBe(42);
    expect(noteName(60)).toBe('C4');
    expect(parseNote('H2')).toBeNull();
    expect(parseNote(128)).toBeNull();
    expect(() => noteNumber('snaer')).toThrow(/not a MIDI note/);
  });
});

describe('filters', () => {
  /** Plays one event through a player and reports whether the filter saw it. */
  function seen(filter: MidiFilter, event: Partial<MidiEvent>): boolean {
    const clock = { ms: 0 };
    const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false });
    let hit = false;
    player.on(filter, () => (hit = true));
    player.trigger({ type: 'noteOn', ...event } as never);
    player.update();
    return hit;
  }
  const on = (note: number, extra: Partial<MidiEvent> = {}) => ({ type: 'noteOn' as const, note, velocity: 100, channel: 0, ...extra });
  const off = (note: number) => ({ type: 'noteOff' as const, note, velocity: 0, channel: 0 });

  it('understands the shorthands', () => {
    expect(seen(36, on(36))).toBe(true);
    expect(seen(36, off(36))).toBe(false);
    expect(seen('kick', on(36))).toBe(true);
    expect(seen('C2', on(36))).toBe(true);
    expect(seen('noteOff', off(1))).toBe(true);
    expect(seen(null, off(1))).toBe(true);
    expect(seen((e) => e.note === 5, on(5))).toBe(true);
    expect(seen((e) => e.note === 5, on(6))).toBe(false);
  });

  it('infers the type and matches lists, ranges, channels and velocity', () => {
    expect(seen({ note: 36 }, off(36))).toBe(false);
    expect(seen({ note: 36, type: ['noteOn', 'noteOff'] }, off(36))).toBe(true);
    expect(seen({ controller: 7 }, { type: 'controlChange', controller: 7, value: 1, channel: 0 })).toBe(true);
    expect(seen({ controller: 7 }, { type: 'controlChange', controller: 8, value: 1, channel: 0 })).toBe(false);
    expect(seen({ note: ['kick', 40] }, on(40))).toBe(true);
    expect(seen({ note: ['kick', 40] }, on(41))).toBe(false);
    expect([35, 36, 48, 49].map((n) => seen({ note: { min: 'C2', max: 'C3' } }, on(n)))).toEqual([false, true, true, false]);
    expect(seen({ note: 36, channel: [9, 10] }, on(36, { channel: 9 }))).toBe(true);
    expect(seen({ note: 36, channel: 9 }, on(36))).toBe(false);
    expect(seen({ type: 'noteOn', minVelocity: 101 }, on(36))).toBe(false);
    expect(seen({ note: 36, test: (e) => e.velocity === 1 }, on(36))).toBe(false);
    expect(seen({ note: 36, test: (e) => e.velocity === 100 }, on(36))).toBe(true);
  });

  it('matches nothing for an empty list', () => {
    expect(seen({ note: [] }, on(36))).toBe(false);
    expect(seen({ type: [] }, on(36))).toBe(false);
    expect(seen({ note: 36, channel: [] }, on(36))).toBe(false);
    expect(seen({ type: 'noteOn', track: [] }, on(36))).toBe(false);
    expect(seen({ controller: [] }, { type: 'controlChange', controller: 7, value: 1, channel: 0 })).toBe(false);
  });

  it('keeps working with midifile-style numeric types', () => {
    expect(seen({ type: 8, subtype: 9, note: 40 }, on(40))).toBe(true);
    expect(seen({ type: 8, subtype: 8, note: 40 }, off(40))).toBe(true);
    expect(seen({ type: 8, subtype: 8, note: 40 }, on(40))).toBe(false);
    expect(seen({ type: 0xff, subtype: 0x51 }, on(40))).toBe(false);
    expect(seen({ type: 8 }, on(40))).toBe(true);
  });

  it('fails loudly on typos and leaves no filter behind', () => {
    const core = new MidiCore();
    expect(() => compileFilter(core, 'snaer')).toThrow(/not a MIDI note/);
    expect(() => compileFilter(core, { type: 'noteon' as never })).toThrow(/Unknown MIDI event type/);
    const typo = { meta: 'markr' as never };
    expect(() => compileFilter(core, typo)).toThrow(/Unknown meta event "markr"\. The names are: .*marker.*unknown\./);
    expect(() => compileFilter(core, { meta: ['marker', 'toString'] as never })).toThrow(/Unknown meta event "toString"/);
    expect(() => compileFilter(core, { meta: ['unknown', 'markr'] as never })).toThrow(TypeError);
    expect(compileFilter(core, 'kick').id).toBe(0);
    core.free();
  });

  it('matches meta events from a file by name', async () => {
    const clock = { ms: 0 };
    const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false, maxCatchUp: 1e9 });
    await player.load({ midi: drums });
    const names: Array<string | undefined> = [];
    player.on({ meta: ['timeSignature', 'endOfTrack'] }, ({ events }) => names.push(...events.map((e) => e.meta)));
    player.update();
    clock.ms = 400000;
    player.update();
    expect(names).toEqual(['timeSignature', 'timeSignature', 'endOfTrack']);
  });

  it('matches meta events without a name as "unknown"', async () => {
    const clock = { ms: 0 };
    const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false });
    // A device name (type 9, which has no name here), then a marker.
    await player.load({ midi: smf([0, 0xff, 0x09, 1, 0x41, 0, 0xff, 0x06, 1, 0x42, ...END]) });
    const unknown: Array<number | undefined> = [];
    const either: Array<number | undefined> = [];
    const picky: Array<number | undefined> = [];
    player.on({ meta: 'unknown' }, ({ events }) => unknown.push(...events.map((e) => e.metaType)));
    player.on({ meta: ['unknown', 'marker'] }, ({ events }) => either.push(...events.map((e) => e.metaType)));
    player.on({ meta: 'unknown', test: (e) => e.metaType === 1 }, ({ events }) => picky.push(...events.map((e) => e.metaType)));
    player.update();
    expect(unknown).toEqual([9]);
    expect(either).toEqual([9, 6]);
    expect(picky).toEqual([]);
  });
});
