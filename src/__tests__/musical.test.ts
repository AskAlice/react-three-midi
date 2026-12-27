import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialSnapshot, mirrorPlayer, type MidiSnapshot } from '../core/mirror.js';
import { createMidiPlayer } from '../core/player.js';
import type { MidiBeat } from '../core/tempo.js';
import { beat, builtIn, manual, withMedia } from './harness.js';
import { END, smf, tempo, timeSignature } from './smf.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** "bar.beat" of every beat a player reports. */
function logBeats(player: ReturnType<typeof createMidiPlayer>): { names: string[]; beats: MidiBeat[] } {
  const names: string[] = [];
  const beats: MidiBeat[] = [];
  player.onBeat((reported) => {
    beats.push(reported);
    names.push(`${reported.bar}.${reported.beat}`);
  });
  return { names, beats };
}

describe('musical time on the player', () => {
  it('has no bars and beats until a tempo is known, and rebuilds them when it changes', async () => {
    const { player, at } = await manual();
    expect(player.tempo).toBeNull();
    expect(player.getMusicalTime()).toBeNull();
    expect(player.timeAt(2)).toBeNull();
    let beats = 0;
    player.onBeat(() => beats++);
    at(0);
    at(400);
    at(800);
    expect(beats).toBe(0);

    // A tempo for hand-written events, or for audio alone, comes from the bpm option.
    await player.load({ bpm: 120 });
    expect(player.tempo).not.toBeNull();
    expect(player.tempo).toBe(player.tempo); // kept until something changes
    expect(player.timeAt(2)).toBe(2000);
    expect(player.timeAt(2, 3)).toBe(3000);
    expect(player.getMusicalTime()).toMatchObject({ bar: 1, beat: 2, bpm: 120 }); // the clock stands at 800
    expect(player.getMusicalTime(2250)).toMatchObject({ bar: 2, beat: 1, beatPhase: 0.5 });

    // A file brings its own, whatever the option says.
    const file = smf(0, 480, [[[0, ...tempo(90)], [0, ...timeSignature(3, 4)], [0, 0x90, 60, 100], [1920, 0x80, 60, 0], [0, ...END]]]);
    await player.load({ midi: file, bpm: null });
    expect(player.getMusicalTime(0)).toMatchObject({ bpm: 90, timeSignature: [3, 4] });
    await player.load({ midi: file, bpm: 180 });
    expect(player.getMusicalTime(0)).toMatchObject({ bpm: 180 });
    expect(player.timeAt(2)).toBeCloseTo(1000, 6);

    await player.load({ midi: null, bpm: null });
    expect(player.tempo).toBeNull();
    player.dispose();
    expect(player.tempo).toBeNull();
  });

  it('measures the default musical time where notes are played: time + offset', async () => {
    const { player, at } = await manual(beat, { bpm: 120, offset: 250 });
    at(500);
    expect(player.getMusicalTime()).toMatchObject({ bar: 1, beat: 2, beatPhase: 0.5 });
    expect(player.getMusicalTime(player.time)).toMatchObject({ bar: 1, beat: 2, beatPhase: 0 });
  });
});

