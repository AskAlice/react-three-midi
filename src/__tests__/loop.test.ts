import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMidiPlayer, type MidiPlayerState } from '../core/player.js';
import type { MidiEventInput } from '../core/types.js';
import { bars, beat, builtIn, logNotes, manual, withMedia } from './harness.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Ends with the note-off of the snare, at 500.
const short: MidiEventInput[] = [
  { time: 0, note: 'kick', duration: 100 },
  { time: 400, note: 'snare', duration: 100 },
];

describe('loop region: the setting', () => {
  it('is part of the options and of the state', () => {
    expect(createMidiPlayer({ autoUpdate: false }).getState()).toMatchObject({ loopStart: null, loopEnd: null });
    expect(createMidiPlayer({ autoUpdate: false, loopStart: 500, loopEnd: 1500 }).getState()).toMatchObject({
      loop: false,
      loopStart: 500,
      loopEnd: 1500,
    });
    expect(createMidiPlayer({ autoUpdate: false, loopEnd: 800 }).getState()).toMatchObject({ loopStart: 0, loopEnd: 800 });
    // A start alone says nothing about where to turn round.
    expect(createMidiPlayer({ autoUpdate: false, loopStart: 800 }).getState()).toMatchObject({ loopStart: null, loopEnd: null });

    const player = createMidiPlayer({ autoUpdate: false });
    const seen: Array<Pick<MidiPlayerState, 'loopStart' | 'loopEnd'>> = [];
    player.subscribe(({ loopStart, loopEnd }) => seen.push({ loopStart, loopEnd }));
    player.setLoopRegion(1000, 2000);
    player.setLoopRegion(1000, 2000); // no change, no notification
    player.clearLoopRegion();
    expect(seen).toEqual([
      { loopStart: 1000, loopEnd: 2000 },
      { loopStart: null, loopEnd: null },
    ]);
  });

  it('refuses a region that is not 0 <= start < end', () => {
    const player = createMidiPlayer({ autoUpdate: false });
    for (const [start, end] of [[-1, 10], [5, 5], [10, 5], [0, Infinity], [NaN, 5], [0, NaN]]) {
      expect(() => player.setLoopRegion(start, end)).toThrow(RangeError);
    }
    expect(player.getState().loopEnd).toBeNull();
    expect(() => createMidiPlayer({ autoUpdate: false, loopStart: 5, loopEnd: 1 })).toThrow(RangeError);
  });
});

