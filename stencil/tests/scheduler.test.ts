import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMidiPlayer } from '../src/midi/player';
import { bars, beat, builtIn, FakeMedia, logNotes, manual } from './harness';

// In this library the notes of a frame are worked out by the Rust core, and the beats, the
// frame's delta and the look-ahead by the player. These tests are about the places where the two
// have to come to the same conclusion.

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** "bar.beat" of every beat a player reports. */
function logBeats(player: ReturnType<typeof createMidiPlayer>): string[] {
  const names: string[] = [];
  player.onBeat((beat) => names.push(`${beat.bar}.${beat.beat}`));
  return names;
}

describe('the player and the scheduler in the core', () => {
  it('starts a lap from its first moment when a stall carried the clock round the loop', async () => {
    const { player, wall, run } = builtIn({ loop: true, bpm: 120 });
    await player.load({ midi: bars });
    player.setLoopRegion(1000, 2000);
    const seen = logNotes(player);
    const beats = logBeats(player);
    let delta = -1;
    player.onFrame((tick) => (delta = tick.delta));
    await player.play();
    run(1200);
    expect(player.getActiveNotes()).toEqual([38]);
    seen.length = 0;
    beats.length = 0;
    // Sixty laps and a bit in the background. The clock lands 400 ms into a lap, which is
    // further on than where it was: a step forward by the numbers, but a new lap all the same.
    wall.ms += 60200;
    player.update();
    expect(player.time).toBe(1400);
    expect(seen).toEqual(['noteOn@1000']);
    expect(beats).toEqual(['1.3']);
    expect(delta).toBe(400);
    expect(player.getActiveNotes()).toEqual([38]);
  });

  it('starts the lap when a region that reaches beyond the piece is entered from past its end', async () => {
    const { player, run } = builtIn({ loop: true, bpm: 120 });
    await player.load({
      midi: [
        { time: 0, note: 60, duration: 100 },
        { time: 1500, note: 63, duration: 50 },
        { time: 1600, note: 64, duration: 100 }, // the piece is 1700 ms long
      ],
    });
    player.setLoopRegion(1500, 3500);
    const seen = logNotes(player);
    const beats = logBeats(player);
    await player.play();
    player.update();
    seen.length = 0;
    beats.length = 0;
    // Past the region and past the piece: the next frame turns round, and lands at 1716. That
    // is beyond the end of the piece, where the clock was just said to stand, so by the
    // numbers nothing went back. The core is told that a lap began, and plays its first notes
    // with the beat the player counts.
    player.seek(3900);
    run(16, 16);
    expect(player.time).toBe(1716);
    expect(seen).toEqual(['noteOn@1500', 'noteOff@1550', 'noteOn@1600', 'noteOff@1700']);
    expect(beats).toEqual(['1.4']);
    run(176, 16);
    expect(seen).toHaveLength(4);
  });

  it('takes a filter that throws for no match on that event, and on that event only', async () => {
    // The core matches what it can; a predicate or a `test` is run here, event by event.
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { player, at } = await manual(beat, { maxCatchUp: 5000 });
    const seen: string[] = [];
    let idle = 0;
    const picky = (event: { note?: number }): boolean => {
      if (event.note === 36) throw new Error('no kicks');
      return true;
    };
    player.on(picky, ({ events }) => seen.push(...events.map((event) => `${event.type}@${event.time}`)));
    player.on({ type: 'noteOn', test: picky }, ({ events }) => seen.push(`test:${events.map((event) => event.time).join()}`));
    // With nothing left to hand over, the frame is one in which nothing matched.
    player.on({ note: 'kick', test: picky }, () => seen.push('never'), { fallback: () => idle++ });
    at(0);
    at(600); // the kick ends and the snare comes and goes, all in one frame
    expect(seen).toEqual(['noteOn@500', 'noteOff@550', 'test:500']);
    expect(idle).toBe(2);
    expect(errors).toHaveBeenCalledTimes(4); // the kick three times over, and its note-off once
  });

  it('keeps a removed timeline for the rest of the frame, and not a moment longer', async () => {
    // Asks the engine for its garbage collector, which is not exposed by default.
    const { setFlagsFromString } = await import('node:v8');
    const { runInNewContext } = await import('node:vm');
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc') as () => void;
    const gone = async (held: WeakRef<object>): Promise<boolean> => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      collect();
      return held.deref() === undefined;
    };

    // Disposed from a callback: the subscribers after it are still handed the events of the frame.
    const inside = await manual();
    const first = new WeakRef(inside.player.timeline?.events as object);
    const seen: Array<string | undefined> = [];
    inside.player.on('kick', () => inside.player.dispose());
    inside.player.on(null, ({ event }) => seen.push(event?.type));
    inside.at(0);
    expect(seen).toEqual(['noteOn']);
    // Once the frame is over nothing holds on to the timeline, although the player is still there.
    expect(await gone(first)).toBe(true);

    // Disposed between frames, it goes at once.
    const outside = await manual();
    outside.at(0);
    const second = new WeakRef(outside.player.timeline?.events as object);
    outside.player.dispose();
    expect(await gone(second)).toBe(true);
    expect(inside.player.timeline).toBeNull();
    expect(outside.player.timeline).toBeNull();
  });

  it('counts on through a change of offset: no beat twice, no time lost, nothing announced again', async () => {
    const { player, run } = builtIn({ loop: true, bpm: 120, offset: 60 });
    await player.load({
      midi: [
        { time: 0, note: 'kick', duration: 1000 },
        { time: 365, note: 'closedHat', duration: 50 },
        { time: 1900, note: 'snare', duration: 100 },
      ],
    });
    const seen = logNotes(player);
    const beats = logBeats(player);
    let covered = 0;
    player.onFrame(({ delta }) => (covered += delta));
    await player.play();
    run(320, 16); // the music is at 380
    expect(seen).toEqual(['noteOn@0', 'noteOn@365']);
    expect(beats).toEqual(['1.1']);
    expect(covered).toBe(320);
    // Looking less far ahead: the core waits for the music to get back to where it was, and so
    // does the player, for the beats, the time a frame covers and what is still to come.
    player.offset = 20;
    expect(player.upcoming(100, 'closedHat')).toEqual([]); // it has played; it is not coming up
    run(336, 16);
    expect(covered).toBe(336);
    expect(seen).toHaveLength(2);
    expect(beats).toEqual(['1.1']);

    // A change that is too large to wait out is a jump, but still no lap: the beat at the
    // start of this one is not counted again.
    const far = builtIn({ loop: true, bpm: 120, offset: 600 });
    await far.player.load({ midi: [{ time: 0, note: 'kick', duration: 2000 }] });
    const counted = logBeats(far.player);
    await far.player.play();
    far.run(96, 16); // the music is at 696: beats 1.1 and 1.2 have been counted
    expect(counted).toEqual(['1.1', '1.2']);
    far.player.offset = 0;
    far.run(128, 16);
    expect(counted).toEqual(['1.1', '1.2']);
    far.run(516, 16);
    expect(counted).toEqual(['1.1', '1.2', '1.2']); // the music is at 500 for the second time
  });

  it('forgets live events on dispose, and only then', async () => {
    const { player, at } = await manual();
    const seen: Array<number | undefined> = [];
    player.on(null, ({ events }) => seen.push(...events.filter((event) => event.live).map((event) => event.note)));
    player.trigger('C4');
    await player.load({ midi: null }); // unloading is a load like any other: the key was still pressed
    at(0);
    expect(seen).toEqual([60]);
    player.trigger('D4');
    player.dispose();
    at(16);
    expect(seen).toEqual([60]);
    // A player can be used again after dispose().
    player.trigger('E4');
    at(32);
    expect(seen).toEqual([60, 64]);
  });

  it('keeps the first note and the first beat when playback is sent to the start of the region', async () => {
    const { player, run } = builtIn({ loop: true, bpm: 120, offset: 100 });
    await player.load({ midi: bars });
    player.setLoopRegion(1000, 2000);
    const seen = logNotes(player);
    const beats = logBeats(player);
    await player.play();
    player.seek(1000); // 100 ms into the music already, by the look-ahead
    run(16, 16);
    expect(seen).toEqual(['noteOn@1000']);
    expect(beats).toEqual(['1.3']);

    // The region only counts while the loop is on. Without it, what the look-ahead has passed
    // is skipped as anywhere else, notes and beats alike.
    seen.length = 0;
    beats.length = 0;
    player.loop = false;
    player.seek(1000);
    run(32, 16);
    expect(seen).toEqual([]);
    expect(beats).toEqual([]);
  });

  it('keeps the scheduler out of a region that does not apply: a clock of your own', async () => {
    const { player, at } = await manual(beat, { loop: true, offset: 250 });
    player.setLoopRegion(0, 400);
    const seen = logNotes(player);
    at(0);
    at(300); // 250 ms ahead lies the snare at 500: beyond the region, which this clock ignores
    expect(seen).toEqual(['noteOn@0', 'noteOff@50', 'noteOn@500', 'noteOff@550']);
  });

  it('does not let a look-ahead bring the beat on the end of the region forward', async () => {
    const { player, run } = builtIn({ loop: true, bpm: 120, offset: 300 });
    player.setLoopRegion(0, 2000); // bar 1
    const beats = logBeats(player);
    await player.play();
    run(4100, 50);
    // 300 ms ahead of 1700 is the first beat of bar 2. It is never played: the loop turns before.
    expect(beats).toEqual(['1.1', '1.2', '1.3', '1.4', '1.1', '1.2', '1.3', '1.4', '1.1']);
  });

  it('plays the first beat when nothing but a tempo was given, however playback starts', async () => {
    // Started before any frame ran.
    const first = builtIn({ bpm: 120 });
    const beats = logBeats(first.player);
    await first.player.play();
    first.run(16, 16);
    expect(beats).toEqual(['1.1']);
    first.run(600);
    expect(beats).toEqual(['1.1', '1.2']);

    // With a look-ahead, and frames that ran while it was still waiting.
    const second = builtIn({ bpm: 120, offset: 300 });
    const ahead = logBeats(second.player);
    second.player.update();
    second.wall.ms = 1000;
    second.player.update();
    expect(ahead).toEqual([]);
    await second.player.play();
    second.run(1016, 16);
    expect(ahead).toEqual(['1.1']);
    second.run(1300);
    expect(ahead).toEqual(['1.1', '1.2']); // the beat at 500, played 300 ms early

    // And again after dispose(), which forgets where playback was.
    second.player.dispose();
    ahead.length = 0;
    await second.player.play();
    second.run(1316, 16);
    expect(ahead).toEqual(['1.1']);
  });

  it('counts beats on from where a seek lands, like the notes', async () => {
    const { player, wall, run } = builtIn({ bpm: 120 });
    await player.load({ midi: bars });
    const seen = logNotes(player);
    const beats = logBeats(player);
    await player.play();
    run(600);
    expect(beats).toEqual(['1.1', '1.2']);
    player.seek(2990);
    run(wall.ms + 20, 20);
    expect(beats).toEqual(['1.1', '1.2', '2.3']); // not the four beats in between
    expect(seen).toEqual(['noteOn@0', 'noteOff@100', 'noteOn@3000']);
    player.seek(400);
    run(wall.ms + 200);
    expect(beats).toEqual(['1.1', '1.2', '2.3', '1.2']);
  });

  it('asks for the next frame even when a frame fails outright', () => {
    const frames: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    let broken = true;
    const player = createMidiPlayer({
      clock: () => {
        if (broken) throw new Error('clock');
        return 0;
      },
    });
    let ticks = 0;
    player.onFrame(() => ticks++);
    expect(frames).toHaveLength(1);
    expect(() => frames[0]()).toThrow('clock');
    expect(frames).toHaveLength(2);
    broken = false;
    frames[1]();
    expect(ticks).toBe(1);
  });

  it('works the bars and beats out again when other MIDI is loaded', async () => {
    const { player } = await manual(null);
    expect(player.tempo).toBeNull();
    await player.load({ midi: [{ type: 'meta', meta: 'setTempo', bpm: 90, time: 0 }] });
    expect(player.getMusicalTime(0)).toMatchObject({ bpm: 90 });
    await player.load({ midi: [{ type: 'meta', meta: 'setTempo', bpm: 150, time: 0 }] });
    expect(player.getMusicalTime(0)).toMatchObject({ bpm: 150 });
    await player.load({ midi: beat });
    expect(player.tempo).toBeNull();
  });

  it('takes an audio element that lands a hair before the start of the region as being on it', async () => {
    // An element counts in seconds and seeks to the nearest sample: sent to 1 s it may report less.
    class Early extends FakeMedia {
      get currentTime(): number {
        return super.currentTime;
      }
      set currentTime(seconds: number) {
        super.currentTime = seconds === 1 ? 0.9995 : seconds;
      }
    }
    vi.stubGlobal('HTMLMediaElement', FakeMedia);
    const element = new Early();
    const player = createMidiPlayer({ autoUpdate: false, analyser: false, loop: true, bpm: 120, offset: 100 });
    await player.load({ midi: bars, audio: element as unknown as HTMLMediaElement });
    player.setLoopRegion(1000, 2000);
    const seen = logNotes(player);
    const beats = logBeats(player);
    await player.play();
    for (const ms of [0, 400, 800, 1200, 1600, 1890]) {
      element.currentTime = ms / 1000;
      player.update();
    }
    seen.length = 0;
    beats.length = 0;
    element.currentTime = 2.01;
    player.update();
    expect(player.time).toBe(999.5);
    // The snare ends on the line, and the lap begins with its note and its beat, although the
    // look-ahead is already 100 ms past both.
    expect(seen).toEqual(['noteOff@2000', 'noteOn@1000']);
    expect(beats).toEqual(['1.3']);
  });

  it('plays out the end of the piece under a delay longer than a frame may be late', async () => {
    const { player, run } = builtIn({ offset: -600 });
    await player.load({ midi: beat });
    const seen = logNotes(player);
    let covered = 0;
    player.onFrame(({ delta }) => (covered += delta));
    await player.play();
    run(1700, 16);
    expect(player.getState()).toMatchObject({ playing: false, ended: true });
    expect(seen).toEqual([0, 50, 500, 550, 1000, 1050, 1500, 1550].map((ms, index) => `${index % 2 ? 'noteOff' : 'noteOn'}@${ms}`));
    expect(covered).toBe(1550);
    expect(player.getActiveNotes()).toEqual([]);
  });

  it('counts the lap it wrapped into in the delta of the frame, also without a timeline', async () => {
    const { player, run } = builtIn({ loop: true, bpm: 120 });
    player.setLoopRegion(0, 1000);
    let covered = 0;
    player.onFrame(({ delta }) => (covered += delta));
    player.update(); // the first frame has nothing before it to measure from
    await player.play();
    run(2350, 150);
    expect(player.time).toBe(350);
    expect(covered).toBe(2350);
  });
});
