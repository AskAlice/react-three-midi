// Musical time: where the bars and beats of a timeline fall, and how fast it is going.
//
// This file imports nothing and is the same, byte for byte, in both libraries. It describes the
// few fields it reads itself; the events and timelines of either library fit that description.

/** What is read from an event. Every `MidiEvent` fits. */
export interface TempoSourceEvent {
  time: number;
  tick?: number;
  meta?: string;
  bpm?: number;
  timeSignature?: [number, number];
}

/** What is read from a timeline. Every `MidiTimeline` fits. */
export interface TempoSource {
  events: readonly TempoSourceEvent[];
  format: number | null;
  ticksPerBeat: number | null;
  bpm: number | null;
}

export interface MusicalTime {
  /** Bar number, from 1. */
  bar: number;
  /** Beat within the bar, from 1. A beat is the unit of the time signature: an eighth note in 6/8. */
  beat: number;
  /** How far through this beat, 0 to 1. */
  beatPhase: number;
  /** How far through this bar, 0 to 1. */
  barPhase: number;
  /** Quarter notes since the start, with fraction. */
  quarters: number;
  /** Tempo here, in quarter notes per minute, to a thousandth. */
  bpm: number;
  /** [numerator, denominator] in force here. Shared between results: do not change it. */
  timeSignature: [number, number];
}

export interface MidiBeat {
  /** Beats since the start, from 0. */
  index: number;
  /** Bar number, from 1. */
  bar: number;
  /** Beat within the bar, from 1. */
  beat: number;
  /** True on the first beat of a bar. */
  downbeat: boolean;
  /** Where the beat falls in the timeline, in milliseconds. */
  time: number;
  /** Tempo at the beat, in quarter notes per minute, to a thousandth. */
  bpm: number;
  /** [numerator, denominator] in force at the beat. Shared between results: do not change it. */
  timeSignature: [number, number];
}

export interface TempoMap {
  /** Musical position of a time in milliseconds. Times before 0 give bar 1, beat 1, phase 0. */
  at(ms: number): MusicalTime;
  /** Milliseconds at which a bar (and beat in it) starts. Both count from 1. */
  timeOf(bar: number, beat?: number): number;
  /** Beats since the start at a time, with fraction; negative before 0. */
  beatIndexAt(ms: number): number;
  /** The beat with this index. */
  beatAt(index: number): MidiBeat;
  /** Quarter notes since the start at a time, with fraction; negative before 0. */
  quartersAt(ms: number): number;
  /** Milliseconds at which this many quarter notes have passed. */
  timeAtQuarters(quarters: number): number;
  /** Tempo at a time, in quarter notes per minute, to a thousandth. */
  bpmAt(ms: number): number;
}

/** A stretch of one tempo: from `time` on, `rate` quarter notes pass per millisecond. */
interface Segment {
  time: number;
  quarters: number;
  rate: number;
}

/** A stretch of one time signature. It starts on a bar line of its own. */
interface Region {
  /** Where it starts, in quarter notes. */
  quarters: number;
  /** Where the next one starts. */
  end: number;
  signature: [number, number];
  /** Beats in a full bar. */
  numerator: number;
  /** Quarter notes in a full bar, and in a beat. */
  barLength: number;
  beatLength: number;
  /** Bars and beats before it. */
  bar: number;
  beat: number;
}

// A position this close to a line, as a fraction of a beat or bar, counts as on it. Times come
// out of floating-point divisions, and a beat must not be missed, or a bar counted twice, over
// the last bit of one.
const EPSILON = 1e-6;
/** The same idea for positions in quarter notes. */
const TINY = 1e-9;
// The shortest beat that is taken for one is a 128th note. A file stores the denominator as a
// power of two and may claim anything up to 2 to the 255th; beats that short are not music, and
// counting them through a single frame would never end.
const MAX_DENOMINATOR = 128;

