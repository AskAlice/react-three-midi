import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEnvelope } from '../src/midi/envelope';
import { mirrorPlayer, initialSnapshot } from '../src/midi/mirror';
import { createMidiPlayer } from '../src/midi/player';
import type { MidiEventInput, MidiFrame } from '../src/midi/types';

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
    wall += 600; // wraps
    player.update();
    expect(player.getState().playing).toBe(true);
    expect(player.time).toBe(0);
    wall += 10;
    player.update();
    expect(kicks).toBe(2); // the kick at 0, twice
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

describe('mirrorPlayer', () => {
  it('reports state, held notes and the last note as patches', async () => {
    const { player, at } = await manual();
    let snapshot = initialSnapshot(player);
    let patches = 0;
    const stop = mirrorPlayer(player, (patch) => {
      snapshot = { ...snapshot, ...patch };
      patches++;
    });
    expect(snapshot).toMatchObject({ status: 'ready', hasMidi: true, time: 0, activeNotes: [] });
    at(0);
    expect(snapshot.activeNotes).toEqual([36]);
    expect(snapshot.lastNote?.note).toBe(36);
    at(260);
    expect(snapshot.time).toBe(200);
    expect(snapshot.activeNotes).toEqual([]);
    const settled = patches;
    at(270); // same 100 ms step, nothing held: no patch at all
    expect(patches).toBe(settled);
    stop();
    at(500);
    expect(snapshot.lastNote?.note).toBe(36);
  });
});