describe('loop region: the built-in clock', () => {
  it('turns round at the end, carrying the overshoot, and plays the first moment of the lap', async () => {
    const { player, run } = builtIn({ loop: true });
    await player.load({ midi: bars });
    player.setLoopRegion(1000, 2000);
    const seen = logNotes(player);
    let covered = 0;
    let last = 0;
    player.onFrame(({ delta }) => {
      covered += delta;
      last = delta;
    });
    await player.play();
    run(2100, 150); // the frame at 2100 is 100 ms past the end
    expect(player.time).toBe(1100);
    expect(last).toBe(150);
    // The snare ends on the line and ends; the kick that starts on it belongs to what comes
    // after the loop. The snare at the start of the region plays on the frame of the wrap.
    expect(seen).toEqual(['noteOn@0', 'noteOff@100', 'noteOn@1000', 'noteOff@2000', 'noteOn@1000']);
    expect(player.getActiveNotes()).toEqual([38]);

    run(3000, 150); // this lap ends exactly on a frame
    expect(player.time).toBe(1000);
    expect(seen.slice(5)).toEqual(['noteOff@2000', 'noteOn@1000']);
    run(3050, 50);
    expect(player.time).toBe(1050);
    expect(covered).toBe(3050); // every millisecond of wall time was a millisecond of timeline
    expect(player.getState()).toMatchObject({ playing: true, ended: false });
  });

  it('carries the overshoot when the whole piece loops, so laps do not run long', async () => {
    const { player, run } = builtIn({ loop: true });
    await player.load({ midi: short }); // 500 ms long
    let kicks = 0;
    player.on('kick', ({ events }) => (kicks += events.length));
    await player.play();
    run(1730, 70);
    expect(player.time).toBe(230); // 1730 = 3 * 500 + 230
    expect(kicks).toBe(4);
  });

  it('runs on past the end of the piece to a region end that lies beyond it', async () => {
    const { player, run } = builtIn({ loop: true });
    await player.load({ midi: short });
    player.setLoopRegion(0, 1000); // the pattern is a bar long, though its last note ends early
    const seen = logNotes(player);
    await player.play();
    run(700);
    expect(player.time).toBe(700);
    expect(player.getState()).toMatchObject({ playing: true, ended: false });
    run(1050, 50);
    expect(player.time).toBe(50);
    expect(seen).toEqual(['noteOn@0', 'noteOff@100', 'noteOn@400', 'noteOff@500', 'noteOn@0']);
    // Pausing between the end of the piece and the end of the region is not "after the end".
    run(1800);
    player.pause();
    await player.play();
    expect(player.time).toBe(800);
  });

  it('does not let an offset reach across the end of the region', async () => {
    const { player, run } = builtIn({ loop: true, offset: 300 });
    await player.load({ midi: [{ time: 0, note: 'kick', duration: 100 }, { time: 1000, note: 'snare', duration: 100 }] });
    player.setLoopRegion(0, 1000);
    let kicks = 0;
    let snares = 0;
    player.on('kick', ({ events }) => (kicks += events.length));
    player.on('snare', () => snares++);
    await player.play();
    run(2500);
    expect(snares).toBe(0); // 300 ms ahead of 700 is the snare, but it lies outside the loop
    expect(kicks).toBe(3);
    player.loop = false;
    run(2800);
    expect(snares).toBe(1);
  });

  it('lets playback be moved outside the region', async () => {
    const { player, wall, run } = builtIn({ loop: true });
    await player.load({ midi: bars }); // 3100 ms long
    player.setLoopRegion(1000, 2000);
    const seen = logNotes(player);
    await player.play();

    // Beyond it: on to the end of the piece, and from there to the start of the region.
    player.seek(2500);
    run(wall.ms + 500);
    expect(player.time).toBe(3000);
    expect(seen).toEqual(['noteOn@3000']);
    run(wall.ms + 100);
    expect(player.time).toBe(1000);
    expect(seen).toEqual(['noteOn@3000', 'noteOff@3100', 'noteOn@1000']);

    // Before it: into the region, and round at its end.
    seen.length = 0;
    player.seek(900);
    run(wall.ms + 1150, 50);
    expect(player.time).toBe(1050);
    expect(seen).toEqual(['noteOn@1000', 'noteOff@2000', 'noteOn@1000']);
  });

  it('only applies while loop is on', async () => {
    const { player, run } = builtIn();
    await player.load({ midi: beat });
    player.setLoopRegion(0, 400);
    const seen = logNotes(player);
    await player.play();
    run(2000);
    expect(player.getState()).toMatchObject({ playing: false, ended: true });
    expect(seen).toContain('noteOn@1500');
  });

  it('skips, as everywhere, when the frame that reaches the end comes after a long stall', async () => {
    const { player, wall, run } = builtIn({ loop: true });
    await player.load({ midi: bars });
    player.setLoopRegion(1000, 2000);
    const seen = logNotes(player);
    await player.play();
    run(1200);
    seen.length = 0;
    wall.ms += 60550; // the tab was in the background for 60 laps and a bit
    player.update();
    expect(player.time).toBe(1750);
    expect(seen).toEqual([]);
    expect(player.getActiveNotes()).toEqual([]);
  });

  it('stays in the region when a pause lands between its end and the next frame', async () => {
    const { player, wall, run } = builtIn({ loop: true });
    await player.load({ midi: bars }); // 3100 ms long
    player.setLoopRegion(0, 2000);
    const seen = logNotes(player);
    await player.play();
    run(1990, 199);
    seen.length = 0;
    wall.ms = 2004; // the clock has passed the end, and no frame has turned it round yet
    player.pause();
    wall.ms = 2020;
    player.update();
    expect(player.time).toBe(4);
    expect(seen).toEqual(['noteOff@2000']); // the snare ends on the line; the kick on it is outside the loop
    wall.ms = 5000;
    player.update();
    await player.play();
    run(5016, 16);
    expect(seen).toEqual(['noteOff@2000', 'noteOn@0']); // the lap begins with its first moment
    run(7500);
    expect(seen).not.toContain('noteOn@2000');
    expect(seen).not.toContain('noteOn@3000');
    expect(player.time).toBeLessThan(2000);

    // The same gap at the end of a piece that does not loop: it has ended.
    const once = builtIn();
    await once.player.load({ midi: bars });
    await once.player.play();
    once.run(3090, 309);
    once.wall.ms = 3104;
    once.player.pause();
    once.wall.ms = 3120;
    once.player.update();
    expect(once.player.time).toBe(3100);
    expect(once.player.getState()).toMatchObject({ playing: false, ended: true });
  });

  it('does not take a lowered offset for a new lap, or for a jump', async () => {
    const pattern: MidiEventInput[] = [
      { time: 0, note: 'kick', duration: 1000 },
      { time: 100, note: 'snare', duration: 50 },
      { time: 365, note: 'closedHat', duration: 50 },
      { time: 600, note: 'clap', duration: 50 },
      { time: 1900, note: 'snare', duration: 100 },
    ];
    const { player, run } = builtIn({ loop: true, offset: 60 });
    await player.load({ midi: pattern });
    const seen = logNotes(player);
    await player.play();
    run(320, 16); // the music is at 380: the hi-hat at 365 has played
    expect(seen).toEqual(['noteOn@0', 'noteOn@100', 'noteOff@150', 'noteOn@365']);
    seen.length = 0;
    player.offset = 20; // a latency slider: now the music is at 340
    run(336, 16);
    expect(seen).toEqual([]); // nothing since the start of the lap is played again
    expect(player.isNoteOn('kick')).toBe(true); // and the notes that are down stay down
    expect(player.isNoteOn('closedHat')).toBe(true);
    expect(player.upcoming(100, 'closedHat')).toEqual([]);
    run(500, 16);
    expect(seen).toEqual(['noteOff@415']); // the hi-hat is not struck again when the music gets back to 365

    // Looking further ahead plays what that skips over, as it always did.
    seen.length = 0;
    player.offset = 120;
    run(516, 16);
    expect(seen).toEqual(['noteOn@600']);
    // A change larger than maxCatchUp is a jump like any other: the held notes are let go.
    expect(player.isNoteOn('kick')).toBe(true);
    player.offset = -1000;
    run(532, 16);
    expect(player.isNoteOn('kick')).toBe(false);

    // The same inside a region that does not start at 0.
    const shifted = pattern.map((event) => ({ ...event, time: (event.time ?? 0) + 5000 }));
    const region = builtIn({ loop: true, offset: 60 });
    await region.player.load({ midi: shifted });
    region.player.setLoopRegion(5000, 7000);
    region.player.seek(5000);
    const again = logNotes(region.player);
    await region.player.play();
    region.run(320, 16);
    again.length = 0;
    region.player.offset = 20;
    region.run(500, 16);
    expect(again).toEqual(['noteOff@5415']);
  });
});

