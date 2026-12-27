/** Players on clocks the tests control, shared by the test files. Restore mocks and globals after each test. */
import { vi } from 'vitest';
import { MidiCore } from '../src/midi/core';
import { createMidiPlayer, type MidiPlayerOptions } from '../src/midi/player';
import { loadSource, type MidiSource } from '../src/midi/sources';
import type { MidiEventInput, MidiTimeline } from '../src/midi/types';

// Timelines without a player, under the names the root library has for them, so that the tests
// the two libraries share read the same. Here the Rust core does the parsing and the building.
export const parseMidi = (bytes: Uint8Array, options: { bpm?: number } = {}): MidiTimeline => new MidiCore().loadSmf(bytes, options.bpm);
export const createTimeline = (events: MidiEventInput[]): MidiTimeline => loadSource(new MidiCore(), events);
export const toTimeline = (source: MidiSource): MidiTimeline => loadSource(new MidiCore(), source);

export const beat: MidiEventInput[] = [
  { time: 0, note: 'kick', duration: 50 },
  { time: 500, note: 'snare', duration: 50 },
  { time: 1000, note: 'kick', duration: 50, velocity: 64 },
  { time: 1500, note: 'snare', duration: 50 },
];

/** A player on a clock the test moves by hand. */
export async function manual(events: MidiEventInput[] | null = beat, options: MidiPlayerOptions = {}) {
  const clock = { ms: 0 };
  const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false, ...options });
  if (events) await player.load({ midi: events });
  const at = (ms: number): void => {
    clock.ms = ms;
    player.update();
  };
  return { player, at, clock };
}

/** A player on its own clock, which runs on the wall time the test sets. */
export function builtIn(options: MidiPlayerOptions = {}) {
  const wall = { ms: 0 };
  vi.spyOn(performance, 'now').mockImplementation(() => wall.ms);
  const player = createMidiPlayer({ autoUpdate: false, ...options });
  /** Runs frames of `step` milliseconds until the wall clock shows `until`. */
  const run = (until: number, step = 100): void => {
    while (wall.ms < until) {
      wall.ms = Math.min(until, wall.ms + step);
      player.update();
    }
  };
  return { player, wall, run };
}

/** As much of an `<audio>` element as the player touches. The test moves `currentTime` itself. */
export class FakeMedia {
  duration = 10;
  private position = 0;
  get currentTime(): number {
    return this.position;
  }
  set currentTime(seconds: number) {
    this.position = seconds;
    if (seconds < this.duration) this.ended = false; // seeking back from the end
  }
  paused = true;
  ended = false;
  loop = false;
  playbackRate = 1;
  error: { code: number; message: string } | null = null;
  private readonly listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, listener: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)?.add(listener);
  }
  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }
  play(): Promise<void> {
    if (this.ended) this.currentTime = 0;
    this.paused = false;
    this.ended = false;
    this.emit('play');
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
    this.emit('pause');
  }
  /** What a real element does when it reaches its end without `loop`. */
  finish(): void {
    this.currentTime = this.duration;
    this.ended = true;
    this.paused = true;
    this.emit('pause');
    this.emit('ended');
  }
  /** What a real element does when its audio cannot be fetched or decoded. */
  fail(message: string, code = 4): void {
    this.error = { code, message };
    this.emit('error');
  }
}

/** A player that follows a fake audio element. */
export async function withMedia(events: MidiEventInput[], options: MidiPlayerOptions = {}) {
  vi.stubGlobal('HTMLMediaElement', FakeMedia);
  const element = new FakeMedia();
  const player = createMidiPlayer({ autoUpdate: false, analyser: false, ...options });
  await player.load({ midi: events, audio: element as unknown as HTMLMediaElement });
  const at = (ms: number): void => {
    element.currentTime = ms / 1000;
    player.update();
  };
  return { player, element, at };
}

/** "noteOn@500" for every note event a player delivers. */
export function logNotes(player: ReturnType<typeof createMidiPlayer>): string[] {
  const seen: string[] = [];
  player.on({ type: ['noteOn', 'noteOff'] }, ({ events }) => seen.push(...events.map((event) => `${event.type}@${event.time}`)));
  return seen;
}

// Four bars' worth of material for the loop tests: a snare that ends exactly on 2000, and a
// kick that starts there.
export const bars: MidiEventInput[] = [
  { time: 0, note: 'kick', duration: 100 },
  { time: 1000, note: 'snare', duration: 1000 },
  { time: 2000, note: 'kick', duration: 100 },
  { time: 3000, note: 'snare', duration: 100 },
];
