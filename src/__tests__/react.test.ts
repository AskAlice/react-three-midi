// @vitest-environment happy-dom
import { act, createElement, StrictMode, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMidiPlayer, type MidiPlayer } from '../core/player.js';
import type { MidiEventInput } from '../core/types.js';
import { MidiProvider, useMidiAction, useMidiEnvelope, useMidiPlayer, useMidiState } from '../react.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const beat: MidiEventInput[] = [
  { time: 0, note: 'kick', duration: 50 },
  { time: 500, note: 'snare', duration: 50 },
  { time: 1000, note: 'kick', duration: 50 },
];

let root: Root | null = null;
async function render(node: ReactNode): Promise<HTMLElement> {
  const container = document.createElement('div');
  root = createRoot(container);
  await act(async () => root?.render(createElement(StrictMode, null, node)));
  return container;
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  vi.restoreAllMocks();
});

async function manual() {
  const clock = { ms: 0 };
  const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false, maxCatchUp: 5000 });
  await player.load({ midi: beat });
  const at = (ms: number) =>
    act(async () => {
      clock.ms = ms;
      player.update();
    });
  return { player, at };
}

describe('react bindings', () => {
  it('useMidiAction calls the latest inline callback without resubscribing', async () => {
    const { player, at } = await manual();
    const on = vi.spyOn(player, 'on');
    const seen: string[] = [];
    let bump: () => void = () => {};
    function Probe() {
      const [label, setLabel] = useState('first');
      bump = () => setLabel('second');
      // A new filter object and a new closure on every render, as people write them.
      useMidiAction({ note: 'kick' }, () => seen.push(label));
      return null;
    }
    await render(createElement(MidiProvider, { player }, createElement(Probe)));
    const subscriptions = on.mock.calls.length;
    await at(0);
    await act(async () => bump());
    await at(1000);
    expect(seen).toEqual(['first', 'second']);
    expect(on.mock.calls.length).toBe(subscriptions);
  });

  it('useMidiAction resubscribes when the filter changes meaning, and passes fallback', async () => {
    const { player, at } = await manual();
    const seen: Array<number | undefined> = [];
    let idle = 0;
    let setNote: (note: string) => void = () => {};
    function Probe() {
      const [note, set] = useState('kick');
      setNote = set;
      useMidiAction(note, ({ event }) => seen.push(event.note), () => idle++);
      return null;
    }
    await render(createElement(MidiProvider, { player }, createElement(Probe)));
    await at(0);
    await act(async () => setNote('snare'));
    await at(300);
    await at(500);
    await at(1000);
    expect(seen).toEqual([36, 38]);
    expect(idle).toBe(2);
  });

  it('unsubscribes on unmount', async () => {
    const { player, at } = await manual();
    let hits = 0;
    function Probe() {
      useMidiAction('kick', () => hits++);
      return null;
    }
    await render(createElement(MidiProvider, { player }, createElement(Probe)));
    await at(0);
    await act(async () => root?.unmount());
    root = null;
    await at(1000);
    expect(hits).toBe(1);
  });

  it('useMidiEnvelope returns a stable handle that follows hits', async () => {
    const { player, at } = await manual();
    const handles = new Set<object>();
    let handle: { readonly current: number } = { current: -1 };
    let rerender: () => void = () => {};
    function Probe() {
      const [, set] = useState(0);
      rerender = () => set((n) => n + 1);
      handle = useMidiEnvelope('kick', { velocity: false });
      handles.add(handle);
      return null;
    }
    await render(createElement(MidiProvider, { player }, createElement(Probe)));
    expect(handle.current).toBe(0);
    await at(0);
    expect(handle.current).toBe(1);
    await act(async () => rerender());
    expect(handles.size).toBe(1);
    expect(handle.current).toBe(1);
  });

  it('useMidiState re-renders on the selected slice', async () => {
    const { player } = await manual();
    let renders = 0;
    function Probe() {
      renders++;
      return createElement('output', null, String(useMidiState((state) => state.loop)));
    }
    const container = await render(createElement(MidiProvider, { player }, createElement(Probe)));
    expect(container.textContent).toBe('false');
    const before = renders;
    await act(async () => {
      player.loop = true;
    });
    expect(container.textContent).toBe('true');
    expect(renders - before).toBeLessThanOrEqual(2); // one update, doubled by StrictMode
    const settled = renders;
    await act(async () => {
      player.seek(0); // changes nothing this component selected
    });
    expect(renders).toBe(settled);
  });

  it('MidiProvider can own the player: it loads from props and survives StrictMode', async () => {
    const clock = { ms: 0 };
    let owned: MidiPlayer | null = null;
    let hits = 0;
    function Probe() {
      owned = useMidiPlayer();
      useMidiAction('kick', () => hits++);
      return createElement('output', null, useMidiState((state) => state.status));
    }
    const container = await render(
      createElement(MidiProvider, { midi: beat, clock: () => clock.ms, autoUpdate: false, loop: true, offset: 7 }, createElement(Probe)),
    );
    await act(async () => {}); // let load() settle
    const player = owned as unknown as MidiPlayer;
    expect(container.textContent).toBe('ready');
    expect(player.loop).toBe(true);
    expect(player.offset).toBe(7);
    await act(async () => player.update());
    expect(hits).toBe(1);

    await act(async () => root?.unmount());
    root = null;
    expect(player.getState()).toMatchObject({ status: 'idle', hasMidi: false });
  });

  it('explains a missing provider', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    function Probe() {
      useMidiPlayer();
      return null;
    }
    await expect(render(createElement(Probe))).rejects.toThrow(/Wrap the tree in <MidiProvider>/);
    errors.mockRestore();
  });
});
