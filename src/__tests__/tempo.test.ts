import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMidi } from '../core/parseMidi.js';
import { createTempoMap, type TempoMap } from '../core/tempo.js';
import { createTimeline, toTimeline } from '../core/timeline.js';
import type { MidiEventInput } from '../core/types.js';
import { END, smf, tempo, timeSignature, type TrackEvent } from './smf.js';

const drums = new Uint8Array(readFileSync(new URL('../../examples/shared/drums.mid', import.meta.url)));

/** A note every quarter note, 480 ticks apart, with whatever else the test puts in front. */
const quarters = (count: number, before: TrackEvent[] = []): TrackEvent[] => [
  ...before,
  ...Array.from({ length: count }, (_, index): TrackEvent => [index === 0 ? 0 : 480, 0x99, 36, 100]),
  [480, ...END],
];

const mapOf = (...args: Parameters<typeof createTempoMap>): TempoMap => {
  const map = createTempoMap(...args);
  if (!map) throw new Error('expected a tempo map');
  return map;
};

/** Every beat start gives back its own bar and beat, and its own index. */
function expectRoundTrips(map: TempoMap, beats: number): void {
  for (let index = 0; index < beats; index++) {
    const beat = map.beatAt(index);
    expect(map.beatIndexAt(beat.time)).toBe(index);
    expect(map.at(beat.time)).toMatchObject({ bar: beat.bar, beat: beat.beat, beatPhase: 0 });
    expect(map.timeOf(beat.bar, beat.beat)).toBeCloseTo(beat.time, 6);
    expect(beat.downbeat).toBe(beat.beat === 1);
    if (beat.downbeat) expect(map.at(map.timeOf(beat.bar)).barPhase).toBe(0);
  }
}

/** The beat index never goes back and never jumps, however finely it is sampled. */
function expectContinuous(map: TempoMap, from: number, to: number, step = 1): void {
  let previous = map.beatIndexAt(from);
  for (let ms = from + step; ms <= to; ms += step) {
    const index = map.beatIndexAt(ms);
    expect(index).toBeGreaterThanOrEqual(previous);
    expect(index - previous).toBeLessThan(0.05);
    previous = index;
  }
}

