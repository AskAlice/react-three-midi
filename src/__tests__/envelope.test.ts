import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEnvelope } from '../core/envelope.js';
import type { MidiEventInput } from '../core/types.js';
import { manual } from './harness.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** A player on a hand-moved clock, with wall time (which envelopes fade by) moved along with it. */
async function staged(events: MidiEventInput[], options = {}) {
  let wall = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => wall);
  const { player, at } = await manual(events, { maxCatchUp: 5000, ...options });
  /** A frame at this position, this many milliseconds after the previous one. */
  const frame = (ms: number, elapsed: number): void => {
    wall += elapsed;
    at(ms);
  };
  return { player, frame };
}

const held: MidiEventInput[] = [{ time: 0, note: 60, duration: 1000, velocity: 127 }];

describe('createEnvelope: attack', () => {
  it('rises to the peak over the attack time, then falls', async () => {
    const { player, frame } = await staged([{ time: 0, note: 'kick' }]);
    const kick = createEnvelope(player, 'kick', { attack: 100, decay: 200, velocity: false });
    frame(0, 10);
    expect(kick.current).toBe(0); // the frame of the hit: the rise starts here
    frame(50, 50);
    expect(kick.current).toBeCloseTo(0.5);
    frame(100, 50);
    expect(kick.current).toBe(1);
    frame(200, 100);
    expect(kick.current).toBeCloseTo(0.25);
    frame(400, 200);
    expect(kick.current).toBe(0);
  });

  it('rises from where the value is, never from below it', async () => {
    const { player, frame } = await staged([
      { time: 0, note: 'kick' },
      { time: 200, note: 'kick' },
    ]);
    const kick = createEnvelope(player, 'kick', { attack: 100, decay: 200, velocity: false });
    frame(0, 10);
    frame(100, 100); // at the peak
    frame(200, 100); // hit again while still at the peak: nothing to rise to, so it stays...
    expect(kick.current).toBe(1);
    frame(250, 50); // ...and falls from there, instead of starting a rise from 0
    expect(kick.current).toBeCloseTo(0.5625);

    const again = await staged([
      { time: 0, note: 'kick' },
      { time: 300, note: 'kick' },
    ]);
    const second = createEnvelope(again.player, 'kick', { attack: 100, decay: 200, velocity: false });
    again.frame(0, 10);
    again.frame(100, 100);
    again.frame(200, 100);
    expect(second.current).toBeCloseTo(0.25);
    again.frame(300, 100); // hit again while at 0.25 on the way down... the fall of this frame is not taken
    const before = second.current;
    again.frame(350, 50);
    expect(second.current).toBeCloseTo(before + (1 - before) / 2);
    expect(second.current).toBeGreaterThan(before);
  });

  it('lets a louder hit during the rise raise the peak without starting over', async () => {
    const { player, frame } = await staged([
      { time: 0, note: 'kick', velocity: 64 },
      { time: 50, note: 'kick', velocity: 127 },
    ]);
    const kick = createEnvelope(player, 'kick', { attack: 100, decay: 200 });
    frame(0, 10);
    frame(50, 50);
    frame(100, 50);
    expect(kick.current).toBe(1); // reached 100 ms after the first hit
  });
});

describe('createEnvelope: hits', () => {
  it('is not pulled down by a softer hit after a louder one', async () => {
    const { player, frame } = await staged([
      { time: 0, note: 'kick', velocity: 127 },
      { time: 100, note: 'kick', velocity: 32 },
    ]);
    const kick = createEnvelope(player, 'kick', { decay: 1000 });
    frame(0, 10);
    frame(50, 50);
    expect(kick.current).toBeCloseTo(0.9025);
    frame(100, 50);
    expect(kick.current).toBeCloseTo(0.9025); // not 32 / 127
    frame(150, 50);
    expect(kick.current).toBeCloseTo(0.9025 * 0.9025); // and it falls on from there
  });

  it('ignores events that carry no level, such as the note-offs an open filter lets through', async () => {
    const { player, frame } = await staged([{ time: 0, note: 60, duration: 100, velocity: 127 }]);
    const any = createEnvelope(player, null, { decay: 1000 });
    frame(0, 10);
    frame(100, 100); // the note-off, velocity 0
    expect(any.current).toBeCloseTo(0.81);
  });

  it('never takes a release for a hit, whatever velocity the note-off carries', async () => {
    // Files often write a release velocity: the demo drum loop ends every note with 64.
    const { player, frame } = await staged([
      { time: 0, note: 60, velocity: 127 },
      { type: 'noteOff', time: 100, note: 60, velocity: 64 },
    ]);
    const any = createEnvelope(player, null, { decay: 1000 });
    const flat = createEnvelope(player, null, { decay: 1000, velocity: false });
    const pad = createEnvelope(player, (event) => event.note === 60, { decay: 50, hold: true, sustain: 0.3 });
    frame(0, 10);
    frame(90, 90);
    expect(pad.current).toBeCloseTo(0.3);
    frame(100, 10); // the note-off
    expect(any.current).toBeCloseTo(0.81); // not back up to 64 / 127
    expect(flat.current).toBeCloseTo(0.81); // nor to 1
    expect(pad.current).toBeCloseTo(0.3); // held at the sustain level until now
    frame(125, 25);
    expect(pad.current).toBeCloseTo(0.075); // and falling from it
  });
});

