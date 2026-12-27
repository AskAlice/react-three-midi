import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MidiFilterObject } from '../src/midi/filter';
import { createMidiPlayer } from '../src/midi/player';
import type { MidiEvent, MidiUpcoming } from '../src/midi/types';
import { bars, beat, builtIn, logNotes, manual } from './harness';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ON: MidiFilterObject = { type: 'noteOn' };
const NOTES: MidiFilterObject = { type: ['noteOn', 'noteOff'] };
const names = (events: MidiEvent[]): string[] => events.map((event) => `${event.type}@${event.time}`);
/** "noteOn@500+250": the event and how long until it plays. */
const list = (items: MidiUpcoming[]): string[] => items.map(({ event, delay }) => `${event.type}@${event.time}+${delay}`);

describe('eventsBetween', () => {
  it('returns the events from a time up to, but not including, another', async () => {
    const { player, at } = await manual();
    expect(names(player.eventsBetween(500, 1000))).toEqual(['noteOn@500', 'noteOff@550']);
    expect(names(player.eventsBetween(0, 501, 'snare'))).toEqual(['noteOn@500']);
    expect(names(player.eventsBetween(-100, Infinity, ON))).toEqual(['noteOn@0', 'noteOn@500', 'noteOn@1000', 'noteOn@1500']);
    expect(player.eventsBetween(-100, 0)).toEqual([]);
    expect(player.eventsBetween(1000, 500)).toEqual([]);
    at(1200); // where playback is makes no difference
    expect(names(player.eventsBetween(0, 100))).toEqual(['noteOn@0', 'noteOff@50']);
  });

  it('is empty without a timeline, and fails loudly on a filter with a typo', async () => {
    expect(createMidiPlayer({ autoUpdate: false }).eventsBetween(0, 1000)).toEqual([]);
    const { player } = await manual();
    expect(() => player.eventsBetween(0, 1000, 'snaer')).toThrow(/not a MIDI note/);
  });
});

