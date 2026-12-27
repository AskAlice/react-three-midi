import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEnvelope } from '../core/envelope.js';
import { createMidiPlayer } from '../core/player.js';
import type { MidiEventInput, MidiFrame } from '../core/types.js';
import { createMidiStore } from '../zustand.js';
import { builtIn, FakeMedia, logNotes, withMedia } from './harness.js';

const beat: MidiEventInput[] = [
  { time: 0, note: 'kick', duration: 50 },
  { time: 500, note: 'snare', duration: 50 },
  { time: 1000, note: 'kick', duration: 50, velocity: 64 },
  { time: 1500, note: 'snare', duration: 50 },
];

/** A player on a clock the test moves by hand. */
async function manual(events: MidiEventInput[] = beat, options = {}) {
  const clock = { ms: 0 };
  const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false, ...options });
  await player.load({ midi: events });
  const at = (ms: number): void => {
    clock.ms = ms;
    player.update();
  };
  return { player, at };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('MidiPlayer scheduling', () => {
  it('delivers each event exactly once, also when a frame lands exactly on it', async () => {
    const { player, at } = await manual();
    const kicks: number[] = [];
    player.on('kick', ({ event }) => kicks.push(event.time));
    for (const ms of [0, 16, 32, 484, 500, 516, 1000, 1000, 1016, 1500, 1600]) at(ms);
    expect(kicks).toEqual([0, 1000]);
  });

  it('delivers every event of a slow frame, in one call', async () => {
    const { player, at } = await manual();
    const frames: MidiFrame[] = [];
    player.on({ type: 'noteOn' }, (frame) => frames.push(frame));
    at(0);
    at(400);
    at(800); // snare at 500
    at(1200); // kick at 1000
    expect(frames.map((f) => f.events.map((e) => e.time))).toEqual([[0], [500], [1000]]);

    const { player: slow, at: slowAt } = await manual(beat, { maxCatchUp: 5000 });
    const batches: number[][] = [];
    slow.on({ type: 'noteOn' }, ({ events, event }) => {
      batches.push(events.map((e) => e.time));
      expect(event).toBe(events[events.length - 1]);
    });
    slowAt(0);
    slowAt(1600);
    expect(batches).toEqual([[0], [500, 1000, 1500]]);
  });

  it('skips instead of replaying after a seek or a long stall', async () => {
    const { player, at } = await manual();
    const seen: number[] = [];
    player.on({ type: 'noteOn' }, ({ events }) => seen.push(...events.map((e) => e.time)));
    at(0);
    at(1400); // jump of more than maxCatchUp (500): 500 and 1000 are skipped
    at(1500);
    at(100); // back: nothing replays...
    at(600); // ...and playback resumes from there
    expect(seen).toEqual([0, 1500, 500]);
  });

  it('applies the offset as look-ahead', async () => {
    const { player, at } = await manual(beat, { offset: 300 });
    const seen: number[] = [];
    player.on('snare', ({ event, time }) => seen.push(event.time, time));
    at(0);
    at(190);
    at(210);
    expect(seen).toEqual([500, 210]);
  });

  it('does not lose a downbeat to the look-ahead', async () => {
    const { player, at } = await manual(beat, { offset: 300 });
    let kicks = 0;
    player.on('kick', () => kicks++);
    at(0);
    expect(kicks).toBe(1);
  });

  it('calls fallback on frames without a match and reports timeline delta', async () => {
    const { player, at } = await manual();
    const log: string[] = [];
    player.on('snare', ({ delta }) => log.push(`hit:${delta}`), { fallback: ({ delta }) => log.push(`idle:${delta}`) });
    at(0);
    at(450);
    at(510);
    expect(log).toEqual(['idle:0', 'idle:450', 'hit:60']);
  });

  it('tracks held notes', async () => {
    const { player, at } = await manual();
    at(0);
    expect(player.getActiveNotes()).toEqual([36]);
    expect(player.isNoteOn('kick')).toBe(true);
    expect(player.isNoteOn('kick', 5)).toBe(false);
    at(60);
    expect(player.getActiveNotes()).toEqual([]);
  });

  it('keeps going when a handler throws', async () => {
    const { player, at } = await manual();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let reached = 0;
    player.on('kick', () => {
      throw new Error('boom');
    });
    player.on('kick', () => reached++);
    at(0);
    expect(reached).toBe(1);
    expect(errors).toHaveBeenCalledOnce();
  });

  it('keeps going when a filter throws, and takes that for no match', async () => {
    const { player, at } = await manual();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const order: string[] = [];
    const times: number[] = [];
    player.on('kick', ({ time }) => {
      order.push('before');
      times.push(time);
    });
    player.on(
      (event) => {
        if (event.time < 1000) throw new Error('boom');
        return event.type === 'noteOn';
      },
      ({ event }) => order.push(`broken@${event.time}`),
    );
    const broken = (): boolean => {
      throw new Error('boom');
    };
    player.on({ type: 'noteOn', test: broken }, () => order.push('never'));
    player.on('kick', () => order.push('after'));
    player.onFrame(() => order.push('frame'));
    expect(() => at(0)).not.toThrow();
    expect(order).toEqual(['before', 'after', 'frame']);
    expect(times).toEqual([0]); // in the frame it happened in, not a frame late
    expect(errors).toHaveBeenCalledTimes(2);
    at(1000); // the first filter works again from here on
    expect(order.slice(3)).toEqual(['before', 'broken@1000', 'after', 'frame']);
  });

  it('hands every subscriber its events when one of them disposes the player', async () => {
    const { player, at } = await manual();
    const seen: Array<string | undefined> = [];
    player.on('kick', () => player.dispose());
    player.on('kick', ({ event, events }) => seen.push(event?.type, String(events.length)));
    player.on(null, ({ event }) => seen.push(event?.type));
    player.trigger('C4');
    at(0);
    expect(seen).toEqual(['noteOn', '1', 'noteOn']);
    expect(player.getState()).toMatchObject({ status: 'idle', hasMidi: false });
    at(16);
    expect(seen).toHaveLength(3); // and nothing afterwards
  });

  it('keeps a live event that was queued while a load was finishing', async () => {
    const { player, at } = await manual([]);
    const seen: Array<[string, number | undefined]> = [];
    player.on(null, ({ events }) => seen.push(...events.map((event) => [event.type, event.note] as [string, number | undefined])));
    const loading = player.load({ midi: beat });
    player.trigger('C4');
    player.trigger({ type: 'noteOff', note: 'C4' });
    await loading; // no frame ran in between
    at(1);
    expect(seen).toEqual([
      ['noteOn', 36],
      ['noteOn', 60],
      ['noteOff', 60],
    ]);
  });

  it('stops calling a handler once it is unsubscribed', async () => {
    const { player, at } = await manual();
    let calls = 0;
    const off = player.on({ type: 'noteOn' }, () => calls++);
    at(0);
    off();
    at(500);
    expect(calls).toBe(1);
  });

  it('delivers triggered events on the next frame', async () => {
    const { player, at } = await manual([]);
    const seen: Array<[number | undefined, number | undefined, boolean | undefined]> = [];
    player.on({ type: ['noteOn', 'noteOff'] }, ({ events }) => seen.push(...events.map((e) => [e.note, e.velocity, e.live] as [number | undefined, number | undefined, boolean | undefined])));
    player.trigger('C4');
    player.trigger({ type: 'noteOff', note: 60 });
    expect(seen).toEqual([]);
    at(10);
    expect(seen).toEqual([
      [60, 100, true],
      [60, 0, true],
    ]);
    expect(() => player.trigger({ type: 'noteOn' })).toThrow(/not a MIDI note/);
  });

  it('reports timeline delta when there is no timeline', () => {
    const clock = { ms: 0 };
    const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false });
    const deltas: number[] = [];
    player.onFrame(({ delta }) => deltas.push(delta));
    for (const ms of [0, 16, 40, 5000, 5010]) {
      clock.ms = ms;
      player.update();
    }
    expect(deltas).toEqual([0, 16, 24, 0, 10]); // the jump to 5000 covers nothing
  });
});

