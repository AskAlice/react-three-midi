/** Minimal Standard MIDI File writer, just enough to build fixtures for the tests. */

export function vlq(value: number): number[] {
  const bytes = [value & 0x7f];
  while ((value >>= 7) > 0) bytes.unshift((value & 0x7f) | 0x80);
  return bytes;
}

const u16 = (value: number): number[] => [(value >> 8) & 0xff, value & 0xff];
const u32 = (value: number): number[] => [(value >>> 24) & 0xff, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));

/** [delta, ...message bytes] */
export type TrackEvent = [number, ...number[]];

export const tempo = (bpm: number): number[] => {
  const us = Math.round(60000000 / bpm);
  return [0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff];
};
export const text = (metaType: number, value: string): number[] => [0xff, metaType, ...vlq(value.length), ...ascii(value)];
export const END = [0xff, 0x2f, 0x00];

export function track(events: TrackEvent[]): number[] {
  const body = events.flatMap(([delta, ...message]) => [...vlq(delta), ...message]);
  return [...ascii('MTrk'), ...u32(body.length), ...body];
}

export function smf(format: number, division: number, tracks: TrackEvent[][]): Uint8Array {
  return Uint8Array.from([
    ...ascii('MThd'),
    ...u32(6),
    ...u16(format),
    ...u16(tracks.length),
    ...u16(division),
    ...tracks.flatMap(track),
  ]);
}

/** A time signature meta event: `timeSignature(6, 8)`. The denominator must be a power of two. */
export const timeSignature = (numerator: number, denominator: number): number[] => [
  0xff, 0x58, 0x04, numerator, Math.log2(denominator), 24, 8,
];