describe('createEnvelope: hold', () => {
  it('falls to the sustain level while held, and to 0 once released', async () => {
    const { player, frame } = await staged(held);
    const pad = createEnvelope(player, 60, { decay: 100, hold: true, sustain: 0.5 });
    frame(0, 10);
    expect(pad.current).toBe(1);
    frame(50, 50);
    expect(pad.current).toBeCloseTo(0.625);
    frame(200, 150);
    expect(pad.current).toBe(0.5);
    frame(900, 700);
    expect(pad.current).toBe(0.5);
    frame(1000, 100); // released
    expect(pad.current).toBe(0.5);
    frame(1050, 50);
    expect(pad.current).toBeCloseTo(0.125);
    frame(1200, 150);
    expect(pad.current).toBe(0);
  });

  it('lets go when a jump clears the held notes without a note-off', async () => {
    const { player, frame } = await staged(held, { maxCatchUp: 500 });
    const pad = createEnvelope(player, 60, { decay: 100, hold: true });
    frame(0, 10);
    frame(100, 100);
    expect(pad.current).toBe(1);
    frame(5000, 100); // a seek: the note is no longer down, and no note-off said so
    expect(player.isNoteOn(60)).toBe(false);
    frame(5050, 50);
    expect(pad.current).toBeCloseTo(0.25);
    frame(5200, 150);
    expect(pad.current).toBe(0);
  });

  it('lets go with a predicate filter, which says nothing about note-offs', async () => {
    const { player, frame } = await staged(held);
    const pad = createEnvelope(player, (event) => event.type === 'noteOn' && event.note === 60, { decay: 100, hold: true });
    frame(0, 10);
    frame(900, 890);
    expect(pad.current).toBe(1);
    frame(1000, 100);
    frame(1050, 50);
    expect(pad.current).toBeCloseTo(0.25);
  });

  it('stays up until the last of several notes is released, and for a note shorter than a frame not at all', async () => {
    const { player, frame } = await staged([
      { time: 0, note: 60, duration: 300, velocity: 127 },
      { time: 100, note: 64, duration: 600, velocity: 127 },
      { time: 2000, note: 60, duration: 5, velocity: 127 },
    ]);
    const pad = createEnvelope(player, { note: [60, 64] }, { decay: 100, hold: true });
    frame(0, 10);
    frame(200, 200);
    frame(400, 200); // 60 released, 64 still down
    expect(pad.current).toBe(1);
    frame(700, 300); // 64 released
    frame(750, 50);
    expect(pad.current).toBeCloseTo(0.25);
    frame(2010, 1260); // struck and released within one frame
    expect(pad.current).toBe(1);
    frame(2060, 50);
    expect(pad.current).toBeCloseTo(0.25);
  });

  it('falls to the level of the note still held when a louder one is released', async () => {
    const soft = 40 / 127;
    // Legato: the loud note ends in the frame in which the soft one starts.
    const legato = await staged([
      { time: 0, note: 60, duration: 1000, velocity: 127 },
      { time: 1000, note: 64, duration: 1000, velocity: 40 },
    ]);
    const line = createEnvelope(legato.player, 'noteOn', { decay: 100, hold: true });
    legato.frame(0, 10);
    legato.frame(900, 890);
    expect(line.current).toBe(1);
    legato.frame(1000, 100);
    expect(line.current).toBe(1); // a softer hit does not pull the value down...
    legato.frame(1050, 50);
    expect(line.current).toBeCloseTo(soft + (1 - soft) * 0.25); // ...but it now falls to the soft note's level
    legato.frame(1500, 450);
    expect(line.current).toBeCloseTo(soft);
    legato.frame(2000, 500); // released
    legato.frame(2200, 200);
    expect(line.current).toBe(0);

    // Overlapping: the soft note starts under the loud one and outlasts it.
    const overlap = await staged([
      { time: 0, note: 60, duration: 1000, velocity: 127 },
      { time: 500, note: 64, duration: 1500, velocity: 40 },
    ]);
    const chord = createEnvelope(overlap.player, 'noteOn', { decay: 100, hold: true });
    overlap.frame(0, 10);
    overlap.frame(500, 490);
    overlap.frame(900, 400);
    expect(chord.current).toBe(1); // the loud note is still down
    overlap.frame(1000, 100); // it is released: the fall to the soft note's level starts here
    expect(chord.current).toBe(1);
    overlap.frame(1050, 50);
    expect(chord.current).toBeCloseTo(soft + (1 - soft) * 0.25);
    overlap.frame(1500, 450);
    expect(chord.current).toBeCloseTo(soft);
  });

  it('holds live notes that come from trigger()', async () => {
    const { player, frame } = await staged([]);
    const pad = createEnvelope(player, 'C4', { decay: 100, hold: true, velocity: false });
    player.trigger('C4');
    frame(10, 10);
    frame(500, 490);
    expect(pad.current).toBe(1);
    player.trigger({ type: 'noteOff', note: 'C4' });
    frame(510, 10);
    frame(560, 50);
    expect(pad.current).toBeCloseTo(0.25);
  });
});
