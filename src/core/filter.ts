import { noteNumber, type NoteSpec } from './notes.js';
import { legacySubtype } from './timeline.js';
import type { MetaName, MidiEvent, MidiEventType } from './types.js';

export interface MidiFilterObject {
  /**
   * Event type(s) to match. When omitted it is inferred: "noteOn" if `note` is given,
   * "controlChange" if `controller` is given, "meta" if `meta` is given, otherwise any type.
   *
   * Numbers are accepted for code written against the `midifile` package:
   * `{ type: 8, subtype: 9 }` means noteOn, `{ type: 0xff, subtype: 0x51 }` means setTempo.
   */
  type?: MidiEventType | MidiEventType[] | number;
  /** Only together with a numeric `type`, see above. */
  subtype?: number;
  /** A note, several notes, or an inclusive range. Names like "C2" and "kick" work. */
  note?: NoteSpec | NoteSpec[] | { min: NoteSpec; max: NoteSpec };
  /** Channel(s), 0-15. */
  channel?: number | number[];
  track?: number | number[];
  controller?: number | number[];
  meta?: MetaName | MetaName[];
  minVelocity?: number;
  maxVelocity?: number;
  /** Extra check, run after everything above matched. */
  test?: (event: MidiEvent) => boolean;
}

/**
 * - an object: see `MidiFilterObject`
 * - an event type: `"noteOn"`
 * - a note: `36`, `"C2"`, `"kick"` (matches its noteOn)
 * - a predicate: `(event) => boolean`
 * - `null` / `undefined`: every event
 */
export type MidiFilter = MidiFilterObject | MidiEventType | NoteSpec | ((event: MidiEvent) => boolean) | null | undefined;

const EVENT_TYPES: ReadonlySet<string> = new Set<MidiEventType>([
  'noteOn',
  'noteOff',
  'noteAftertouch',
  'controlChange',
  'programChange',
  'channelAftertouch',
  'pitchBend',
  'sysex',
  'meta',
]);

const list = <T>(value: T | T[]): T[] => (Array.isArray(value) ? value : [value]);

/** Expands the shorthand forms into a plain filter object. Predicates and null pass through. */
export function normalizeFilter(filter: MidiFilter): MidiFilterObject | ((event: MidiEvent) => boolean) | null {
  if (filter === null || filter === undefined) return null;
  if (typeof filter === 'function') return filter;
  if (typeof filter === 'number') return { type: 'noteOn', note: filter };
  if (typeof filter === 'string') {
    if (EVENT_TYPES.has(filter)) return { type: filter as MidiEventType };
    return { type: 'noteOn', note: noteNumber(filter) };
  }
  return filter;
}

/** Compiles a filter into a predicate. Throws on unknown note names, so typos surface early. */
export function createMatcher(filter: MidiFilter): (event: MidiEvent) => boolean {
  const spec = normalizeFilter(filter);
  if (spec === null) return () => true;
  if (typeof spec === 'function') return spec;

  let types: Set<MidiEventType> | null = null;
  let metaType: number | null = null;
  let channelOnly = false;
  if (typeof spec.type === 'number') {
    if (spec.type === 0xff) {
      types = new Set(['meta']);
      if (spec.subtype !== undefined) metaType = spec.subtype;
    } else if (spec.type === 0xf0 || spec.type === 0xf7) {
      types = new Set(['sysex']);
    } else if (spec.subtype !== undefined) {
      const type = legacySubtype(spec.subtype);
      if (!type) throw new TypeError(`Unknown MIDI event subtype ${spec.subtype}.`);
      types = new Set([type]);
    } else {
      channelOnly = true;
    }
  } else if (spec.type !== undefined) {
    types = new Set(list(spec.type));
    for (const type of types) if (!EVENT_TYPES.has(type)) throw new TypeError(`Unknown MIDI event type "${type}".`);
  } else if (spec.note !== undefined) types = new Set(['noteOn']);
  else if (spec.controller !== undefined) types = new Set(['controlChange']);
  else if (spec.meta !== undefined) types = new Set(['meta']);

  let notes: Set<number> | null = null;
  let minNote = 0;
  let maxNote = 127;
  if (spec.note !== undefined) {
    if (typeof spec.note === 'object' && !Array.isArray(spec.note)) {
      minNote = noteNumber(spec.note.min);
      maxNote = noteNumber(spec.note.max);
    } else {
      notes = new Set(list(spec.note).map(noteNumber));
    }
  }
  const ranged = minNote > 0 || maxNote < 127;
  const channels = spec.channel === undefined ? null : new Set(list(spec.channel));
  const tracks = spec.track === undefined ? null : new Set(list(spec.track));
  const controllers = spec.controller === undefined ? null : new Set(list(spec.controller));
  const metas = spec.meta === undefined ? null : new Set<string>(list(spec.meta));
  const minVelocity = spec.minVelocity ?? 0;
  const maxVelocity = spec.maxVelocity ?? 127;
  const velocityBound = minVelocity > 0 || maxVelocity < 127;
  const test = spec.test;

  return (event) => {
    if (types && !types.has(event.type)) return false;
    if (channelOnly && (event.type === 'meta' || event.type === 'sysex')) return false;
    if (metaType !== null && event.metaType !== metaType) return false;
    if (notes && !notes.has(event.note as number)) return false;
    if (ranged && !((event.note as number) >= minNote && (event.note as number) <= maxNote)) return false;
    if (channels && !channels.has(event.channel as number)) return false;
    if (tracks && !tracks.has(event.track as number)) return false;
    if (controllers && !controllers.has(event.controller as number)) return false;
    if (metas && !metas.has(event.meta as string)) return false;
    if (velocityBound && !((event.velocity as number) >= minVelocity && (event.velocity as number) <= maxVelocity)) {
      return false;
    }
    return test ? test(event) : true;
  };
}

/**
 * A string that changes exactly when the filter's meaning changes, for use as a hook
 * dependency. Predicates all map to the same key: bindings call the latest one each frame.
 */
export function filterKey(filter: MidiFilter): string {
  if (typeof filter === 'function') return 'fn';
  if (filter === null || filter === undefined) return 'all';
  if (typeof filter !== 'object') return String(filter);
  return JSON.stringify(filter, (_key, value) => (typeof value === 'function' ? 'fn' : value));
}

/** The same filter, matching noteOff instead. Null when the filter is a predicate. */
export function noteOffFilter(filter: MidiFilter): MidiFilterObject | null {
  const spec = normalizeFilter(filter);
  if (typeof spec === 'function') return null;
  const { minVelocity: _min, maxVelocity: _max, subtype: _subtype, ...rest } = spec ?? {};
  return { ...rest, type: 'noteOff' };
}
