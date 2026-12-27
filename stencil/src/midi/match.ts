// Filters as plain predicates, for looking ahead in a timeline (`eventsBetween`, `upcoming`).
//
// The events of a frame are matched inside the Rust core (see `compileFilter`); what is looked
// at here are events that have not been played yet, which the core does not report. Both read a
// filter the same way.
import { KIND_INDEX } from './core';
import { checkMetaName, legacySubtype, normalizeFilter, noteNumber, type MidiFilter } from './filter';
import type { MidiEvent, MidiEventType } from './types';

const list = <T>(value: T | T[]): T[] => (Array.isArray(value) ? value : [value]);

/** Compiles a filter into a predicate. Throws on unknown note, event type and meta names, so typos surface early. */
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
    for (const type of types) if (!(type in KIND_INDEX)) throw new TypeError(`Unknown MIDI event type "${type}".`);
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
  // As when subscribing: a meta name that does not exist is a typo, not a filter that never matches.
  for (const name of metas ?? []) checkMetaName(name);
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

type Matcher = (event: MidiEvent) => boolean;
const matchAll: Matcher = () => true;
const matchersByValue = new Map<string | number, Matcher>();
const matchersByIdentity = new WeakMap<object, Matcher>();

/**
 * `createMatcher` with a memory: a filter is compiled the first time it is seen. This is for
 * calls made on every frame, such as `player.upcoming()`. Object filters are recognised by
 * identity, so keep one in a constant instead of writing it out in the call, and do not change
 * it afterwards.
 */
export function cachedMatcher(filter: MidiFilter): Matcher {
  if (filter === null || filter === undefined) return matchAll;
  if (typeof filter === 'function') return filter;
  let match = typeof filter === 'object' ? matchersByIdentity.get(filter) : matchersByValue.get(filter);
  if (!match) {
    match = createMatcher(filter);
    if (typeof filter === 'object') matchersByIdentity.set(filter, match);
    else matchersByValue.set(filter, match);
  }
  return match;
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