describe('createTempoMap: where the tempo comes from', () => {
  it('is null when nothing says a tempo', () => {
    expect(createTempoMap(null)).toBeNull();
    expect(createTempoMap(null, null)).toBeNull();
    expect(createTempoMap(createTimeline([{ time: 0, note: 60 }]))).toBeNull();
    expect(createTempoMap(null, 0)).toBeNull();
    expect(createTempoMap(null, NaN)).toBeNull();
  });

  it('takes a constant from the bpm argument, and from the timeline before that', () => {
    expect(mapOf(null, 90).bpmAt(0)).toBe(90);
    expect(mapOf(createTimeline([{ time: 0, note: 60 }]), 100).bpmAt(5000)).toBe(100);
    const tone = toTimeline({ header: { tempos: [{ bpm: 90 }] }, tracks: [{ notes: [{ midi: 60, time: 0 }] }] });
    expect(mapOf(tone, 140).bpmAt(0)).toBe(90);
  });

  it('reads the demo drum loop as 120 bpm in 4/4', () => {
    const map = mapOf(parseMidi(drums));
    expect(map.at(0)).toMatchObject({ bar: 1, beat: 1, bpm: 120, timeSignature: [4, 4] });
    expect(map.timeOf(2)).toBe(2000);
    expect(map.bpmAt(300000)).toBe(120);
    expectRoundTrips(map, 64);
  });

  it('follows tempo changes in a file', () => {
    // Two quarter notes at 120 (1000 ms), then 60 from there on.
    const file = smf(1, 480, [
      [[0, ...tempo(120)], [960, ...tempo(60)], [0, ...END]],
      quarters(4),
    ]);
    const map = mapOf(parseMidi(file));
    expect(map.quartersAt(1000)).toBeCloseTo(2, 9);
    expect(map.quartersAt(2000)).toBeCloseTo(3, 9);
    expect(map.bpmAt(500)).toBe(120);
    expect(map.bpmAt(1500)).toBe(60);
    expect(map.at(2000)).toMatchObject({ bar: 1, beat: 4, bpm: 60 });
    expect(map.timeOf(2)).toBeCloseTo(3000, 6);
    // The beat on which the tempo changes already has the new tempo; the one before does not.
    expect(map.beatAt(2)).toMatchObject({ time: 1000, bpm: 60 });
    expect(map.beatAt(1)).toMatchObject({ time: 500, bpm: 120 });
    // Past the last event the last tempo carries on.
    expect(map.timeAtQuarters(8)).toBeCloseTo(7000, 6);
    expect(map.quartersAt(7000)).toBeCloseTo(8, 9);
    expectRoundTrips(map, 16);
    expectContinuous(map, -500, 8000);
  });

  it('is exact under a fixed-bpm override, where the tempo events of the file no longer apply', () => {
    const file = smf(1, 480, [
      [[0, ...tempo(120)], [960, ...tempo(60)], [0, ...END]],
      quarters(4),
    ]);
    const timeline = parseMidi(file, { bpm: 100 });
    // The events still say what the file said.
    expect(timeline.events.filter((event) => event.meta === 'setTempo').map((event) => event.bpm)).toEqual([120, 60]);
    const map = mapOf(timeline);
    for (const ms of [0, 500, 1199, 1200, 1201, 2400, 60000]) expect(map.bpmAt(ms)).toBe(100);
    expect(map.quartersAt(600)).toBeCloseTo(1, 9);
    expect(map.timeOf(2)).toBeCloseTo(2400, 6);
    expect(map.beatAt(2)).toMatchObject({ bar: 1, beat: 3, bpm: 100 });
    expectRoundTrips(map, 32);
  });

  it('stays exact at a tempo MIDI cannot store exactly', () => {
    // 140 bpm becomes 428571 microseconds per quarter note: 140.0000233 bpm.
    const map = mapOf(parseMidi(smf(0, 96, [quarters(64, [[0, ...tempo(140)]])])));
    expect(map.bpmAt(0)).toBe(140);
    expectRoundTrips(map, 400);
    const odd = mapOf(parseMidi(smf(0, 96, [quarters(64)]), { bpm: 174 }));
    expect(odd.bpmAt(0)).toBe(174);
    expectRoundTrips(odd, 400);
  });

  it('falls back to the tempo of the timeline when no event has any length to measure', () => {
    const timeline = parseMidi(smf(0, 480, [[[0, ...tempo(90)], [0, 0x90, 60, 100], [0, ...END]]]));
    const map = mapOf(timeline);
    expect(map.bpmAt(0)).toBe(90);
    // 90 bpm is stored as 666667 microseconds per quarter note: a hair under 90.
    expect(map.timeOf(2)).toBeCloseTo((4 * 60000) / (timeline.bpm as number), 6);
    expect(map.timeOf(2)).toBeCloseTo(2666.668, 6);
  });

  it('integrates hand-written tempo events', () => {
    const events: MidiEventInput[] = [
      { type: 'meta', meta: 'setTempo', bpm: 120, time: 0 },
      { time: 0, note: 60 },
      { type: 'meta', meta: 'setTempo', bpm: 60, time: 1000 },
      { time: 4000, note: 62 },
    ];
    const map = mapOf(createTimeline(events));
    expect(map.quartersAt(1000)).toBe(2);
    expect(map.quartersAt(2000)).toBe(3);
    expect(map.bpmAt(999)).toBe(120);
    expect(map.bpmAt(1000)).toBe(60);
    expect(map.timeOf(2)).toBe(3000);
    expectRoundTrips(map, 16);
    expectContinuous(map, 0, 5000);

    // They win over the bpm argument, which only fills in what comes before the first of them.
    const late = createTimeline([{ type: 'meta', meta: 'setTempo', bpm: 90, time: 2000 }]);
    expect(mapOf(late).bpmAt(0)).toBe(90);
    const led = mapOf(late, 120);
    expect(led.bpmAt(0)).toBe(120);
    expect(led.bpmAt(2000)).toBe(90);
    expect(led.quartersAt(2000)).toBe(4);
  });

  it('does not compare ticks across the tracks of a format 2 file', () => {
    const tracks: TrackEvent[][] = [
      [[0, ...tempo(120)], [480, 0x90, 60, 100], [480, ...tempo(60)], [480, 0x80, 60, 0], [0, ...END]],
      [[0, ...tempo(60)], [480, 0x90, 62, 100], [0, ...END]],
    ];
    // With its own tempos, the tempo events are all there is to go by.
    expect(mapOf(parseMidi(smf(2, 480, tracks))).bpmAt(1500)).toBe(60);
    // Under an override every tick sits on one line, and that line is the tempo.
    const fixed = mapOf(parseMidi(smf(2, 480, tracks), { bpm: 100 }));
    for (const ms of [0, 700, 5000]) expect(fixed.bpmAt(ms)).toBe(100);
  });

  it('has no tempo for SMPTE timing unless told one', () => {
    const file = smf(0, 0xe728, [[[0, 0x90, 60, 100], [1000, 0x80, 60, 0], [0, ...END]]]); // 25 fps, 40 ticks per frame
    expect(createTempoMap(parseMidi(file))).toBeNull();
    expect(mapOf(parseMidi(file), 128).bpmAt(0)).toBe(128);
  });
});

