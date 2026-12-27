import { FilterField, KIND_INDEX, META_NAMES, META_TYPES, parseNoteName, type MidiCore } from './core';
import type { MetaName, MidiEvent, MidiEventType, NoteSpec } from './types';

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
  /** Meta event name(s), such as "marker" or "setTempo". A name that does not exist throws. */
  meta?: MetaName | MetaName[];
  minVelocity?: number;
  maxVelocity?: number;
  /** Extra check in JavaScript, run after everything above matched. */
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

const LEGACY_SUBTYPES: Record<number, MidiEventType> = {
  0x8: 'noteOff',
  0x9: 'noteOn',
  0xa: 'noteAftertouch',
  0xb: 'controlChange',
  0xc: 'programChange',
  0xd: 'channelAftertouch',
  0xe: 'pitchBend',
};

/** Maps a `midifile`-style subtype number (8 = noteOff, 9 = noteOn, ...) to an event type. */
export function legacySubtype(subtype: number): MidiEventType | undefined {
  return LEGACY_SUBTYPES[subtype];
}

const list = <T>(value: T | T[]): T[] => (Array.isArray(value) ? value : [value]);
const isEmptyList = (value: unknown): boolean => Array.isArray(value) && value.length === 0;
const never = (): boolean => false;

// Every name a meta filter may ask for, in the order of their type bytes. "unknown" stands for
// the types that have no name.
const META_NAME_LIST: readonly string[] = [...Object.values(META_NAMES), 'unknown'];

/** Throws unless `name` is a meta event name. One that does not exist is a typo, not a filter that never matches. */
export function checkMetaName(name: string): void {
  if (!META_NAME_LIST.includes(name)) throw new TypeError(`Unknown meta event "${name}". The names are: ${META_NAME_LIST.join(', ')}.`);
}

/** Returns the note number for a spec, or null when it cannot be read as a note. */
export function parseNote(spec: NoteSpec): number | null {
  if (typeof spec === 'number') return Number.isInteger(spec) && spec >= 0 && spec <= 127 ? spec : null;
  return parseNoteName(spec);
}

/** Like `parseNote`, but throws on input that is not a note. */
export function noteNumber(spec: NoteSpec): number {
  const note = parseNote(spec);
  if (note === null) {
    throw new TypeError(
      `"${spec}" is not a MIDI note. Use a number 0-127, a pitch such as "C4", or a GM drum name such as "kick".`,
    );
  }
  return note;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** 60 -> "C4". */
export function noteName(note: number): string {
  return `${NAMES[((note % 12) + 12) % 12]}${Math.floor(note / 12) - 1}`;
}

/** Expands the shorthand forms into a plain filter object. Predicates and null pass through. */
export function normalizeFilter(filter: MidiFilter): MidiFilterObject | ((event: MidiEvent) => boolean) | null {
  if (filter === null || filter === undefined) return null;
  if (typeof filter === 'function') return filter;
  if (typeof filter === 'number') return { type: 'noteOn', note: filter };
  if (typeof filter === 'string') {
    if (filter in KIND_INDEX) return { type: filter as MidiEventType };
    return { type: 'noteOn', note: noteNumber(filter) };
  }
  return filter;
}

/** What a subscription needs: a filter registered in the core, and / or a check in JavaScript. */
export interface CompiledFilter {
  /** Id of the filter inside the core, or null when only `test` decides. */
  id: number | null;
  test: ((event: MidiEvent) => boolean) | null;
}

/**
 * Registers a filter with the core, where matching happens. Throws on unknown note, event type
 * and meta names, so typos surface when you subscribe rather than never firing.
 */
export function compileFilter(core: MidiCore, filter: MidiFilter): CompiledFilter {
  const spec = normalizeFilter(filter);
  if (typeof spec === 'function') return { id: null, test: spec };
  if (spec === null) return { id: core.addFilter(() => {}), test: null };

  // Validate everything before touching the core, so a bad filter leaves nothing behind.
  const kinds: number[] = [];
  let channelOnly = false;
  const metas: number[] = [];
  if (typeof spec.type === 'number') {
    if (spec.type === 0xff) {
      kinds.push(KIND_INDEX.meta);
      if (spec.subtype !== undefined) metas.push(spec.subtype);
    } else if (spec.type === 0xf0 || spec.type === 0xf7) {
      kinds.push(KIND_INDEX.sysex);
    } else if (spec.subtype !== undefined) {
      const type = legacySubtype(spec.subtype);
      if (!type) throw new TypeError(`Unknown MIDI event subtype ${spec.subtype}.`);
      kinds.push(KIND_INDEX[type]);
    } else {
      channelOnly = true;
    }
  } else if (spec.type !== undefined) {
    for (const type of list(spec.type)) {
      if (!(type in KIND_INDEX)) throw new TypeError(`Unknown MIDI event type "${type}".`);
      kinds.push(KIND_INDEX[type]);
    }
  } else if (spec.note !== undefined) kinds.push(KIND_INDEX.noteOn);
  else if (spec.controller !== undefined) kinds.push(KIND_INDEX.controlChange);
  else if (spec.meta !== undefined) kinds.push(KIND_INDEX.meta);

  // "unknown" stands for every meta type without a name, which is not a list the core can
  // hold. A filter that asks for it is narrowed to meta events there and by name here.
  const metaNames = spec.meta === undefined ? [] : list(spec.meta);
  const byName = metaNames.includes('unknown');
  for (const name of metaNames) {
    checkMetaName(name);
    if (name === 'unknown') continue;
    if (!byName) metas.push(META_TYPES[name]);
  }
  let notes: number[] = [];
  let range: [number, number] | null = null;
  if (spec.note !== undefined) {
    if (typeof spec.note === 'object' && !Array.isArray(spec.note)) range = [noteNumber(spec.note.min), noteNumber(spec.note.max)];
    else notes = list(spec.note).map(noteNumber);
  }

  // An empty list allows nothing. Left to the core it would add no criterion and allow everything.
  if ([spec.type, spec.note, spec.channel, spec.track, spec.controller, spec.meta].some(isEmptyList)) return { id: null, test: never };

  let test = spec.test ?? null;
  if (byName) {
    const own = spec.test;
    test = (event) => event.meta !== undefined && metaNames.includes(event.meta) && (own ? own(event) : true);
  }

  const id = core.addFilter((add) => {
    for (const kind of kinds) add(FilterField.kind, kind);
    if (channelOnly) add(FilterField.channelOnly, 1);
    for (const meta of metas) add(FilterField.meta, meta);
    for (const note of notes) add(FilterField.note, note);
    if (range) {
      add(FilterField.minNote, range[0]);
      add(FilterField.maxNote, range[1]);
    }
    for (const channel of spec.channel === undefined ? [] : list(spec.channel)) add(FilterField.channel, channel);
    for (const track of spec.track === undefined ? [] : list(spec.track)) add(FilterField.track, track);
    for (const controller of spec.controller === undefined ? [] : list(spec.controller)) add(FilterField.controller, controller);
    if (spec.minVelocity !== undefined) add(FilterField.minVelocity, spec.minVelocity);
    if (spec.maxVelocity !== undefined) add(FilterField.maxVelocity, spec.maxVelocity);
  });
  return { id, test };
}

