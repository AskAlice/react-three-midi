import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEnvelope } from '../core/envelope.js';
import type { MidiPlayerState } from '../core/player.js';
import type { MidiScope } from '../core/scope.js';
import { beat, manual } from './harness.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('player.scope()', () => {
  it('removes everything subscribed through it, and nothing else', async () => {
    const { player, at } = await manual(beat, { bpm: 120 });
    const scope = player.scope();
    const calls = { own: 0, note: 0, idle: 0, frame: 0, beat: 0, state: 0 };
    player.on('kick', () => calls.own++);
    scope.on('kick', () => calls.note++, { fallback: () => calls.idle++ });
    scope.onFrame(() => calls.frame++);
    scope.onBeat(() => calls.beat++);
    scope.subscribe(() => calls.state++);

    at(0);
    at(100);
    player.loop = true;
    expect(calls).toEqual({ own: 1, note: 1, idle: 1, frame: 2, beat: 1, state: 1 });
    expect(scope.disposed).toBe(false);

    scope.dispose();
    scope.dispose(); // twice is fine
    expect(scope.disposed).toBe(true);
    at(1000);
    player.loop = false;
    expect(calls).toEqual({ own: 2, note: 1, idle: 1, frame: 2, beat: 1, state: 1 });
    // The player was left alone.
    expect(player.getState()).toMatchObject({ status: 'ready', hasMidi: true });
  });

  it('reads and writes through to the player', async () => {
    const { player, at } = await manual();
    const scope = player.scope();
    expect(scope.player).toBe(player);
    expect(scope.timeline).toBe(player.timeline);
    expect(scope.audio).toBe(player.audio);
    expect(scope.duration).toBe(1550);
    expect('seek' in scope && 'envelope' in scope && !('nonsense' in scope)).toBe(true);

    scope.loop = true;
    scope.offset = 20;
    scope.maxCatchUp = 5000;
    expect(player.getState().loop).toBe(true);
    expect(player.offset).toBe(20);
    expect(player.maxCatchUp).toBe(5000);
    expect(() => (scope.playbackRate = 0)).toThrow(RangeError);
    scope.setLoopRegion(0, 400);
    expect(scope.getState()).toMatchObject({ loopStart: 0, loopEnd: 400 });

    // Methods work when taken off the scope, and stay the same function.
    const { isNoteOn, getActiveNotes, update } = scope;
    expect(scope.isNoteOn).toBe(isNoteOn);
    at(0);
    expect(isNoteOn('kick')).toBe(true);
    expect(getActiveNotes()).toEqual([36]);
    expect(() => update()).not.toThrow();
    expect(scope.activeNotesVersion).toBe(player.activeNotesVersion);

    // What the scope adds is not for assigning.
    expect(() => ((scope as { disposed: boolean }).disposed = true)).toThrow(TypeError);
    expect(scope.disposed).toBe(false);
  });

  it('sends what its callbacks throw to onError, and lets the frame carry on', async () => {
    const consoleErrors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { player, at } = await manual(beat, { bpm: 120 });
    const errors: string[] = [];
    const scope = player.scope({ onError: (error) => errors.push((error as Error).message) });
    const fail = (message: string) => () => {
      throw new Error(message);
    };
    scope.on('kick', fail('note'));
    scope.on('snare', () => {}, { fallback: fail('fallback') });
    scope.onBeat(fail('beat'));
    scope.onFrame(fail('frame'));
    scope.subscribe(fail('state'));
    let after = 0;
    player.onFrame(() => after++);

    at(0);
    expect(errors).toEqual(['note', 'fallback', 'beat', 'frame']);
    expect(after).toBe(1);
    player.loop = true;
    expect(errors).toEqual(['note', 'fallback', 'beat', 'frame', 'state']);
    expect(consoleErrors).not.toHaveBeenCalled();

    // A mistake in the subscription itself is thrown to whoever made it, at once.
    expect(() => scope.on('snaer', () => {})).toThrow(/not a MIDI note/);

    // Without onError, errors are reported the way the player reports them.
    const plain = player.scope();
    plain.on('kick', fail('plain'));
    at(1000);
    expect(consoleErrors).toHaveBeenCalledOnce();
  });

  it('sends what a filter throws to onError too, and takes that for no match', async () => {
    const consoleErrors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { player, at } = await manual(beat);
    const errors: string[] = [];
    const scope = player.scope({ onError: (error) => errors.push((error as Error).message) });
    let matched = 0;
    let after = 0;
    scope.on(
      () => {
        throw new Error('predicate');
      },
      () => matched++,
    );
    const filter = {
      type: 'noteOn' as const,
      test: (): boolean => {
        throw new Error('test');
      },
    };
    scope.on(filter, () => matched++);
    // An envelope made through the scope listens through it as well.
    const envelope = scope.envelope(() => {
      throw new Error('envelope');
    });
    scope.on('kick', () => after++);
    player.onFrame(() => after++);

    expect(() => at(0)).not.toThrow();
    expect(errors).toEqual(['predicate', 'test', 'envelope']);
    expect(matched).toBe(0);
    expect(envelope.current).toBe(0);
    expect(after).toBe(2);
    expect(consoleErrors).not.toHaveBeenCalled();
    expect(Object.keys(filter)).toEqual(['type', 'test']); // the filter that was passed in is left as it was

    // A filter that works is not changed by any of this.
    let snares = 0;
    scope.on((event) => event.type === 'noteOn' && event.note === 38, () => snares++);
    scope.on({ type: 'noteOn', test: (event) => event.note === 38 }, () => snares++);
    at(500);
    expect(snares).toBe(2);
  });

  it('turns its subscribing methods into no-ops once disposed', async () => {
    const { player, at } = await manual(beat, { bpm: 120 });
    const scope = player.scope();
    scope.dispose();
    let calls = 0;
    const offs = [
      scope.on('kick', () => calls++),
      scope.onFrame(() => calls++),
      scope.onBeat(() => calls++),
      scope.subscribe(() => calls++),
    ];
    at(0);
    player.loop = true;
    expect(calls).toBe(0);
    for (const off of offs) expect(() => off()).not.toThrow();
    const envelope = scope.envelope('kick');
    at(1000);
    expect(envelope.current).toBe(0);
    expect(() => envelope.dispose()).not.toThrow();
    // Everything else still reads through.
    expect(scope.time).toBe(1000);
    expect(scope.getState().loop).toBe(true);
  });

  it('forgets a subscription that was removed by hand, and undoes the rest last in, first out', async () => {
    const { player, at } = await manual();
    const scope = player.scope();
    const order: string[] = [];
    let calls = 0;
    const off = scope.on('kick', () => calls++);
    scope.add(() => order.push('first'));
    scope.add(() => order.push('second'));
    off();
    off();
    at(0);
    expect(calls).toBe(0);
    scope.dispose();
    expect(order).toEqual(['second', 'first']);
    // Too late to register: it is undone straight away.
    scope.add(() => order.push('late'));
    expect(order).toEqual(['second', 'first', 'late']);
  });

  it('runs every cleanup even when one of them throws', async () => {
    const { player } = await manual();
    const errors: unknown[] = [];
    const scope = player.scope({ onError: (error) => errors.push(error) });
    let ran = 0;
    scope.add(() => ran++);
    scope.add(() => {
      throw new Error('cleanup');
    });
    scope.add(() => ran++);
    expect(() => scope.dispose()).not.toThrow();
    expect(ran).toBe(2);
    expect(errors).toHaveLength(1);
  });

  it('makes envelopes that go with it, and can be handed to createEnvelope', async () => {
    let wall = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const { player, at } = await manual(beat, { maxCatchUp: 5000 });
    const scope = player.scope();
    const kick = scope.envelope('kick', { decay: 200, velocity: false });
    const snare = createEnvelope(scope, 'snare', { velocity: false });
    const kept = scope.envelope('kick', { velocity: false });
    wall = 10;
    at(0);
    expect(kick.current).toBe(1);
    wall = 110;
    at(100);
    expect(kick.current).toBeCloseTo(0.25);
    wall = 510;
    at(500);
    expect(snare.current).toBe(1);
    kept.dispose(); // disposing one early is fine
    scope.dispose();
    wall = 1010;
    at(1000);
    expect(kick.current).toBe(0); // the kick at 1000 did not reach it
    expect(snare.current).toBe(1); // nor did the frames
  });

  it('disposes the scopes made from it, which report errors the same way unless told otherwise', async () => {
    const { player, at } = await manual();
    const errors: string[] = [];
    const parent = player.scope({ onError: () => errors.push('parent') });
    const child = parent.scope();
    const other = parent.scope({ onError: () => errors.push('other') });
    const boom = () => {
      throw new Error('boom');
    };
    child.on('kick', boom);
    other.on('kick', boom);
    let calls = 0;
    child.onFrame(() => calls++);
    at(0);
    expect(errors).toEqual(['parent', 'other']);
    expect(calls).toBe(1);

    // A child goes on its own without taking the parent along.
    other.dispose();
    expect(parent.disposed).toBe(false);
    parent.dispose();
    expect(child.disposed).toBe(true);
    at(1000);
    expect(calls).toBe(1);
    expect(errors).toHaveLength(2);
    expect(parent.scope().disposed).toBe(true);
  });

  it('disconnects live inputs it connected', async () => {
    const input = { state: 'connected', name: 'Pads', id: '1', addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const access = { inputs: new Map([['1', input]]), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal('navigator', { requestMIDIAccess: () => Promise.resolve(access) });
    const { player } = await manual();
    const states: MidiPlayerState[] = [];
    player.subscribe((state) => states.push(state));

    const scope: MidiScope = player.scope();
    await scope.connectInput();
    expect(player.getState().inputs).toEqual(['Pads']);
    scope.dispose();
    expect(player.getState().inputs).toEqual([]);
    expect(input.removeEventListener).toHaveBeenCalledOnce();

    // Disposed while the browser was still asking: the inputs are let go again.
    const late = player.scope();
    const pending = late.connectInput();
    late.dispose();
    await expect(pending).resolves.toBeTypeOf('function');
    expect(player.getState().inputs).toEqual([]);
    // And afterwards it does not ask at all.
    const asked = vi.fn(() => Promise.resolve(access));
    vi.stubGlobal('navigator', { requestMIDIAccess: asked });
    await expect(late.connectInput()).resolves.toBeTypeOf('function');
    expect(asked).not.toHaveBeenCalled();
  });

  it('leaves a newer connection alone when the one it replaced is disconnected', async () => {
    const input = { state: 'connected', name: 'Pads', id: '1', addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const access = { inputs: new Map([['1', input]]), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal('navigator', { requestMIDIAccess: () => Promise.resolve(access) });
    const { player } = await manual();

    const first = player.scope();
    await first.connectInput();
    const second = player.scope();
    const disconnect = await second.connectInput(); // takes over from the first
    expect(player.getState().inputs).toEqual(['Pads']);
    first.dispose(); // its connection is long gone: nothing to undo
    expect(player.getState().inputs).toEqual(['Pads']);
    expect(input.addEventListener).toHaveBeenCalledTimes(2);
    expect(input.removeEventListener).toHaveBeenCalledTimes(1);
    disconnect();
    disconnect();
    expect(player.getState().inputs).toEqual([]);
    expect(input.removeEventListener).toHaveBeenCalledTimes(2);

    // An effect that runs, is cleaned up and runs again before the browser has answered.
    const one = player.scope();
    const asking = one.connectInput();
    one.dispose();
    const two = player.scope();
    await Promise.all([asking, two.connectInput()]);
    expect(player.getState().inputs).toEqual(['Pads']);
    two.dispose();
    expect(player.getState().inputs).toEqual([]);
  });

  it('lets go of a child scope that was disposed by hand', async () => {
    // Asks the engine for its garbage collector, which is not exposed by default.
    const { setFlagsFromString } = await import('node:v8');
    const { runInNewContext } = await import('node:vm');
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc') as () => void;

    const { player } = await manual();
    const parent = player.scope();
    let undone = 0;
    /** A child that is used and then disposed, as a mounted item does on a page that lives long. */
    const spawn = (): WeakRef<MidiScope> => {
      const child = parent.scope();
      child.on('kick', () => {});
      child.add(() => undone++);
      child.dispose();
      return new WeakRef(child);
    };
    const children = Array.from({ length: 50 }, spawn);
    expect(undone).toBe(50);
    // A long-lived parent must not keep every child it ever had. (The engine may hold on to
    // the odd one for reasons of its own; a parent that keeps them keeps all fifty.)
    await new Promise((resolve) => setTimeout(resolve, 0));
    collect();
    expect(children.filter((child) => child.deref() !== undefined).length).toBeLessThan(5);

    // One that is still alive goes with the parent, once.
    const alive = parent.scope();
    alive.add(() => undone++);
    parent.dispose();
    expect(alive.disposed).toBe(true);
    expect(undone).toBe(51);
  });
});
