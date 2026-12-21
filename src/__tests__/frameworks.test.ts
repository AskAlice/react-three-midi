import '@angular/compiler';
import { DestroyRef, Injector, runInInjectionContext } from '@angular/core';
import { createRoot } from 'solid-js';
import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import * as angular from '../angular.js';
import { createMidiPlayer } from '../core/player.js';
import type { MidiEventInput } from '../core/types.js';
import * as solid from '../solid.js';
import * as svelte from '../svelte.js';

const beat: MidiEventInput[] = [
  { time: 0, note: 'kick', duration: 50 },
  { time: 500, note: 'snare', duration: 50 },
  { time: 1000, note: 'kick', duration: 50 },
];

async function manual() {
  const clock = { ms: 0 };
  const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false, maxCatchUp: 5000 });
  await player.load({ midi: beat });
  const at = (ms: number): void => {
    clock.ms = ms;
    player.update();
  };
  return { player, at };
}

describe('svelte binding', () => {
  it('subscribes outside a component and hands back the stop function', async () => {
    const { player, at } = await manual();
    let kicks = 0;
    const stop = svelte.onMidi('kick', () => kicks++, { player });
    const envelope = svelte.midiEnvelope('kick', { player, velocity: false });
    at(0);
    expect(kicks).toBe(1);
    expect(envelope.current).toBe(1);
    stop();
    at(1000);
    expect(kicks).toBe(1);
  });

  it('exposes state and the full snapshot as readable stores', async () => {
    const { player, at } = await manual();
    const state = svelte.midiState(player);
    expect(get(state).hasMidi).toBe(true);

    const seen: number[][] = [];
    const stop = svelte.midiStore(player).subscribe((snapshot) => seen.push(snapshot.activeNotes));
    at(0);
    at(60);
    player.loop = true;
    expect(seen).toEqual([[], [], [36], [], []]); // initial, lastNote, note held, released, loop
    stop();
    at(1000);
    expect(seen).toHaveLength(5);
  });

  it('explains a missing player', () => {
    expect(() => svelte.getMidiPlayer()).toThrow(/setMidiPlayer/);
  });
});

describe('solid binding', () => {
  it('subscribes until its root is disposed', async () => {
    const { player, at } = await manual();
    let kicks = 0;
    const { dispose, state, store, envelope } = createRoot((dispose) => {
      solid.createMidiAction('kick', () => kicks++, { player });
      return {
        dispose,
        state: solid.createMidiState(player),
        store: solid.createMidiStore(player),
        envelope: solid.createMidiEnvelope('kick', { player, velocity: false }),
      };
    });
    at(0);
    expect(kicks).toBe(1);
    expect(envelope.current).toBe(1);
    expect(store.activeNotes).toEqual([36]);
    expect(store.lastNote?.note).toBe(36);
    player.loop = true;
    expect(state().loop).toBe(true);
    expect(store.loop).toBe(true);
    dispose();
    at(1000);
    expect(kicks).toBe(1);
    expect(store.activeNotes).toEqual([36]);
  });

  it('explains a missing player', () => {
    expect(() => createRoot(() => solid.useMidiPlayer())).toThrow(/MidiProvider/);
  });
});

describe('angular binding', () => {
  it('injects the provided player and stops with its injector', async () => {
    const { player, at } = await manual();
    const injector = Injector.create({ providers: [angular.provideMidiPlayer(player)] });
    let kicks = 0;
    const { state, snapshot, envelope } = runInInjectionContext(injector, () => {
      expect(angular.injectMidiPlayer()).toBe(player);
      angular.injectMidiAction('kick', () => kicks++);
      return {
        state: angular.injectMidiState(),
        snapshot: angular.injectMidiSnapshot(),
        envelope: angular.injectMidiEnvelope('kick', { velocity: false }),
      };
    });
    at(0);
    expect(kicks).toBe(1);
    expect(envelope.current).toBe(1);
    expect(snapshot().activeNotes).toEqual([36]);
    player.loop = true;
    expect(state().loop).toBe(true);
    expect(snapshot().loop).toBe(true);

    expect(injector.get(DestroyRef)).toBeDefined();
    (injector as unknown as { destroy(): void }).destroy();
    at(1000);
    expect(kicks).toBe(1);
    expect(snapshot().activeNotes).toEqual([36]);
  });

  it('explains a missing player', () => {
    const injector = Injector.create({ providers: [] });
    expect(() => runInInjectionContext(injector, () => angular.injectMidiPlayer())).toThrow(/provideMidiPlayer/);
  });
});
