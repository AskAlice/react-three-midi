import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MidiCore } from '../src/midi/core';
import { compileFilter, noteName, noteNumber, parseNote } from '../src/midi/filter';
import { createMidiPlayer } from '../src/midi/player';
import { loadSource } from '../src/midi/sources';
import type { MidiEvent, MidiFilter } from '../src/midi';

const drums = new Uint8Array(readFileSync(new URL('../public/media/drums.mid', import.meta.url)));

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

  it('keeps many players apart and survives memory growth', () => {
    const cores = Array.from({ length: 40 }, () => new MidiCore());
    cores.forEach((core, index) => core.loadSmf(drums, 100 + index));
    cores.forEach((core, index) => expect(core.timeline.bpm).toBe(100 + index));
    expect(cores[0].timeline.events).toHaveLength(1094);
    cores.forEach((core) => core.free());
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
    expect(() => compileFilter(core, { meta: 'markr' as never })).toThrow(/Unknown meta event/);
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