describe('upcoming', () => {
  it('lists what has not played yet, nearest first, with the time until it does', async () => {
    const { player, at, clock } = await manual();
    expect(list(player.upcoming(600, ON))).toEqual(['noteOn@0+0', 'noteOn@500+500']);
    at(0);
    expect(list(player.upcoming(600, ON))).toEqual(['noteOn@500+500']);
    at(250);
    expect(list(player.upcoming(400))).toEqual(['noteOn@500+250', 'noteOff@550+300']);
    expect(list(player.upcoming(250, 'snare'))).toEqual(['noteOn@500+250']); // "at most" includes the edge
    expect(player.upcoming(249, 'snare')).toEqual([]);
    expect(player.upcoming(-1)).toEqual([]);
    expect(player.upcoming(NaN)).toEqual([]);

    // Between frames the clock is already past an event the next frame will deliver.
    clock.ms = 510;
    expect(list(player.upcoming(100, 'snare'))).toEqual(['noteOn@500+0']);
    at(510);
    expect(player.upcoming(100, 'snare')).toEqual([]);
  });

  it('never lists an event that was delivered, and never misses one that was not', async () => {
    const { player, at } = await manual();
    const delivered = new Set<MidiEvent>();
    player.on(null, ({ events }) => events.forEach((event) => delivered.add(event)));
    const total = player.timeline?.events.length ?? 0;
    for (let ms = 0; ms <= 1700; ms += 130) {
      at(ms);
      const ahead = player.upcoming(1e9);
      expect(ahead.some(({ event }) => delivered.has(event))).toBe(false);
      expect(ahead.length + delivered.size).toBe(total);
    }
    expect(delivered.size).toBe(total);
  });

  it('measures from where notes are played: time + offset', async () => {
    const { player, at } = await manual(beat, { offset: 100 });
    at(250);
    expect(list(player.upcoming(1000, 'snare'))).toEqual(['noteOn@500+150']);
  });

  it('follows the clock when it was moved since the last frame', async () => {
    const { player, at, clock } = await manual();
    at(0);
    clock.ms = 1200; // a seek the scheduler has not seen yet
    expect(list(player.upcoming(500, ON))).toEqual(['noteOn@1500+300']);
  });

  it('never lists live events, and is empty without a timeline', async () => {
    const { player, at } = await manual();
    player.trigger('C4');
    expect(player.upcoming(1e9).some(({ event }) => event.live)).toBe(false);
    at(0);
    expect(player.upcoming(1e9).some(({ event }) => event.live)).toBe(false);
    const empty = createMidiPlayer({ autoUpdate: false });
    empty.trigger('C4');
    expect(empty.upcoming(1000)).toEqual([]);
  });

  it('carries on from the start when the whole piece loops, for as many laps as fit', async () => {
    const { player, at } = await manual(beat, { loop: true, maxCatchUp: 5000 }); // 1550 ms long
    at(0);
    at(1400);
    expect(list(player.upcoming(1000, 'kick'))).toEqual(['noteOn@0+150']);
    expect(list(player.upcoming(3000, 'kick'))).toEqual(['noteOn@0+150', 'noteOn@1000+1150', 'noteOn@0+1700', 'noteOn@1000+2700']);
    expect(list(player.upcoming(200, ON))).toEqual(['noteOn@1500+100', 'noteOn@0+150']);
    // Nothing that matches: no lap adds anything, however long the window.
    expect(player.upcoming(1e12, 'C7')).toEqual([]);
    // A window without end gets what is left of this lap.
    expect(list(player.upcoming(Infinity, ON))).toEqual(['noteOn@1500+100']);
    player.loop = false;
    expect(list(player.upcoming(3000, ON))).toEqual(['noteOn@1500+100']);
  });

  it('stays inside a loop region, lap after lap', async () => {
    const { player, wall } = builtIn({ loop: true });
    await player.load({ midi: bars });
    player.setLoopRegion(1000, 2000);
    await player.play();
    player.update();
    player.seek(1500);
    // The snare ends on the end of the region and is released there; the kick that starts
    // there is never coming. Then the snare at the start of the region, again and again.
    expect(list(player.upcoming(1200, NOTES))).toEqual(['noteOff@2000+500', 'noteOn@1000+500']);
    expect(list(player.upcoming(1600, NOTES))).toEqual(['noteOff@2000+500', 'noteOn@1000+500', 'noteOff@2000+1500', 'noteOn@1000+1500']);
    expect(player.upcoming(100000, 'kick')).toEqual([]);

    // Between two frames the clock may already be past the end; the next frame turns it round.
    wall.ms += 520;
    expect(player.time).toBe(2020);
    expect(list(player.upcoming(300, NOTES))).toEqual(['noteOff@2000+0', 'noteOn@1000+0']);

    // Moved past the region, playback runs to the end of the piece first.
    player.seek(2500);
    expect(list(player.upcoming(1700, NOTES))).toEqual([
      'noteOn@3000+500',
      'noteOff@3100+600',
      'noteOn@1000+600',
      'noteOff@2000+1600',
      'noteOn@1000+1600',
    ]);
  });

  it('agrees with the scheduler about when a looped event plays under an offset', async () => {
    const pattern = [
      { time: 0, note: 'kick', duration: 100 },
      { time: 500, note: 'snare', duration: 100 },
    ];
    const { player, wall, run } = builtIn({ loop: true, offset: 200 });
    await player.load({ midi: pattern });
    player.setLoopRegion(0, 1000);
    await player.play();
    run(700);
    // At 700 the music is at 900. The kick plays as the lap begins, 300 ms from now; the snare
    // when the clock is 200 ms short of it, at 300.
    const ahead = player.upcoming(700, ON);
    expect(list(ahead)).toEqual(['noteOn@0+300', 'noteOn@500+600']);
    const heard: number[] = [];
    player.on(ON, ({ events }) => events.forEach(() => heard.push(wall.ms - 700)));
    run(1400, 50);
    expect(heard).toEqual(ahead.map(({ delay }) => delay));
  });

  it('knows that what an offset delays past the end plays as the piece ends', async () => {
    const { player, wall, run } = builtIn({ offset: -200 });
    await player.load({ midi: [{ time: 0, note: 'kick', duration: 100 }, { time: 900, note: 'snare', duration: 100 }] }); // 1000 ms long
    await player.play();
    run(950, 50);
    // At 950 the music is at 750. The clock stops at 1000, and what is left plays then, not at 1100 and 1200.
    expect(list(player.upcoming(40, NOTES))).toEqual([]);
    const ahead = player.upcoming(1000, NOTES);
    expect(list(ahead)).toEqual(['noteOn@900+50', 'noteOff@1000+50']);
    const heard: number[] = [];
    player.on(NOTES, ({ events }) => events.forEach(() => heard.push(wall.ms - 950)));
    run(1300, 10);
    expect(heard).toEqual(ahead.map(({ delay }) => delay));
    expect(player.getState().ended).toBe(true);

    // A clock of your own does not stop there, so nothing is brought forward.
    const own = await manual(beat, { offset: -200 }); // 1550 ms long
    own.at(1500);
    expect(list(own.player.upcoming(1000, ON))).toEqual(['noteOn@1500+200']);
  });

  it('does not list a note-off on the end of the region that has played already', async () => {
    const { player, run } = builtIn({ loop: true, offset: 400 });
    await player.load({ midi: [{ time: 1000, note: 'snare', duration: 1000 }, { time: 3000, note: 'kick', duration: 100 }] });
    const seen = logNotes(player);
    await player.play();
    run(1700);
    expect(seen).toEqual(['noteOn@1000', 'noteOff@2000']); // the music is at 2100
    // Only now does the loop get an end, on the line where that note ended.
    player.setLoopRegion(1000, 2000);
    expect(list(player.upcoming(350, NOTES))).toEqual(['noteOn@1000+300']);
    seen.length = 0;
    run(2050, 50);
    expect(seen).toEqual(['noteOn@1000']); // and indeed nothing else came
    // On the laps that follow it is released on the line again.
    expect(list(player.upcoming(1000, NOTES))).toEqual(['noteOff@2000+950', 'noteOn@1000+950']);
  });
});
