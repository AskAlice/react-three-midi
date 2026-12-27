// @vitest-environment happy-dom
import { advance, createRoot as createCanvasRoot, useThree, type ReconcilerRoot, type RootState } from '@react-three/fiber';
import { act, createElement, StrictMode, Suspense, use, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMidiPlayer, type MidiPlayer, type MidiPlayerOptions } from '../core/player.js';
import type { MidiEventInput } from '../core/types.js';
import { MidiFrameSync } from '../r3f.js';
import { MidiProvider, useMidiAction, useMidiBeat, useMidiEnvelope, useMidiPlayer, useMidiState, type MidiProviderProps } from '../react.js';
import { FakeMedia } from './harness.js';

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

/** The part of a WebXR manager that react-three-fiber and the frame sync use, with a switch for the session. */
function fakeXr() {
  const listeners = new Map<string, Set<() => void>>();
  return {
    enabled: false,
    isPresenting: false,
    addEventListener(type: string, listener: () => void): void {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(listener);
    },
    removeEventListener(type: string, listener: () => void): void {
      listeners.get(type)?.delete(listener);
    },
    setAnimationLoop(): void {},
    /** Starts or ends a session, the way three.js reports it. */
    present(presenting: boolean): void {
      this.isPresenting = presenting;
      for (const listener of [...(listeners.get(presenting ? 'sessionstart' : 'sessionend') ?? [])]) listener();
    },
  };
}

type Frameloop = RootState['frameloop'];
interface Canvas {
  xr: ReturnType<typeof fakeXr>;
  /** Changes the `frameloop` setting, as a new prop on `<Canvas>` would. */
  setFrameloop(frameloop: Frameloop): Promise<void>;
}

// The real react-three-fiber, with a renderer that draws nothing: what `<Canvas>` sets up, without WebGL.
let canvasRoot: ReconcilerRoot<HTMLCanvasElement> | null = null;
async function renderCanvas(node: ReactNode, frameloop: Frameloop = 'never'): Promise<Canvas> {
  const element = document.createElement('canvas');
  const xr = fakeXr();
  const gl = {
    domElement: element,
    render(): void {},
    setSize(): void {},
    setPixelRatio(): void {},
    getPixelRatio: () => 1,
    dispose(): void {},
    forceContextLoss(): void {},
    renderLists: { dispose(): void {} },
    shadowMap: { enabled: false, type: 0, needsUpdate: false },
    xr,
    outputColorSpace: 'srgb',
    toneMapping: 0,
    setAnimationLoop(): void {},
  };
  let set: (frameloop: Frameloop) => void = () => {};
  function Settings(): null {
    set = useThree((state) => state.setFrameloop);
    return null;
  }
  const created = createCanvasRoot(element);
  canvasRoot = created;
  await act(async () => {
    await created.configure({ gl: gl as never, frameloop, size: { width: 100, height: 100, top: 0, left: 0 } });
    created.render(createElement(StrictMode, null, createElement(Settings), node));
  });
  return { xr, setFrameloop: (next) => act(async () => set(next)) };
}
/** One frame of react-three-fiber's loop, as `frameloop="never"` leaves it to the application. */
const frame = (xrFrame?: object): Promise<void> =>
  act(async () => {
    advance(performance.now(), true, undefined, xrFrame as never);
  });

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  await act(async () => canvasRoot?.unmount());
  canvasRoot = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function manual(options: MidiPlayerOptions = {}, events: MidiEventInput[] = beat) {
  const clock = { ms: 0 };
  const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false, maxCatchUp: 5000, ...options });
  await player.load({ midi: events });
  const at = (ms: number) =>
    act(async () => {
      clock.ms = ms;
      player.update();
    });
  return { player, clock, at };
}

/** Replaces requestAnimationFrame with counters, to see whether a player runs its own loop. */
function countAnimationFrames() {
  const requested = vi.fn(() => 1);
  const cancelled = vi.fn();
  vi.stubGlobal('requestAnimationFrame', requested);
  vi.stubGlobal('cancelAnimationFrame', cancelled);
  return { requested, cancelled };
}