describe('onBeat', () => {
  it('reports every beat that playback passes, in order', async () => {
    const { player, at } = await manual(beat, { bpm: 120, maxCatchUp: 5000 });
    const { names, beats } = logBeats(player);
    at(0);
    expect(beats).toEqual([{ index: 0, bar: 1, beat: 1, downbeat: true, time: 0, bpm: 120, timeSignature: [4, 4] }]);
    at(499);
    expect(names).toEqual(['1.1']);
    at(500); // a frame exactly on the beat
    at(501);
    expect(names).toEqual(['1.1', '1.2']);
    at(2600); // a slow frame: four beats at once
    expect(names).toEqual(['1.1', '1.2', '1.3', '1.4', '2.1', '2.2']);
    expect(beats.map((reported) => reported.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(beats.map((reported) => reported.downbeat)).toEqual([true, false, false, false, true, false]);
  });

  it('arrives after the notes of its frame and before the frame listeners', async () => {
    const { player, at } = await manual(beat, { bpm: 120 });
    const order: string[] = [];
    player.onFrame(() => order.push('frame'));
    player.onBeat(() => order.push('beat'));
    player.on('kick', () => order.push('note'));
    at(0);
    expect(order).toEqual(['note', 'beat', 'frame']);
  });

  it('skips the beats a jump passes over, but not one it lands on', async () => {
    const { player, at } = await manual(beat, { bpm: 120 }); // maxCatchUp 500
    const { names } = logBeats(player);
    at(0);
    at(3000); // lands exactly on bar 2, beat 3
    expect(names).toEqual(['1.1', '2.3']);
    at(3100);
    at(5300); // lands between beats
    expect(names).toEqual(['1.1', '2.3']);
    at(5500);
    expect(names).toEqual(['1.1', '2.3', '3.4']);
    at(1200); // back: nothing replays, and the next beat is the one after the landing
    at(1500);
    expect(names).toEqual(['1.1', '2.3', '3.4', '1.4']);
  });

  it('looks ahead by the offset like notes do, and keeps the first beat', async () => {
    const { player, at } = await manual(beat, { bpm: 120, offset: 300 });
    const seen: Array<[number, number]> = [];
    player.onBeat((reported) => seen.push([reported.index, player.time]));
    at(0); // already 300 ms into the music: the beat at 0 has no earlier frame to play in
    at(190);
    at(210);
    expect(seen).toEqual([
      [0, 0],
      [1, 210],
    ]);
  });

  it('starts with beat 0, waits while paused, and needs no MIDI when the tempo is given', async () => {
    const { player, wall, run } = builtIn({ bpm: 100 });
    const { names } = logBeats(player);
    player.update();
    wall.ms = 1000;
    player.update();
    expect(names).toEqual([]); // not playing yet
    await player.play();
    run(1016, 16);
    expect(names).toEqual(['1.1']);
    run(2300); // 600 ms a beat
    expect(names).toEqual(['1.1', '1.2', '1.3']);
    player.pause();
    run(9000, 500);
    expect(names).toEqual(['1.1', '1.2', '1.3']);
    await player.play();
    run(9600);
    expect(names).toEqual(['1.1', '1.2', '1.3', '1.4']);
  });

  it('plays the first beat when nothing but a tempo was given, however playback starts', async () => {
    // Started before any frame ran.
    const first = builtIn({ bpm: 120 });
    const beats = logBeats(first.player).names;
    await first.player.play();
    first.run(16, 16);
    expect(beats).toEqual(['1.1']);
    first.run(600);
    expect(beats).toEqual(['1.1', '1.2']);

    // With a look-ahead, and frames that ran while it was still waiting.
    const second = builtIn({ bpm: 120, offset: 300 });
    const ahead = logBeats(second.player).names;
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

  it('follows an audio element with a known tempo', async () => {
    const { player, at } = await withMedia([], { bpm: 120 });
    await player.load({ midi: null });
    const { names } = logBeats(player);
    await player.play();
    for (const ms of [0, 300, 600, 900, 1200]) at(ms);
    expect(names).toEqual(['1.1', '1.2', '1.3']);
  });

  it('follows the time signature and the tempo changes of a file', async () => {
    // 6/8 at 120: an eighth note every 250 ms. From the second bar on, 60: every 500 ms.
    const file = smf(1, 480, [
      [[0, ...timeSignature(6, 8)], [0, ...tempo(120)], [1440, ...tempo(60)], [0, ...END]],
      [[0, 0x90, 60, 100], [2880, 0x80, 60, 0], [0, ...END]],
    ]);
    const { player, at } = await manual(null, { maxCatchUp: 5000 });
    await player.load({ midi: file });
    const { beats } = logBeats(player);
    at(0);
    at(2600);
    expect(beats.map((reported) => `${reported.bar}.${reported.beat}@${reported.time}`)).toEqual([
      '1.1@0',
      '1.2@250',
      '1.3@500',
      '1.4@750',
      '1.5@1000',
      '1.6@1250',
      '2.1@1500',
      '2.2@2000',
      '2.3@2500',
    ]);
    expect(beats[5].bpm).toBe(120);
    expect(beats[6].bpm).toBe(60);
  });

  it('plays the first beat of a loop region on every lap, and the last beat of a piece that stops', async () => {
    const { player, run } = builtIn({ bpm: 120, loop: true });
    player.setLoopRegion(player.timeAt(2) as number, player.timeAt(3) as number); // bar 2: 2000 to 4000
    const { names } = logBeats(player);
    player.seek(1900);
    await player.play();
    run(9000, 70); // 100 ms up to the region, then four laps of 2000 ms and 900 ms of a fifth
    // Never 3.1: the beat on the end of the region is the first beat of the next lap.
    expect(names).toEqual(Array.from({ length: 18 }, (_, index) => `2.${(index % 4) + 1}`));

    const once = builtIn({ bpm: 120 });
    await once.player.load({ midi: [{ time: 0, note: 'kick', duration: 1000 }] });
    const heard = logBeats(once.player);
    await once.player.play();
    once.run(2000, 70);
    expect(once.player.getState().ended).toBe(true);
    expect(heard.names).toEqual(['1.1', '1.2', '1.3']); // the beat at 1000, where it stops, included
  });

  it('does not look past the end of the piece for beats, whatever the offset', async () => {
    const lap = ['1.1', '1.2', '1.3', '1.4'];
    const bar = [{ time: 0, note: 'kick', duration: 2000 }]; // one bar at 120, ending on the bar line

    // Looping: the beat on the end belongs to the next lap, where it is 1.1 and not 2.1.
    const { player, run } = builtIn({ bpm: 120, loop: true, offset: 20 });
    await player.load({ midi: bar });
    const looped = logBeats(player).names;
    await player.play();
    run(4100, 10);
    expect(looped).toEqual([...lap, ...lap, '1.1']);

    // The same for an audio element that loops by itself.
    const media = await withMedia(bar, { bpm: 120, loop: true, offset: 20 });
    media.element.duration = 2;
    media.element.emit('durationchange');
    const sung = logBeats(media.player).names;
    await media.player.play();
    for (const ms of [0, 490, 990, 1490, 1985, 5, 490]) media.at(ms);
    expect(sung).toEqual([...lap, '1.1', '1.2']);

    // Not looping: a beat on the very end is the last thing played, one beyond it never is.
    const whole = builtIn({ bpm: 120, offset: 20 });
    await whole.player.load({ midi: bar });
    const last = logBeats(whole.player).names;
    await whole.player.play();
    whole.run(2100, 10);
    expect(last).toEqual([...lap, '2.1']);
    const short = builtIn({ bpm: 120, offset: 20 });
    await short.player.load({ midi: [{ time: 0, note: 'kick', duration: 1990 }] });
    const cut = logBeats(short.player).names;
    await short.player.play();
    short.run(2100, 10);
    expect(cut).toEqual(lap);

    // A player with nothing but a tempo has no end: it counts on.
    const endless = builtIn({ bpm: 120, loop: true, offset: 20 });
    const counted = logBeats(endless.player).names;
    await endless.player.play();
    endless.run(2100, 10);
    expect(counted).toEqual([...lap, '2.1']);
  });

  it('starts over at 1.1 when a state listener plays again as the piece ends', async () => {
    const { player, run } = builtIn({ bpm: 120 });
    await player.load({ midi: [{ time: 0, note: 'kick', duration: 1900 }] });
    const { names, beats } = logBeats(player);
    player.subscribe((state) => {
      if (state.ended) void player.play();
    });
    await player.play();
    run(2500);
    expect(names).toEqual(['1.1', '1.2', '1.3', '1.4', '1.1', '1.2']);
    expect(beats.map((reported) => reported.index)).toEqual([0, 1, 2, 3, 0, 1]);
  });

  it('survives a tempo too fast to count, from a file or from the options', async () => {
    // What a file can say at most: a quarter note every microsecond, and 4/128 on top of it.
    const file = smf(1, 96, [
      [[0, 0xff, 0x51, 0x03, 0, 0, 1], [0, ...timeSignature(4, 128)], [0, ...END]],
      [[0, 0x90, 60, 100], [96 * 1000 * 600, 0x80, 60, 0], [0, ...END]], // 600 ms of it
    ]);
    const fast = builtIn();
    await fast.player.load({ midi: file });
    expect(fast.player.duration).toBeCloseTo(600);
    const reported = logBeats(fast.player).beats;
    let calls = 0;
    const map = fast.player.tempo as NonNullable<typeof fast.player.tempo>;
    const beatAt = map.beatAt;
    map.beatAt = (index) => {
      if (++calls > 100000) throw new Error('counting without end');
      return beatAt(index);
    };
    await fast.player.play();
    expect(() => fast.run(700, 16)).not.toThrow();
    expect(fast.player.getState().ended).toBe(true);
    // Far more beats than can be told apart went by in every frame: they are skipped, like the
    // beats a long stall jumps over.
    expect(reported.length).toBeLessThan(100);
    for (const one of reported) expect(map.beatIndexAt(one.time)).toBeCloseTo(one.index, 0);

    // A tempo that is plain nonsense must not hang either, nor one that counts beyond what a
    // number can hold.
    for (const bpm of [1e15, 1e300]) {
      const absurd = builtIn({ bpm });
      let beats = 0;
      absurd.player.onBeat(() => beats++);
      await absurd.player.play();
      absurd.run(160, 16);
      expect(beats).toBeLessThan(100);
    }
  });

  it('survives a listener that throws, and stops when unsubscribed', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { player, at } = await manual(beat, { bpm: 120 });
    let reached = 0;
    player.onBeat(() => {
      throw new Error('boom');
    });
    const off = player.onBeat(() => reached++);
    at(0);
    expect(reached).toBe(1);
    expect(errors).toHaveBeenCalledOnce();
    off();
    at(500);
    expect(reached).toBe(1);
  });

  it('does not report the beats that went by while nobody listened', async () => {
    const { player, at } = await manual(beat, { bpm: 120, maxCatchUp: 5000 });
    const first: number[] = [];
    const off = player.onBeat((reported) => first.push(reported.index));
    at(0);
    off();
    at(1200);
    at(2300);
    const second: number[] = [];
    player.onBeat((reported) => second.push(reported.index));
    at(2600);
    expect(first).toEqual([0]);
    expect(second).toEqual([5]);
  });

  it('keeps the frame loop running like any other subscription', () => {
    const request = vi.fn(() => 1);
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', request);
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const player = createMidiPlayer({ bpm: 120 });
    expect(request).not.toHaveBeenCalled();
    const off = player.onBeat(() => {});
    expect(request).toHaveBeenCalledOnce();
    off();
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('mirrorPlayer: bar, beat and bpm', () => {
  const musical = (patches: Array<Partial<MidiSnapshot>>) => patches.filter((patch) => 'bar' in patch || 'beat' in patch || 'bpm' in patch);

  it('starts from where the player is and sends one patch per beat', async () => {
    const { player, at } = await manual(beat, { bpm: 120, maxCatchUp: 5000 });
    expect(initialSnapshot(player)).toMatchObject({ bar: 1, beat: 1, bpm: 120, loopStart: null, loopEnd: null });
    const patches: Array<Partial<MidiSnapshot>> = [];
    const stop = mirrorPlayer(player, (patch) => patches.push(patch), { timeStep: 0 });
    for (const ms of [0, 100, 200, 499]) at(ms);
    expect(musical(patches)).toEqual([]); // still bar 1, beat 1, as the snapshot began
    for (const ms of [500, 600, 700]) at(ms);
    expect(musical(patches)).toEqual([{ bar: 1, beat: 2, bpm: 120 }]);
    at(2100);
    expect(musical(patches)).toEqual([
      { bar: 1, beat: 2, bpm: 120 },
      { bar: 2, beat: 1, bpm: 120 },
    ]);
    stop();
    at(3000);
    expect(musical(patches)).toHaveLength(2);
  });

  it('says 0, 0 and null while no tempo is known, and catches up when one arrives', async () => {
    const { player, at } = await manual();
    expect(initialSnapshot(player)).toMatchObject({ bar: 0, beat: 0, bpm: null });
    const patches: Array<Partial<MidiSnapshot>> = [];
    mirrorPlayer(player, (patch) => patches.push(patch));
    at(0);
    at(600);
    expect(musical(patches)).toEqual([]);
    await player.load({ bpm: 100 });
    at(700);
    expect(musical(patches)).toEqual([{ bar: 1, beat: 2, bpm: 100 }]);
    await player.load({ bpm: null });
    at(800);
    expect(musical(patches)).toEqual([
      { bar: 1, beat: 2, bpm: 100 },
      { bar: 0, beat: 0, bpm: null },
    ]);
  });

  it('reports a tempo change between beats without waiting for the next beat', async () => {
    const { player, at } = await manual(
      [
        { type: 'meta', meta: 'setTempo', bpm: 120, time: 0 },
        { type: 'meta', meta: 'setTempo', bpm: 60, time: 750 },
        { time: 4000, note: 60 },
      ],
      { maxCatchUp: 5000 },
    );
    const patches: Array<Partial<MidiSnapshot>> = [];
    mirrorPlayer(player, (patch) => patches.push(patch));
    for (const ms of [0, 600, 700, 800, 900]) at(ms);
    expect(musical(patches)).toEqual([
      { bar: 1, beat: 2, bpm: 120 },
      { bar: 1, beat: 2, bpm: 60 },
    ]);
  });
});
