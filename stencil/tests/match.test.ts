import { describe, expect, it } from 'vitest';
import type { MidiFilter, MidiFilterObject } from '../src/midi/filter';
import { cachedMatcher, createMatcher, filterKey } from '../src/midi/match';
import { createMidiPlayer } from '../src/midi/player';
import type { MetaName, MidiEvent, MidiEventInput } from '../src/midi/types';

// The matcher in TypeScript looks ahead in a timeline; the filters in the Rust core match what
// is played. Every case below is asked of both, and they have to give the same answer.

/** Whether the filter matches the event: as `createMatcher` sees it, which must be as `player.on` hears it. */
async function matches(filter: MidiFilter, input: MidiEventInput): Promise<boolean> {
  const clock = { ms: 0 };
  const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false });
  await player.load({ midi: [input] });
  const event = player.timeline?.events[0] as MidiEvent;
  let heard = false;
  player.on(filter, ({ events }) => (heard ||= events.includes(event)));
  player.update();
  const matched = createMatcher(filter)(event);
  expect(matched, `createMatcher and player.on disagree on ${JSON.stringify(filter)}`).toBe(heard);
  return matched;
}

describe('createMatcher', () => {
  const on = (note: number, extra: Partial<MidiEvent> = {}): MidiEvent => ({ type: 'noteOn', time: 0, channel: 0, note, velocity: 100, ...extra });
  const off = (note: number): MidiEvent => ({ type: 'noteOff', time: 0, channel: 0, note, velocity: 0 });

  it('understands the shorthands', async () => {
    expect(await matches(36, on(36))).toBe(true);
    expect(await matches(36, off(36))).toBe(false);
    expect(await matches('kick', on(36))).toBe(true);
    expect(await matches('C2', on(36))).toBe(true);
    expect(await matches('noteOff', off(1))).toBe(true);
    expect(await matches(null, off(1))).toBe(true);
    expect(await matches((e) => e.note === 5, on(5))).toBe(true);
  });

  it('infers the type from the fields given', async () => {
    expect(await matches({ note: 36 }, off(36))).toBe(false);
    expect(await matches({ note: 36, type: ['noteOn', 'noteOff'] }, off(36))).toBe(true);
    expect(await matches({ controller: 7 }, { type: 'controlChange', time: 0, controller: 7, value: 1 })).toBe(true);
    expect(await matches({ meta: 'marker' }, { type: 'meta', time: 0, meta: 'marker', metaType: 6 })).toBe(true);
    expect(await matches({ channel: 9 }, off(1))).toBe(false);
  });

  it('matches lists, ranges, channels, tracks and velocity', async () => {
    expect(await matches({ note: ['kick', 40] }, on(40))).toBe(true);
    expect(await matches({ note: ['kick', 40] }, on(41))).toBe(false);
    const range = { note: { min: 'C2', max: 'C3' } };
    expect(await Promise.all([35, 36, 48, 49].map((n) => matches(range, on(n))))).toEqual([false, true, true, false]);
    expect(await matches({ note: 36, channel: [9, 10] }, on(36, { channel: 9 }))).toBe(true);
    expect(await matches({ note: 36, channel: 9 }, on(36))).toBe(false);
    expect(await matches({ type: 'noteOn', track: 2 }, on(36, { track: 2 }))).toBe(true);
    expect(await matches({ type: 'noteOn', track: 2 }, on(36))).toBe(false);
    expect(await matches({ type: 'noteOn', minVelocity: 101 }, on(36))).toBe(false);
    expect(await matches({ type: 'noteOn', maxVelocity: 100 }, on(36))).toBe(true);
    expect(await matches({ note: 36, test: (e) => e.velocity === 1 }, on(36))).toBe(false);
  });

  it('keeps working with midifile-style numeric types', async () => {
    expect(await matches({ type: 8, subtype: 9, note: 40 }, on(40))).toBe(true);
    expect(await matches({ type: 8, subtype: 8, note: 40 }, off(40))).toBe(true);
    expect(await matches({ type: 8, subtype: 8, note: 40 }, on(40))).toBe(false);
    expect(await matches({ type: 0xff, subtype: 0x51 }, { type: 'meta', time: 0, metaType: 0x51 })).toBe(true);
    expect(await matches({ type: 8 }, { type: 'meta', time: 0 })).toBe(false);
    expect(await matches({ type: 8 }, on(40))).toBe(true);
  });

  it('matches meta events by name, the nameless ones as "unknown", and nothing for an empty list', async () => {
    expect(await matches({ meta: 'setTempo' }, { type: 'meta', time: 0, meta: 'setTempo', bpm: 120 })).toBe(true);
    expect(await matches({ meta: 'marker' }, { type: 'meta', time: 0, meta: 'setTempo', bpm: 120 })).toBe(false);
    expect(await matches({ meta: 'unknown' }, { type: 'meta', time: 0, metaType: 9 })).toBe(true);
    expect(await matches({ meta: ['unknown', 'marker'] }, { type: 'meta', time: 0, metaType: 6 })).toBe(true);
    expect(await matches({ meta: 'unknown' }, { type: 'meta', time: 0, metaType: 6 })).toBe(false);
    expect(await matches({ note: [] }, on(36))).toBe(false);
    expect(await matches({ type: [] }, on(36))).toBe(false);
    expect(await matches({ note: 36, channel: [] }, on(36))).toBe(false);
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
    // The same words as the root library, with the names in the same order.
    expect(() => createMatcher({ meta: 'setTmepo' as never })).toThrow(
      'Unknown meta event "setTmepo". The names are: sequenceNumber, text, copyright, trackName, instrumentName, lyrics, marker, ' +
        'cuePoint, channelPrefix, midiPort, endOfTrack, setTempo, smpteOffset, timeSignature, keySignature, sequencerSpecific, unknown.',
    );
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