/** Replaces requestAnimationFrame with a queue: `run()` is one tick of the browser, for whoever asked for it. */
function queueAnimationFrames() {
  let queue = new Map<number, (time: number) => void>();
  let ids = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
    queue.set(++ids, callback);
    return ids;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    queue.delete(id);
  });
  return {
    run: (): Promise<void> =>
      act(async () => {
        const due = queue;
        queue = new Map();
        for (const callback of due.values()) callback(performance.now());
      }),
  };
}

/** Stands in for the `Audio` the player creates from a URL, and keeps every element made. */
function fakeAudio(): FakeMedia[] {
  const made: FakeMedia[] = [];
  class FakeAudio extends FakeMedia {
    src = '';
    preload = '';
    constructor() {
      super();
      made.push(this);
    }
    removeAttribute(): void {
      this.src = '';
    }
    load(): void {}
  }
  vi.stubGlobal('Audio', FakeAudio);
  return made;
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

  it('useMidiAction and useMidiEnvelope call the latest `test` of an inline filter object', async () => {
    const quiet: MidiEventInput[] = [
      { time: 0, note: 'kick', duration: 50, velocity: 40 },
      { time: 1000, note: 'kick', duration: 50, velocity: 40 },
      { time: 2000, note: 'kick', duration: 50, velocity: 40 },
    ];
    const { player, at } = await manual({}, quiet);
    const on = vi.spyOn(player, 'on');
    const seen: number[] = [];
    let handle: { readonly current: number } = { current: -1 };
    let setMin: (min: number) => void = () => {};
    function Probe() {
      const [min, set] = useState(100);
      setMin = set;
      // The `test` closes over state, and is a new function on every render.
      useMidiAction({ note: 'kick', test: (event) => (event.velocity ?? 0) >= min }, ({ event }) => seen.push(event.time));
      handle = useMidiEnvelope({ note: 'kick', test: (event) => (event.velocity ?? 0) >= min }, { velocity: false, decay: 1e9 });
      return null;
    }
    await render(createElement(MidiProvider, { player }, createElement(Probe)));
    const subscriptions = on.mock.calls.length;
    await at(0); // too quiet for the first threshold
    expect(seen).toEqual([]);
    expect(handle.current).toBe(0);
    await act(async () => setMin(10));
    await at(1000);
    expect(seen).toEqual([1000]);
    expect(handle.current).toBe(1);
    expect(on.mock.calls.length).toBe(subscriptions); // the same subscriptions: nothing started over

    await act(async () => setMin(100));
    await at(2000);
    expect(seen).toEqual([1000]);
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

  it('useMidiEnvelope hands every envelope option on, the newer ones too', async () => {
    let wall = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const { player, at } = await manual({}, [{ time: 0, note: 'kick', duration: 2000 }]);
    let rise: { readonly current: number } = { current: -1 };
    let pad: { readonly current: number } = { current: -1 };
    function Probe() {
      rise = useMidiEnvelope('kick', { attack: 100, velocity: false });
      pad = useMidiEnvelope('kick', { hold: true, sustain: 0.5, decay: 100, velocity: false });
      return null;
    }
    await render(createElement(MidiProvider, { player }, createElement(Probe)));
    wall = 1;
    await at(0); // the hit: with an attack the value has yet to rise
    expect(rise.current).toBe(0);
    expect(pad.current).toBe(1);
    wall = 51;
    await at(50);
    expect(rise.current).toBeCloseTo(0.5);
    wall = 401;
    await at(400); // still held: the pad rests on its sustain level
    expect(rise.current).toBe(1);
    expect(pad.current).toBe(0.5);
  });

  it('useMidiEnvelope starts over when an option changes, and only then', async () => {
    const { player, at } = await manual();
    const on = vi.spyOn(player, 'on');
    let handle: { readonly current: number } = { current: -1 };
    let setAttack: (attack: number) => void = () => {};
    function Probe() {
      const [attack, set] = useState(0);
      setAttack = set;
      handle = useMidiEnvelope('kick', { attack, velocity: false }); // a new options object on every render
      return null;
    }
    await render(createElement(MidiProvider, { player }, createElement(Probe)));
    const subscriptions = on.mock.calls.length;
    await at(0);
    expect(handle.current).toBe(1);
    await act(async () => setAttack(0));
    expect(on.mock.calls.length).toBe(subscriptions);
    await act(async () => setAttack(100));
    expect(on.mock.calls.length).toBe(subscriptions + 1);
    expect(handle.current).toBe(0);
    await at(1000);
    expect(handle.current).toBe(0); // rising now, not there on the frame of the hit
  });

  it('useMidiBeat calls the latest inline callback on every beat, without resubscribing', async () => {
    const { player, at } = await manual({ bpm: 120 });
    const onBeat = vi.spyOn(player, 'onBeat');
    const seen: string[] = [];
    let bump: () => void = () => {};
    function Probe() {
      const [label, setLabel] = useState('first');
      bump = () => setLabel('second');
      useMidiBeat(({ bar, beat, downbeat }) => seen.push(`${label} ${bar}.${beat}${downbeat ? '!' : ''}`));
      return null;
    }
    await render(createElement(MidiProvider, { player }, createElement(Probe)));
    const subscriptions = onBeat.mock.calls.length;
    await at(0);
    await act(async () => bump());
    await at(500);
    await at(2000); // a slow frame: every beat it passed, in order
    expect(seen).toEqual(['first 1.1!', 'second 1.2', 'second 1.3', 'second 1.4', 'second 2.1!']);
    expect(onBeat.mock.calls.length).toBe(subscriptions);

    await act(async () => root?.unmount());
    root = null;
    await at(2500);
    expect(seen).toHaveLength(5);
  });

  it('useMidiBeat takes a player of its own and stays silent without a tempo', async () => {
    const { player, at } = await manual({ bpm: 60 });
    const { player: free, at: freeAt } = await manual();
    const seen: number[] = [];
    let silent = 0;
    function Probe() {
      useMidiBeat(({ index }) => seen.push(index), { player });
      useMidiBeat(() => silent++, { player: free });
      return null;
    }
    await render(createElement(Probe)); // no provider
    await at(0);
    await at(1000);
    await freeAt(0);
    await freeAt(1000);
    expect(seen).toEqual([0, 1]);
    expect(silent).toBe(0);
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

  it('MidiProvider loads only the source that changed: new MIDI or a new tempo leaves the audio element alone', async () => {
    const made = fakeAudio();
    const other: MidiEventInput[] = [{ time: 250, note: 'snare', duration: 50 }];
    let owned: MidiPlayer | null = null;
    let setProps: (props: Partial<MidiProviderProps>) => void = () => {};
    function Probe() {
      owned = useMidiPlayer();
      return null;
    }
    function App() {
      const [props, set] = useState<Partial<MidiProviderProps>>({ midi: beat, audio: 'one.mp3' });
      setProps = (next) => set((current) => ({ ...current, ...next }));
      return createElement(MidiProvider, { autoUpdate: false, analyser: false, ...props }, createElement(Probe));
    }
    await render(createElement(App));
    await act(async () => {}); // let load() settle
    const player = owned as unknown as MidiPlayer;
    const element = player.element;
    const elements = made.length;
    expect(element).toBe(made[elements - 1]);
    expect(player.timeline?.events[0].time).toBe(0);
    expect(player.tempo).toBeNull();

    await act(async () => setProps({ midi: other }));
    expect(player.timeline?.events[0].time).toBe(250);
    expect(player.element).toBe(element);

    await act(async () => setProps({ bpm: 90 }));
    expect(player.tempo?.bpmAt(0)).toBe(90);
    expect(player.element).toBe(element);

    await act(async () => setProps({ bpm: undefined })); // the tempo the provider set goes with the prop
    expect(player.tempo).toBeNull();
    expect(player.element).toBe(element);
    expect(made).toHaveLength(elements);

    await act(async () => setProps({ audio: 'two.mp3' })); // the audio still follows its own prop
    expect(made).toHaveLength(elements + 1);
    expect(player.element).toBe(made[elements]);
    expect(player.timeline?.events[0].time).toBe(250);
  });

  it('MidiProvider follows a tempo given without any source', async () => {
    const { player } = await manual();
    let setBpm: (bpm: number) => void = () => {};
    function App() {
      const [bpm, set] = useState(90);
      setBpm = set;
      return createElement(MidiProvider, { player, bpm });
    }
    await render(createElement(App));
    await act(async () => {});
    expect(player.tempo?.bpmAt(0)).toBe(90);
    expect(player.getState()).toMatchObject({ status: 'ready', hasMidi: true });
    await act(async () => setBpm(140));
    expect(player.tempo?.bpmAt(0)).toBe(140);
  });

  it('MidiProvider gives a player it owns its tempo without loading anything', async () => {
    let owned: MidiPlayer | null = null;
    let setBpm: (bpm: number) => void = () => {};
    function Probe() {
      owned = useMidiPlayer();
      return null;
    }
    function App() {
      const [bpm, set] = useState(100);
      setBpm = set;
      return createElement(MidiProvider, { autoUpdate: false, bpm }, createElement(Probe));
    }
    await render(createElement(App));
    await act(async () => {});
    const player = owned as unknown as MidiPlayer;
    expect(player.tempo?.bpmAt(0)).toBe(100);
    expect(player.getState().status).toBe('idle'); // nothing was loaded, so nothing is "ready"
    await act(async () => setBpm(80));
    expect(player.tempo?.bpmAt(0)).toBe(80);
  });

  it('MidiProvider keeps the loop region in step with loopStart and loopEnd', async () => {
    const { player } = await manual();
    let setProps: (props: Partial<MidiProviderProps>) => void = () => {};
    function App() {
      const [props, set] = useState<Partial<MidiProviderProps>>({ loop: true, loopStart: 500, loopEnd: 1500 });
      setProps = set;
      return createElement(MidiProvider, { player, ...props });
    }
    await render(createElement(App));
    expect(player.getState()).toMatchObject({ loop: true, loopStart: 500, loopEnd: 1500 });
    await act(async () => setProps({ loop: true, loopStart: 500, loopEnd: 2000 }));
    expect(player.getState()).toMatchObject({ loopStart: 500, loopEnd: 2000 });
    await act(async () => setProps({ loop: true, loopEnd: 1000 })); // the start defaults to 0
    expect(player.getState()).toMatchObject({ loopStart: 0, loopEnd: 1000 });
    await act(async () => setProps({ loop: true })); // the region it set goes with the props
    expect(player.getState()).toMatchObject({ loop: true, loopStart: null, loopEnd: null });
  });

  it('MidiProvider sets the region on a player it owns, and leaves alone a region it did not set', async () => {
    let owned: MidiPlayer | null = null;
    function Probe() {
      owned = useMidiPlayer();
      return null;
    }
    await render(createElement(MidiProvider, { autoUpdate: false, loop: true, loopStart: 250, loopEnd: 750 }, createElement(Probe)));
    expect((owned as unknown as MidiPlayer).getState()).toMatchObject({ loopStart: 250, loopEnd: 750 });
    await act(async () => root?.unmount());

    const { player } = await manual();
    player.setLoopRegion(0, 1000); // by the application, not through props
    let rerender: () => void = () => {};
    function App() {
      const [, set] = useState(0);
      rerender = () => set((n) => n + 1);
      return createElement(MidiProvider, { player, loop: true });
    }
    await render(createElement(App));
    await act(async () => rerender());
    expect(player.getState()).toMatchObject({ loopStart: 0, loopEnd: 1000 });
    await act(async () => root?.unmount());

    // Nor is it cleared when the props that set a region were meant for another player.
    const { player: first } = await manual();
    let swap: () => void = () => {};
    function Swapping() {
      const [swapped, set] = useState(false);
      swap = () => set(true);
      return swapped ? createElement(MidiProvider, { player }) : createElement(MidiProvider, { player: first, loopEnd: 400 });
    }
    await render(createElement(Swapping));
    await act(async () => swap());
    expect(first.getState()).toMatchObject({ loopStart: 0, loopEnd: 400 });
    expect(player.getState()).toMatchObject({ loopStart: 0, loopEnd: 1000 });
  });

  it('MidiProvider says so when `player` goes away or turns up after the first render', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { player } = await manual();
    let setGiven: (given: MidiPlayer | undefined) => void = () => {};
    function Probe() {
      useMidiPlayer();
      return null;
    }
    function App({ first }: { first: MidiPlayer | undefined }) {
      const [given, set] = useState(first);
      setGiven = set;
      return createElement(MidiProvider, { player: given, autoUpdate: false }, createElement(Probe));
    }
    await render(createElement(App, { first: player }));
    await expect(act(async () => setGiven(undefined))).rejects.toThrow(/<MidiProvider> was first rendered with `player` and now has none/);
    await act(async () => root?.unmount());

    await render(createElement(App, { first: undefined }));
    await expect(act(async () => setGiven(player))).rejects.toThrow(/<MidiProvider> was first rendered without `player` and now has one/);
    errors.mockRestore();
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

describe('react-three-fiber frame sync', () => {
  it('updates the player from the frame loop, and leaves a player that never ran its own loop that way', async () => {
    const { requested } = countAnimationFrames();
    const { player, clock } = await manual(); // created with autoUpdate: false
    let kicks = 0;
    player.on('kick', () => kicks++);
    await renderCanvas(createElement(MidiProvider, { player }, createElement(MidiFrameSync)));
    await frame();
    expect(kicks).toBe(1);
    clock.ms = 1000;
    await frame();
    expect(kicks).toBe(2);

    await act(async () => canvasRoot?.unmount());
    canvasRoot = null;
    // Mounting (twice, under StrictMode) and unmounting never started the player's own loop.
    expect(requested).not.toHaveBeenCalled();
  });

  it('hands a player its own loop back on unmount, once the last sync is gone', async () => {
    const { requested, cancelled } = countAnimationFrames();
    const clock = { ms: 0 };
    const player = createMidiPlayer({ clock: () => clock.ms, maxCatchUp: 5000 }); // autoUpdate left on
    await player.load({ midi: beat });
    player.on('kick', () => {});
    expect(requested).toHaveBeenCalledTimes(1); // the player's own loop is running

    let setCount: (count: number) => void = () => {};
    function Syncs() {
      const [count, set] = useState(2);
      setCount = set;
      return [0, 1].slice(2 - count).map((key) => createElement(MidiFrameSync, { key, player }));
    }
    await renderCanvas(createElement(Syncs));
    expect(cancelled).toHaveBeenCalled();
    requested.mockClear();
    let frames = 0;
    const stopCounting = player.onFrame(() => frames++);
    await frame();
    expect(requested).not.toHaveBeenCalled(); // driven from the frame loop only
    expect(frames).toBe(1); // two syncs, but one update per frame

    await act(async () => setCount(1)); // the first of the two goes: the other still drives the player
    expect(requested).not.toHaveBeenCalled();
    await frame();
    expect(frames).toBe(2);
    stopCounting();

    await act(async () => canvasRoot?.unmount());
    canvasRoot = null;
    expect(requested).toHaveBeenCalledTimes(1);
    player.setAutoUpdate(false);
  });

  it('leaves the player on its own loop while the canvas renders on demand, where frames only come when asked for', async () => {
    const animation = queueAnimationFrames();
    const clock = { ms: 0 };
    const player = createMidiPlayer({ clock: () => clock.ms, maxCatchUp: 5000 }); // autoUpdate left on
    await player.load({ midi: beat });
    const seen: Array<number | undefined> = [];
    player.on('noteOn', ({ events }) => seen.push(...events.map((event) => event.note)));
    let frames = 0;
    const stopCounting = player.onFrame(() => frames++);

    const canvas = await renderCanvas(createElement(MidiProvider, { player }, createElement(MidiFrameSync)), 'demand');
    expect(player.autoUpdate).toBe(true);
    // Nothing invalidates the canvas, as in an application that is only playing music.
    for (const ms of [0, 500, 1000]) {
      clock.ms = ms;
      await animation.run();
    }
    expect(seen).toEqual([36, 38, 36]);
    frames = 0;
    await frame(); // a frame the application asked for: the player is not updated a second time from it
    expect(frames).toBe(0);

    await canvas.setFrameloop('always'); // the setting is followed when it changes
    expect(player.autoUpdate).toBe(false);
    await frame();
    expect(frames).toBe(1);
    await canvas.setFrameloop('demand');
    expect(player.autoUpdate).toBe(true);

    stopCounting();
    player.setAutoUpdate(false);
  });

  it('takes over on demand too for as long as an XR session lasts, whose frames are the only ones there are', async () => {
    queueAnimationFrames();
    const player = createMidiPlayer({ clock: () => 0 }); // autoUpdate left on
    await player.load({ midi: beat });
    let frames = 0;
    const stopCounting = player.onFrame(() => frames++);
    const canvas = await renderCanvas(createElement(MidiFrameSync, { player }), 'demand');
    expect(player.autoUpdate).toBe(true);

    await act(async () => canvas.xr.present(true));
    expect(player.autoUpdate).toBe(false);
    await frame({}); // an XR frame
    expect(frames).toBe(1);

    await act(async () => canvas.xr.present(false));
    expect(player.autoUpdate).toBe(true);
    stopCounting();
    player.setAutoUpdate(false);
  });

  it('gives the player its own loop back while the canvas is suspended, and takes over again afterwards', async () => {
    const animation = queueAnimationFrames();
    const clock = { ms: 0 };
    const player = createMidiPlayer({ clock: () => clock.ms }); // autoUpdate left on, and the default maxCatchUp
    await player.load({ midi: [0, 500, 1000, 1500, 2000, 2500].map((time) => ({ time, note: 'kick', duration: 50 })) });
    const seen: number[] = [];
    player.on('noteOn', ({ events }) => seen.push(...events.map((event) => event.time)));

    let release: () => void = () => {};
    let suspend: () => void = () => {};
    function Model() {
      const [pending, set] = useState<Promise<void> | null>(null);
      suspend = () => set(new Promise<void>((resolve) => (release = resolve)));
      if (pending) use(pending); // as useLoader does for a model that is not there yet
      return null;
    }
    // <Canvas> puts one Suspense boundary around everything in it.
    await renderCanvas(createElement(Suspense, { fallback: null }, createElement(MidiFrameSync, { player }), createElement(Model)));
    /** One tick of the browser: its animation frame callbacks, then react-three-fiber's frame. */
    const tick = async (ms: number): Promise<void> => {
      clock.ms = ms;
      await animation.run();
      await frame();
    };
    await tick(0);
    expect(player.autoUpdate).toBe(false);

    await act(async () => suspend());
    expect(player.autoUpdate).toBe(true); // hidden: its `useFrame` is gone, so the player must not wait for it
    await tick(500);
    await tick(1000);
    await tick(1500);
    await act(async () => release());
    expect(player.autoUpdate).toBe(false);
    await tick(2000);
    await tick(2500);
    expect(seen).toEqual([0, 500, 1000, 1500, 2000, 2500]);

    await act(async () => canvasRoot?.unmount());
    canvasRoot = null;
    expect(player.autoUpdate).toBe(true);
    player.setAutoUpdate(false);
  });
});