describe('MidiPlayer transport', () => {
  it('runs on its own clock when there is no audio', async () => {
    let wall = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const player = createMidiPlayer({ autoUpdate: false });
    await player.load({ midi: beat });
    const states: boolean[] = [];
    player.subscribe((state) => states.push(state.playing));
    const seen: number[] = [];
    player.on({ type: 'noteOn' }, ({ events }) => seen.push(...events.map((e) => e.time)));

    expect(player.getState()).toMatchObject({ status: 'ready', hasMidi: true, hasAudio: false, duration: 1550 });
    player.update();
    expect(seen).toEqual([]); // nothing fires before play()

    expect(await player.play()).toBe(true);
    player.update();
    wall += 260;
    player.update();
    wall += 260;
    player.update();
    expect(player.time).toBe(520);
    expect(seen).toEqual([0, 500]);

    player.pause();
    wall += 5000;
    player.update();
    expect(player.time).toBe(520);

    // The first frame after a seek arrives a little later; what lies in between still fires.
    player.seek(995);
    await player.play();
    wall += 16;
    player.update();
    expect(seen).toEqual([0, 500, 1000]);

    wall += 600; // past the end
    player.update();
    expect(player.getState()).toMatchObject({ playing: false, ended: true });
    expect(player.time).toBe(1550);
    expect(states).toEqual([true, false, true, false]);
  });

  it('fires a downbeat at 0 when playback starts before the first frame', async () => {
    let wall = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const player = createMidiPlayer({ autoUpdate: false });
    await player.load({ midi: beat });
    let kicks = 0;
    player.on('kick', () => kicks++);
    await player.play();
    wall += 16;
    player.update();
    expect(kicks).toBe(1);
  });

  it('loops, honours playbackRate and restarts from the top after the end', async () => {
    let wall = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const player = createMidiPlayer({ autoUpdate: false, loop: true, playbackRate: 2 });
    await player.load({ midi: beat });
    let kicks = 0;
    player.on('kick', ({ events }) => (kicks += events.length));
    await player.play();
    player.update();
    wall += 250; // 500 ms of timeline
    player.update();
    expect(player.time).toBe(500);
    wall += 600; // wraps: 1200 ms of timeline from 500, in a piece of 1550
    player.update();
    expect(player.getState().playing).toBe(true);
    expect(player.time).toBe(150); // what the frame overshot is carried into the next lap
    wall += 10;
    player.update();
    expect(kicks).toBe(2); // the kick at 0, twice
  });

  it('plays the last events of a pattern before it ends or starts over', async () => {
    let wall = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    // Ends with the note-off of the snare, at 500.
    const pattern: MidiEventInput[] = [
      { time: 0, note: 'kick', duration: 100 },
      { time: 400, note: 'snare', duration: 100 },
    ];
    const run = async (options: { loop?: boolean; offset?: number }) => {
      wall = 0;
      const player = createMidiPlayer({ autoUpdate: false, ...options });
      await player.load({ midi: pattern });
      const seen: string[] = [];
      player.on({ type: ['noteOn', 'noteOff'] }, ({ events }) => seen.push(...events.map((event) => `${event.type}@${event.time}`)));
      await player.play();
      for (let frame = 0; frame < 40; frame++) {
        wall += 16;
        player.update();
      }
      return { player, seen };
    };

    const once = await run({});
    expect(once.seen).toEqual(['noteOn@0', 'noteOff@100', 'noteOn@400', 'noteOff@500']);
    expect(once.player.getState()).toMatchObject({ playing: false, ended: true });
    expect(once.player.getActiveNotes()).toEqual([]);

    // Events that an offset delays past the end have no later frame to play in either.
    const late = await run({ offset: -48 });
    expect(late.seen).toEqual(['noteOn@0', 'noteOff@100', 'noteOn@400', 'noteOff@500']);
    expect(late.player.getActiveNotes()).toEqual([]);

    const looped = await run({ loop: true });
    expect(looped.seen.slice(0, 6)).toEqual(['noteOn@0', 'noteOff@100', 'noteOn@400', 'noteOff@500', 'noteOn@0', 'noteOff@100']);
    expect(looped.player.getState().playing).toBe(true);

    // A hit on the very last moment of a pattern.
    wall = 0;
    const player = createMidiPlayer({ autoUpdate: false });
    await player.load({ midi: [{ time: 0, note: 'kick' }, { time: 300, note: 'snare' }] });
    let snares = 0;
    player.on('snare', () => snares++);
    await player.play();
    for (let frame = 0; frame < 30; frame++) {
      wall += 16;
      player.update();
    }
    expect(snares).toBe(1);
  });

  it('still plays what led up to a pause, and keeps the notes that are down', async () => {
    const { player, wall, run } = builtIn();
    await player.load({ midi: [{ time: 0, note: 'kick', duration: 400 }, { time: 250, note: 'snare', duration: 100 }] });
    const seen = logNotes(player);
    await player.play();
    run(240, 120);
    wall.ms = 260; // the snare at 250 goes by, and the pause lands before the next frame
    player.pause();
    wall.ms = 276;
    player.update();
    expect(seen).toEqual(['noteOn@0', 'noteOn@250']);
    expect(player.getActiveNotes()).toEqual([36, 38]);
    wall.ms = 5000;
    player.update();
    expect(seen).toHaveLength(2); // and nothing more while paused
    expect(player.getActiveNotes()).toEqual([36, 38]);

    // Stopping is a pause and a rewind: the downbeat it rewinds to waits for the next play().
    await player.play();
    run(5100, 50);
    seen.length = 0;
    player.stop();
    player.update();
    expect(seen).toEqual([]);
    await player.play();
    run(5116, 16);
    expect(seen).toEqual(['noteOn@0']);
  });

  it('keeps going when a state listener throws', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { player, run } = builtIn();
    await player.load({ midi: beat });
    const seen: boolean[] = [];
    player.subscribe(() => {
      throw new Error('boom');
    });
    player.subscribe((state) => seen.push(state.playing));
    await player.play();
    expect(seen).toEqual([true]);
    // The end of the piece changes the state in the middle of a frame.
    expect(() => run(2000)).not.toThrow();
    expect(seen).toEqual([true, false]);
    expect(player.getState().ended).toBe(true);
    expect(errors).toHaveBeenCalledTimes(2);
  });

  it('ignores a seek to something that is not a time', async () => {
    const { player, run } = builtIn();
    await player.load({ midi: beat });
    const seen = logNotes(player);
    await player.play();
    run(100);
    for (const bad of [NaN, Infinity, -Infinity, undefined as unknown as number]) player.seek(bad);
    expect(player.time).toBe(100);
    run(600);
    expect(seen).toEqual(['noteOn@0', 'noteOff@50', 'noteOn@500', 'noteOff@550']);
  });

  it('plays the downbeat again when started over after the end', async () => {
    const { player, wall, run } = builtIn();
    await player.load({ midi: beat });
    let kicks = 0;
    player.on('kick', ({ events }) => (kicks += events.length));
    await player.play();
    run(1600);
    expect(player.getState()).toMatchObject({ playing: false, ended: true });
    expect(kicks).toBe(2);
    await player.play();
    expect(player.time).toBe(0);
    wall.ms += 16;
    player.update();
    expect(kicks).toBe(3);
  });

  it('plays the downbeat again when an audio element is started over after its end', async () => {
    const { player, element, at } = await withMedia(beat);
    let kicks = 0;
    player.on('kick', ({ events }) => (kicks += events.length));
    await player.play();
    for (const ms of [0, 400, 800, 1200, 1600]) at(ms);
    expect(kicks).toBe(2);
    element.finish();
    player.update();
    expect(player.getState()).toMatchObject({ playing: false, ended: true });
    await player.play(); // the element rewinds itself
    at(16);
    expect(kicks).toBe(3);
  });

  it('stops saying it plays when the audio fails, and never leaves play() waiting', async () => {
    const { player, element } = await withMedia(beat);
    // A browser leaves the promise of play() pending for ever when the audio breaks after it
    // was asked to start, and the element goes on saying it is not paused.
    element.play = () => {
      element.paused = false;
      element.emit('play');
      return new Promise<void>(() => {});
    };
    const starting = player.play();
    expect(player.getState().playing).toBe(true);
    element.fail('no such file');
    await expect(starting).rejects.toThrow('Could not load audio: no such file');
    expect(player.getState()).toMatchObject({ status: 'error', playing: false });
    expect(player.getState().error?.message).toBe('Could not load audio: no such file');
    expect(element.paused).toBe(true);

    // Asked again, it says so at once instead of waiting for an element that will never start.
    await expect(player.play()).rejects.toThrow('Could not load audio: no such file');
    expect(player.getState().playing).toBe(false);
    await expect(player.toggle()).rejects.toThrow('Could not load audio');

    // An element that had failed before it was handed over is not taken for one that plays.
    const dead = new FakeMedia();
    dead.paused = false;
    dead.error = { code: 2, message: 'cut short' };
    await player.load({ audio: dead as unknown as HTMLMediaElement });
    expect(player.getState().playing).toBe(false);
    await expect(player.play()).rejects.toThrow('Could not load audio: cut short');
  });

  it('asks for the next frame when a frame is over, whatever a callback did to the player', async () => {
    const frames: Array<() => void> = [];
    const askedInCallback: boolean[] = [];
    let inCallback = false;
    vi.stubGlobal('requestAnimationFrame', (frame: () => void) => {
      askedInCallback.push(inCallback);
      frames.push(frame);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const clock = { ms: 0 };
    const player = createMidiPlayer({ clock: () => clock.ms, maxCatchUp: 5000 });
    await player.load({ midi: beat });
    const stop = player.on('snare', () => {});
    player.on('kick', () => {
      // Each of these looks at whether the loop should run. The loop is in the middle of a frame.
      inCallback = true;
      stop();
      player.onFrame(() => {})();
      player.loop = !player.loop;
      inCallback = false;
    });
    for (const ms of [0, 1000]) {
      clock.ms = ms;
      frames.shift()?.();
    }
    // One request as the player is made, and one after each of the two frames.
    expect(askedInCallback).toEqual([false, false, false]);
    expect(frames).toHaveLength(1);
    player.dispose();
  });

  it('goes on with a clock of your own when the audio beside it is paused or ends', async () => {
    const clock = { ms: 0 };
    const { player, element } = await withMedia(beat, { clock: () => clock.ms, maxCatchUp: 5000 });
    const seen = logNotes(player);
    await element.play();
    element.pause();
    expect(player.getState()).toMatchObject({ playing: true, ended: false });
    clock.ms = 100;
    player.update();
    expect(seen).toEqual(['noteOn@0', 'noteOff@50']);
    await element.play();
    element.finish();
    expect(player.getState()).toMatchObject({ playing: true, ended: false });
    clock.ms = 600;
    player.update();
    expect(seen).toEqual(['noteOn@0', 'noteOff@50', 'noteOn@500', 'noteOff@550']);
  });

  it('goes on with a clock of your own when the audio beside it fails', async () => {
    const clock = { ms: 0 };
    const { player, element } = await withMedia(beat, { clock: () => clock.ms, maxCatchUp: 5000 });
    const seen = logNotes(player);
    player.update();
    element.paused = false; // it was started by the page
    element.fail('cut short');
    // The element does not keep the time here, so it is left alone: a real one reports a pause
    // after the call has returned, and that report would stop a player that can go on.
    expect(element.paused).toBe(false);
    expect(player.getState()).toMatchObject({ status: 'error', playing: true });
    expect(player.getState().error?.message).toBe('Could not load audio: cut short');
    expect(seen).toEqual(['noteOn@0']);
    clock.ms = 600;
    player.update();
    expect(seen).toEqual(['noteOn@0', 'noteOff@50', 'noteOn@500', 'noteOff@550']);
  });

  it('is not left playing when the element refuses to start for a reason of its own', async () => {
    const { player, element } = await withMedia(beat);
    element.play = () => {
      element.paused = false;
      element.emit('play');
      return Promise.reject(Object.assign(new Error('no supported source'), { name: 'NotSupportedError' }));
    };
    await expect(player.play()).rejects.toThrow('no supported source');
    expect(player.getState()).toMatchObject({ playing: false, blocked: false });
    expect(element.paused).toBe(true);
  });

  it('reports load failures through state and the returned promise', async () => {
    const player = createMidiPlayer({ autoUpdate: false });
    await expect(player.load({ midi: new Uint8Array(32) })).rejects.toThrow(/Not a MIDI file/);
    expect(player.getState().status).toBe('error');
    expect(player.getState().error?.message).toMatch(/Not a MIDI file/);
    await player.load({ midi: beat });
    expect(player.getState()).toMatchObject({ status: 'ready', error: null });
  });

  it('lets the latest load win', async () => {
    const player = createMidiPlayer({ autoUpdate: false });
    let release: (value: MidiEventInput[]) => void = () => {};
    const slow = player.load({ midi: new Promise<MidiEventInput[]>((resolve) => (release = resolve)) });
    await player.load({ midi: [{ time: 0, note: 1 }] });
    release(beat);
    await slow;
    expect(player.timeline?.events[0].note).toBe(1);
  });

  it('keeps a MIDI load going when audio is changed meanwhile', async () => {
    const player = createMidiPlayer({ autoUpdate: false });
    let release: (value: MidiEventInput[]) => void = () => {};
    const slow = player.load({ midi: new Promise<MidiEventInput[]>((resolve) => (release = resolve)) });
    await player.load({ audio: null });
    expect(player.getState().status).toBe('loading');
    release(beat);
    await slow;
    expect(player.getState()).toMatchObject({ status: 'ready', hasMidi: true });
    expect(player.timeline?.events).toHaveLength(8);
  });

  it('can be loaded again after dispose', async () => {
    const { player, at } = await manual();
    let hits = 0;
    player.on('kick', () => hits++);
    player.dispose();
    expect(player.getState()).toMatchObject({ status: 'idle', hasMidi: false });
    at(0);
    expect(hits).toBe(0);
    await player.load({ midi: beat });
    for (const ms of [1, 400, 800, 1001]) at(ms);
    expect(hits).toBe(2); // the kicks at 0 and 1000
  });
});

describe('createEnvelope', () => {
  it('spikes on a hit and eases back to zero', async () => {
    let wall = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const { player, at } = await manual(beat, { maxCatchUp: 5000 });
    const kick = createEnvelope(player, 'kick', { decay: 200 });
    const flat = createEnvelope(player, 'kick', { decay: 200, velocity: false });
    wall = 10;
    at(0);
    expect(kick.current).toBeCloseTo(100 / 127);
    wall = 110;
    at(100);
    expect(kick.current).toBeCloseTo((100 / 127) * 0.25);
    wall = 300;
    at(290);
    expect(kick.current).toBe(0);
    wall = 990;
    at(980);
    wall = 1010;
    at(1000);
    expect(kick.current).toBeCloseTo(64 / 127);
    expect(flat.current).toBe(1);
    kick.dispose();
    wall = 1200;
    at(1190);
    expect(kick.current).toBeCloseTo(64 / 127); // no longer following
  });

  it('holds while the note is down', async () => {
    let wall = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const { player, at } = await manual([{ time: 0, note: 60, duration: 1000, velocity: 127 }], { maxCatchUp: 5000 });
    const pad = createEnvelope(player, 60, { decay: 100, hold: true });
    wall = 1;
    at(0);
    wall = 900;
    at(900);
    expect(pad.current).toBe(1);
    wall = 1000;
    at(1000); // released
    wall = 1050;
    at(1050);
    expect(pad.current).toBeCloseTo(0.25);
  });
});

describe('createMidiStore (zustand)', () => {
  it('mirrors player state, held notes and the last note', async () => {
    const { player, at } = await manual();
    const store = createMidiStore(player, { timeStep: 100 });
    expect(store.getState()).toMatchObject({ status: 'ready', hasMidi: true, time: 0, activeNotes: [] });
    // These events say no tempo, so there are no bars and beats to show.
    expect(store.getState()).toMatchObject({ bar: 0, beat: 0, bpm: null, loopStart: null, loopEnd: null });

    at(0);
    expect(store.getState().activeNotes).toEqual([36]);
    expect(store.getState().lastNote?.note).toBe(36);
    at(260);
    expect(store.getState().time).toBe(200);
    expect(store.getState().activeNotes).toEqual([]);

    let notified = 0;
    store.subscribe(() => notified++);
    at(270); // same 100 ms step, nothing held: no store update at all
    expect(notified).toBe(0);

    player.loop = true;
    expect(store.getState().loop).toBe(true);

    store.dispose();
    at(500);
    expect(store.getState().lastNote?.note).toBe(36);
  });

  it('follows the bar, the beat and the tempo, with one store update per beat', async () => {
    const { player, at } = await manual(beat, { bpm: 120, maxCatchUp: 5000 });
    const store = createMidiStore(player, { timeStep: 0 });
    expect(store.getState()).toMatchObject({ bar: 1, beat: 1, bpm: 120 });
    at(0);
    at(100); // the kick is over; nothing new until the next beat
    const updates: Array<Partial<ReturnType<typeof store.getState>>> = [];
    store.subscribe((state, previous) => {
      if (state.beat !== previous.beat || state.bar !== previous.bar || state.bpm !== previous.bpm) updates.push(state);
    });
    at(300);
    at(1750);
    expect(updates.map(({ bar, beat, bpm }) => `${bar}.${beat} at ${bpm}`)).toEqual(['1.4 at 120']);
    at(2000);
    expect(store.getState()).toMatchObject({ bar: 2, beat: 1, bpm: 120 });

    player.setLoopRegion(0, 2000);
    expect(store.getState()).toMatchObject({ loopStart: 0, loopEnd: 2000 });
    store.dispose();
  });

  it('has the transport actions, stop among them', async () => {
    const { player, run } = builtIn();
    await player.load({ midi: beat });
    const store = createMidiStore(player);
    await store.getState().play();
    run(700);
    expect(store.getState()).toMatchObject({ playing: true, time: 700 });

    store.getState().stop();
    expect(store.getState().playing).toBe(false);
    expect(player.time).toBe(0);
    player.update();
    expect(store.getState().time).toBe(0);

    await store.getState().toggle();
    expect(store.getState().playing).toBe(true);
    store.getState().pause();
    store.dispose();
  });
});