const positive = (value: number | null | undefined): number | null =>
  typeof value === 'number' && value > 0 && Number.isFinite(value) ? value : null;

const constant = (bpm: number): Segment[] => [{ time: 0, quarters: 0, rate: bpm / 60000 }];

// MIDI stores tempo in whole microseconds per quarter note, so a thousandth of a bpm is all it
// can tell apart at ordinary tempos; rounding keeps 120 from showing as 119.99999999999999.
const toBpm = (rate: number): number => Math.round(rate * 6e7) / 1000;

/** Index of the last item whose `key` is <= `value`; 0 when there is none. */
function lastAtOrBefore<K extends string>(items: ReadonlyArray<Record<K, number>>, key: K, value: number): number {
  let low = 0;
  let high = items.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (items[mid][key] <= value) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * Tempo from the ticks of a file: a tick is a fixed fraction of a quarter note, so the tick and
 * the time of an event together say how many quarter notes had passed by then. That holds
 * whatever was done to the times, including a fixed-bpm override, which leaves the tempo events
 * of the file in place with numbers that no longer apply.
 */
function fromTicks(timeline: TempoSource, fallback: number | null): Segment[] | null {
  const ticksPerBeat = positive(timeline.ticksPerBeat);
  // The tracks of a format 2 file each have a tempo map of their own: their ticks do not compare.
  if (!ticksPerBeat || timeline.format === 2) return null;

  // Tempo can only change at a tempo event, so those, the start and the last event are enough.
  const anchors: Array<[time: number, quarters: number]> = [[0, 0]];
  const add = (event: TempoSourceEvent): void => {
    const [time, quarters] = anchors[anchors.length - 1];
    const here = (event.tick as number) / ticksPerBeat;
    if (event.time > time && here > quarters) anchors.push([event.time, here]);
  };
  let last: TempoSourceEvent | null = null;
  for (const event of timeline.events) {
    if (typeof event.tick !== 'number') continue;
    last = event;
    if (event.meta === 'setTempo') add(event);
  }
  if (!last) return null;
  add(last);

  const segments: Segment[] = [];
  for (let i = 0; i + 1 < anchors.length; i++) {
    const rate = (anchors[i + 1][1] - anchors[i][1]) / (anchors[i + 1][0] - anchors[i][0]);
    const previous = segments[segments.length - 1];
    // A tempo event that changes nothing (all of them, under an override) does not split a segment.
    if (previous && Math.abs(rate - previous.rate) <= previous.rate * 1e-9) continue;
    segments.push({ time: anchors[i][0], quarters: anchors[i][1], rate });
  }
  // Past the last event the last tempo that lasted carries on. Nothing lasted when every event
  // sits at the very start.
  if (segments.length) return segments;
  return fallback ? constant(fallback) : null;
}

/**
 * True when every tick sits on the straight line of `timeline.bpm`: one tempo throughout,
 * whatever the tempo events say. This is how a fixed-bpm override shows in a format 2 file.
 */
function atOneTempo(timeline: TempoSource): boolean {
  const ticksPerBeat = positive(timeline.ticksPerBeat);
  const bpm = positive(timeline.bpm);
  if (!ticksPerBeat || !bpm) return false;
  const msPerTick = 60000 / (bpm * ticksPerBeat);
  let seen = false;
  for (const event of timeline.events) {
    if (typeof event.tick !== 'number') continue;
    seen = true;
    if (Math.abs(event.time - event.tick * msPerTick) > 1e-6 * Math.max(1, event.time)) return false;
  }
  return seen;
}

/** Tempo from tempo events that say their own bpm and time, as hand-written ones do. */
function fromTempoEvents(timeline: TempoSource, fallback: number | null): Segment[] | null {
  const changes = timeline.events.filter(
    (event) => event.meta === 'setTempo' && positive(event.bpm) !== null && Number.isFinite(event.time),
  );
  if (!changes.length || atOneTempo(timeline)) return null;
  // Before the first change: the tempo the timeline states, else the one that change sets.
  const segments = constant(fallback ?? (changes[0].bpm as number));
  for (const change of changes) {
    const last = segments[segments.length - 1];
    const rate = (change.bpm as number) / 60000;
    // At the start, or two at the same moment: the later one counts.
    if (change.time <= last.time) last.rate = rate;
    else if (rate !== last.rate) {
      segments.push({ time: change.time, quarters: last.quarters + (change.time - last.time) * last.rate, rate });
    }
  }
  return segments;
}

/**
 * Works out bars, beats and tempo for a timeline. Returns null when no tempo is known.
 *
 * The tempo comes from, in this order: the ticks of a file (exact, also with tempo changes and
 * under a fixed-bpm override); tempo events that carry `bpm` and `time`; `timeline.bpm`; the
 * `bpm` argument. Time signatures come from events with `timeSignature`; without any it is 4/4.
 * A new signature starts a new bar where it falls. One that makes no sense is passed over: a
 * numerator that is not a whole number from 1 up, or a denominator that is not above 0 and at
 * most 128.
 */
export function createTempoMap(timeline: TempoSource | null, bpm?: number | null): TempoMap | null {
  const fallback = positive(timeline?.bpm) ?? positive(bpm);
  const ticked = timeline ? fromTicks(timeline, fallback) : null;
  const found = ticked ?? (timeline ? fromTempoEvents(timeline, fallback) : null) ?? (fallback ? constant(fallback) : null);
  if (!found) return null;
  const segments: Segment[] = found;
  const ticksPerBeat = ticked && timeline ? timeline.ticksPerBeat : null;

  const quartersAt = (ms: number): number => {
    const segment = segments[lastAtOrBefore(segments, 'time', ms)];
    return segment.quarters + (ms - segment.time) * segment.rate;
  };
  const timeAtQuarters = (quarters: number): number => {
    const segment = segments[lastAtOrBefore(segments, 'quarters', quarters)];
    return segment.time + (quarters - segment.quarters) / segment.rate;
  };
  // Asked by position rather than by time, and a hair late, so that the beat on which the tempo
  // changes already reports the new one.
  const bpmOf = (quarters: number): number => toBpm(segments[lastAtOrBefore(segments, 'quarters', quarters + TINY)].rate);

  const regions: Region[] = [];
  const open = (quarters: number, [numerator, denominator]: [number, number], bar: number, beat: number): void => {
    regions.push({
      quarters,
      end: Infinity,
      signature: [numerator, denominator],
      numerator,
      barLength: (numerator * 4) / denominator,
      beatLength: 4 / denominator,
      bar,
      beat,
    });
  };
  open(0, [4, 4], 0, 0);
  for (const event of timeline?.events ?? []) {
    const signature = event.timeSignature;
    if (!signature || !Number.isInteger(signature[0]) || signature[0] < 1 || !positive(signature[1])) continue;
    if (signature[1] > MAX_DENOMINATOR) continue;
    const last = regions[regions.length - 1];
    const quarters = ticksPerBeat && typeof event.tick === 'number' ? event.tick / ticksPerBeat : quartersAt(event.time);
    const span = quarters - last.quarters;
    if (!(span > EPSILON * last.beatLength)) {
      // At the start, or where another signature was just set: it replaces that one.
      regions.pop();
      open(last.quarters, signature, last.bar, last.beat);
      continue;
    }
    // The bar a signature interrupts is cut short there, and so is the beat it interrupts.
    const full = Math.floor(span / last.barLength + EPSILON);
    const rest = span - full * last.barLength;
    const cut = rest > EPSILON * last.beatLength;
    last.end = quarters;
    open(
      quarters,
      signature,
      last.bar + full + (cut ? 1 : 0),
      last.beat + full * last.numerator + (cut ? Math.ceil(rest / last.beatLength - EPSILON) : 0),
    );
  }

  // Where a position falls among the bars and beats. Filled in by `frame` and read straight
  // away by whoever called it, so that looking up a position creates nothing.
  let region = regions[0];
  let barInRegion = 0;
  let beatInBar = 0;
  let barStart = 0;
  let barEnd = 0;
  let beatStart = 0;
  let beatEnd = 0;

  const frame = (index: number, bars: number, beats: number): void => {
    region = regions[index];
    barInRegion = bars;
    beatInBar = beats;
    barStart = region.quarters + bars * region.barLength;
    barEnd = Math.min(barStart + region.barLength, region.end);
    beatStart = barStart + beats * region.beatLength;
    beatEnd = Math.min(beatStart + region.beatLength, barEnd);
  };

  /** Finds the bar and beat a position in quarter notes is in. */
  const place = (quarters: number): void => {
    let index = lastAtOrBefore(regions, 'quarters', quarters + TINY);
    let bars = Math.floor((quarters - regions[index].quarters) / regions[index].barLength + EPSILON);
    // Within a rounding error of the next signature: it is there.
    if (regions[index].quarters + bars * regions[index].barLength >= regions[index].end - TINY) {
      index++;
      bars = 0;
    }
    const { barLength, beatLength, end } = regions[index];
    const start = regions[index].quarters + bars * barLength;
    const beatsInBar = Math.max(1, Math.ceil((Math.min(start + barLength, end) - start) / beatLength - EPSILON));
    frame(index, bars, Math.min(beatsInBar - 1, Math.max(0, Math.floor((quarters - start) / beatLength + EPSILON))));
  };

  /** Finds the bar and beat of a whole beat index. Before 0 the first signature runs backwards. */
  const seat = (whole: number): void => {
    const index = lastAtOrBefore(regions, 'beat', whole);
    const into = whole - regions[index].beat;
    const bars = Math.floor(into / regions[index].numerator);
    frame(index, bars, into - bars * regions[index].numerator);
  };

  /** How far `quarters` is from `start` to `end`, snapped to 0 at the line. */
  const phase = (quarters: number, start: number, end: number): number => {
    const length = end - start;
    if (!(length > 0)) return 0;
    const value = (quarters - start) / length;
    return value < EPSILON ? 0 : Math.min(1, value);
  };

  /** Position in quarter notes of a beat index, with fraction: the reverse of `beatIndexAt`. */
  const quartersOfBeat = (index: number): number => {
    const whole = Math.floor(index);
    seat(whole);
    return beatStart + (index - whole) * (beatEnd - beatStart);
  };

  return {
    at(ms) {
      const quarters = quartersAt(Math.max(0, ms));
      place(quarters);
      return {
        bar: region.bar + barInRegion + 1,
        beat: beatInBar + 1,
        beatPhase: phase(quarters, beatStart, beatEnd),
        barPhase: phase(quarters, barStart, barEnd),
        quarters,
        bpm: bpmOf(quarters),
        timeSignature: region.signature,
      };
    },
    timeOf(bar, beat = 1) {
      const from = regions[lastAtOrBefore(regions, 'bar', Math.floor(bar - 1))];
      return timeAtQuarters(quartersOfBeat(from.beat + (bar - 1 - from.bar) * from.numerator + (beat - 1)));
    },
    beatIndexAt(ms) {
      const quarters = quartersAt(ms);
      place(quarters);
      return region.beat + barInRegion * region.numerator + beatInBar + phase(quarters, beatStart, beatEnd);
    },
    beatAt(index) {
      const whole = Math.floor(index);
      seat(whole);
      return {
        index: whole,
        bar: region.bar + barInRegion + 1,
        beat: beatInBar + 1,
        downbeat: beatInBar === 0,
        time: timeAtQuarters(beatStart),
        bpm: bpmOf(beatStart),
        timeSignature: region.signature,
      };
    },
    quartersAt,
    timeAtQuarters,
    bpmAt: (ms) => bpmOf(quartersAt(ms)),
  };
}