describe('loop region: other clocks', () => {
  it('turns an audio element round itself, because the element can only loop all of it', async () => {
    const { player, element, at } = await withMedia(bars, { loop: true });
    expect(element.loop).toBe(true);
    player.setLoopRegion(1000, 2000);
    expect(element.loop).toBe(false);
    const seen = logNotes(player);
    await player.play();
    for (const ms of [0, 400, 800, 1200, 1600, 1950]) at(ms);
    at(2040);
    expect(element.currentTime).toBe(1);
    expect(player.time).toBe(1000);
    expect(seen).toEqual(['noteOn@0', 'noteOff@100', 'noteOn@1000', 'noteOff@2000', 'noteOn@1000']);
    expect(player.getActiveNotes()).toEqual([38]);
    at(1300);
    expect(seen).toHaveLength(5);

    // Moved past the region, the element plays to its end; there the loop starts over.
    player.seek(5000);
    at(5100);
    expect(element.currentTime).toBe(5.1);
    const states: boolean[] = [];
    player.subscribe((state) => states.push(state.playing));
    element.finish();
    expect(element.currentTime).toBe(1);
    expect(element.paused).toBe(false);
    expect(states).toEqual([]); // never reported as stopped
    expect(player.getState()).toMatchObject({ playing: true, ended: false });
    player.update();
    expect(seen.slice(5)).toEqual(['noteOn@1000']);

    player.clearLoopRegion();
    expect(element.loop).toBe(true);
    player.setLoopRegion(0, 500);
    player.loop = false;
    expect(element.loop).toBe(false);
    element.finish(); // without loop the end is the end
    expect(player.getState()).toMatchObject({ playing: false, ended: true });
  });

  it('turns an audio element round when it was paused just past the end of the region', async () => {
    const { player, element, at } = await withMedia(bars, { loop: true });
    player.setLoopRegion(1000, 2000);
    const seen = logNotes(player);
    await player.play();
    for (const ms of [1000, 1400, 1800, 1990]) at(ms);
    seen.length = 0;
    element.currentTime = 2.004;
    element.pause(); // by its own controls, before a frame saw it pass the end
    player.update();
    expect(element.currentTime).toBe(1);
    expect(element.paused).toBe(true);
    expect(seen).toEqual(['noteOff@2000']);
    await player.play();
    at(1016);
    expect(seen).toEqual(['noteOff@2000', 'noteOn@1000']);
  });

  it('is ignored for a clock of your own, which the player cannot move', async () => {
    const { player, at } = await manual(beat, { loop: true });
    player.setLoopRegion(0, 400);
    const seen = logNotes(player);
    for (const ms of [0, 300, 600]) at(ms);
    expect(seen).toEqual(['noteOn@0', 'noteOff@50', 'noteOn@500', 'noteOff@550']);
    expect(player.getState()).toMatchObject({ loopStart: 0, loopEnd: 400 });
  });
});