describe('createTempoMap: bars and beats', () => {
  const steady = mapOf(null, 120);

  it('counts bars and beats from 1 and phases from 0', () => {
    expect(steady.at(0)).toEqual({ bar: 1, beat: 1, beatPhase: 0, barPhase: 0, quarters: 0, bpm: 120, timeSignature: [4, 4] });
    expect(steady.at(750)).toMatchObject({ bar: 1, beat: 2, beatPhase: 0.5, barPhase: 0.375, quarters: 1.5 });
    expect(steady.at(2000)).toMatchObject({ bar: 2, beat: 1, beatPhase: 0, barPhase: 0 });
    expect(steady.timeOf(1)).toBe(0);
    expect(steady.timeOf(2)).toBe(2000);
    expect(steady.timeOf(2, 3)).toBe(3000);
    expect(steady.timeOf(2, 3.5)).toBe(3250);
    expect(steady.beatIndexAt(1250)).toBe(2.5);
    expect(steady.beatAt(5)).toEqual({ index: 5, bar: 2, beat: 2, downbeat: false, time: 2500, bpm: 120, timeSignature: [4, 4] });
    expect(steady.beatAt(8)).toMatchObject({ bar: 3, beat: 1, downbeat: true, time: 4000 });
    // A beat past the end of the bar is a beat of the next one.
    expect(steady.timeOf(1, 5)).toBe(steady.timeOf(2));
  });

  it('gives bar 1, beat 1 before the start, and counts beats backwards from there', () => {
    expect(steady.at(-100)).toMatchObject({ bar: 1, beat: 1, beatPhase: 0, barPhase: 0, quarters: 0 });
    expect(steady.beatIndexAt(-250)).toBe(-0.5);
    expect(steady.quartersAt(-500)).toBe(-1);
    expect(steady.timeAtQuarters(-1)).toBe(-500);
    expect(steady.beatAt(-1)).toMatchObject({ index: -1, bar: 0, beat: 4, time: -500 });
    expect(steady.timeOf(0)).toBe(-2000);
    expectContinuous(steady, -3000, 3000);
  });

  it('counts eighth notes in 6/8', () => {
    const map = mapOf(parseMidi(smf(0, 480, [quarters(12, [[0, ...timeSignature(6, 8)]])])));
    expect(map.at(0).timeSignature).toEqual([6, 8]);
    expect(map.at(625)).toMatchObject({ bar: 1, beat: 3, beatPhase: 0.5 });
    expect(map.at(1500)).toMatchObject({ bar: 2, beat: 1, barPhase: 0 });
    expect(map.at(1500).quarters).toBeCloseTo(3, 9);
    expect(map.beatAt(7)).toMatchObject({ bar: 2, beat: 2, time: 1750, downbeat: false });
    expect(map.timeOf(3)).toBeCloseTo(3000, 6);
    expect(map.timeOf(2, 4)).toBeCloseTo(2250, 6);
    expectRoundTrips(map, 60);
  });

  it('starts a new bar at a signature change and keeps counting beats', () => {
    // Two bars of 4/4, two of 3/4, then 6/8: the changes fall at 8 and 14 quarter notes.
    const file = smf(1, 480, [
      [[0, ...timeSignature(4, 4)], [8 * 480, ...timeSignature(3, 4)], [6 * 480, ...timeSignature(6, 8)], [0, ...END]],
      quarters(24),
    ]);
    const map = mapOf(parseMidi(file));
    expect(map.at(3999)).toMatchObject({ bar: 2, beat: 4, timeSignature: [4, 4] });
    expect(map.at(4000)).toMatchObject({ bar: 3, beat: 1, timeSignature: [3, 4] });
    expect(map.at(5500)).toMatchObject({ bar: 4, beat: 1 });
    expect(map.at(7000)).toMatchObject({ bar: 5, beat: 1, timeSignature: [6, 8] });
    expect(map.at(7250)).toMatchObject({ bar: 5, beat: 2 });
    expect(map.beatIndexAt(7000)).toBe(14);
    expect(map.beatIndexAt(7250)).toBe(15);
    expect(map.beatAt(14)).toMatchObject({ bar: 5, beat: 1, time: 7000, timeSignature: [6, 8] });
    expect(map.beatAt(13)).toMatchObject({ bar: 4, beat: 3, time: 6500, timeSignature: [3, 4] });
    expect(map.timeOf(3)).toBeCloseTo(4000, 6);
    expect(map.timeOf(5)).toBeCloseTo(7000, 6);
    expect(map.timeOf(6)).toBeCloseTo(8500, 6);
    // A beat past the end of a bar carries over into the next signature.
    expect(map.timeOf(4, 4)).toBeCloseTo(7000, 6);
    expectRoundTrips(map, 60);
    expectContinuous(map, 0, 12000);
  });

  it('cuts a bar, and a beat, short where a signature interrupts it', () => {
    const cutBar = mapOf(
      createTimeline([
        { type: 'meta', meta: 'timeSignature', timeSignature: [3, 4], time: 3000 }, // half way through bar 2
      ]),
      120,
    );
    expect(cutBar.at(2999)).toMatchObject({ bar: 2, beat: 2 });
    expect(cutBar.at(2500).barPhase).toBeCloseTo(0.5, 9); // of the two beats that are left of it
    expect(cutBar.at(3000)).toMatchObject({ bar: 3, beat: 1, beatPhase: 0, barPhase: 0, timeSignature: [3, 4] });
    expect(cutBar.beatAt(6)).toMatchObject({ bar: 3, beat: 1, time: 3000 });
    expect(cutBar.timeOf(4)).toBe(4500);
    expectRoundTrips(cutBar, 30);
    expectContinuous(cutBar, 0, 6000);

    const cutBeat = mapOf(createTimeline([{ type: 'meta', meta: 'timeSignature', timeSignature: [3, 4], time: 3250 }]), 120);
    // Beat 3 of bar 2 lasts half as long, and its phase still runs from 0 to 1.
    expect(cutBeat.at(3125)).toMatchObject({ bar: 2, beat: 3, beatPhase: 0.5 });
    expect(cutBeat.beatIndexAt(3125)).toBe(6.5);
    expect(cutBeat.beatAt(7)).toMatchObject({ bar: 3, beat: 1, time: 3250 });
    expectRoundTrips(cutBeat, 30);
    expectContinuous(cutBeat, 0, 6000);
  });

  it('lets a later signature at the same moment replace an earlier one, and ignores nonsense', () => {
    const map = mapOf(
      createTimeline([
        { type: 'meta', meta: 'timeSignature', timeSignature: [3, 4], time: 0 },
        { type: 'meta', meta: 'timeSignature', timeSignature: [5, 4], time: 0 },
        { type: 'meta', meta: 'timeSignature', timeSignature: [0, 4], time: 1000 },
        { type: 'meta', meta: 'timeSignature', timeSignature: [4, 0], time: 1000 },
        // A beat this short is no beat: counting them would never end.
        { type: 'meta', meta: 'timeSignature', timeSignature: [4, 2 ** 64], time: 1000 },
        { type: 'meta', meta: 'timeSignature', timeSignature: [4, 256], time: 1000 },
        { type: 'meta', meta: 'timeSignature', timeSignature: [4, Infinity], time: 1000 },
      ]),
      120,
    );
    expect(map.at(0).timeSignature).toEqual([5, 4]);
    expect(map.timeOf(2)).toBe(2500);
    expect(map.at(2400)).toMatchObject({ bar: 1, beat: 5 });
    expect(map.at(3000).timeSignature).toEqual([5, 4]);
    expect(map.beatIndexAt(3000)).toBe(6);

    // The shortest beat that is still taken: a 128th note.
    const fine = mapOf(createTimeline([{ type: 'meta', meta: 'timeSignature', timeSignature: [4, 128], time: 0 }]), 120);
    expect(fine.at(0).timeSignature).toEqual([4, 128]);
    expect(fine.beatIndexAt(500)).toBe(32);
  });
});
