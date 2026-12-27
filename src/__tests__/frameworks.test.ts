import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import '@angular/compiler';
import { DestroyRef, Injector, NgZone, runInInjectionContext } from '@angular/core';
import { createElement } from 'react';
import { renderToString as renderReact } from 'react-dom/server';
import { createRoot } from 'solid-js';
import { get } from 'svelte/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as angular from '../angular.js';
import { createMidiPlayer, type MidiPlayer, type MidiPlayerOptions } from '../core/player.js';
import type { MidiEventInput } from '../core/types.js';
import * as react from '../react.js';
import * as solid from '../solid.js';
import * as svelte from '../svelte.js';

const beat: MidiEventInput[] = [
  { time: 0, note: 'kick', duration: 50 },
  { time: 500, note: 'snare', duration: 50 },
  { time: 1000, note: 'kick', duration: 50 },
];

async function manual(options: MidiPlayerOptions = {}) {
  const clock = { ms: 0 };
  const player = createMidiPlayer({ clock: () => clock.ms, autoUpdate: false, maxCatchUp: 5000, ...options });
  await player.load({ midi: beat });
  const at = (ms: number): void => {
    clock.ms = ms;
    player.update();
  };
  return { player, at };
}

/** How many listeners of each kind a player holds: what a binding must not leave behind. */
function listeners(player: MidiPlayer): { events: number; beats: number; frames: number; state: number } {
  const inside = player as unknown as Record<'subs' | 'beatListeners' | 'frameListeners' | 'stateListeners', Set<unknown>>;
  return {
    events: inside.subs.size,
    beats: inside.beatListeners.size,
    frames: inside.frameListeners.size,
    state: inside.stateListeners.size,
  };
}
const none = { events: 0, beats: 0, frames: 0, state: 0 };

/**
 * Enough of NgZone to see on which side of it something happens. It is one by class, as the
 * binding asks, but not made by its constructor, which needs zone.js loaded.
 */
function fakeZone() {
  const zone = Object.assign(Object.create(NgZone.prototype) as NgZone, {
    inside: true,
    entered: 0,
    run<T>(work: () => T): T {
      const before = zone.inside;
      zone.inside = true;
      zone.entered++;
      try {
        return work();
      } finally {
        zone.inside = before;
      }
    },
    runOutsideAngular<T>(work: () => T): T {
      const before = zone.inside;
      zone.inside = false;
      try {
        return work();
      } finally {
        zone.inside = before;
      }
    },
  });
  return zone;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

  it('calls back on every beat until stopped', async () => {
    const { player, at } = await manual({ bpm: 120 });
    const seen: string[] = [];
    const stop = svelte.onMidiBeat(({ bar, beat, downbeat }) => seen.push(`${bar}.${beat}${downbeat ? '!' : ''}`), { player });
    at(0);
    at(500);
    at(2000); // a slow frame: every beat it passed, in order
    expect(seen).toEqual(['1.1!', '1.2', '1.3', '1.4', '2.1!']);
    stop();
    at(2500);
    expect(seen).toHaveLength(5);
  });

  it('puts the bar, the beat and the tempo in the snapshot store, one update per beat', async () => {
    const { player, at } = await manual({ bpm: 120 });
    const seen: string[] = [];
    const stop = svelte.midiStore(player, { timeStep: 0 }).subscribe(({ bar, beat, bpm }) => seen.push(`${bar}.${beat} at ${bpm}`));
    expect(seen).toEqual(['1.1 at 120']); // known before anything is played
    at(0);
    at(600);
    at(1100); // the last note is over: all that is left to report is the fourth beat
    seen.length = 0;
    at(1400);
    at(1500);
    at(1600);
    expect(seen).toEqual(['1.4 at 120']);
    player.setLoopRegion(0, 2000);
    expect(get(svelte.midiStore(player))).toMatchObject({ loopStart: 0, loopEnd: 2000 });
    stop();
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

  it('calls back on every beat and keeps the bar and beat in its store, until its root is disposed', async () => {
    const { player, at } = await manual({ bpm: 120 });
    const seen: string[] = [];
    let counted = 0;
    const { dispose, store, stop } = createRoot((dispose) => {
      solid.createMidiBeat(({ bar, beat, downbeat }) => seen.push(`${bar}.${beat}${downbeat ? '!' : ''}`), { player });
      return { dispose, store: solid.createMidiStore(player), stop: solid.createMidiBeat(() => counted++, { player }) };
    });
    expect(store).toMatchObject({ bar: 1, beat: 1, bpm: 120, loopStart: null, loopEnd: null });
    at(0);
    at(500);
    expect(store).toMatchObject({ bar: 1, beat: 2 });
    stop();
    at(2000); // a slow frame: every beat it passed, in order
    expect(seen).toEqual(['1.1!', '1.2', '1.3', '1.4', '2.1!']);
    expect(counted).toBe(2);
    expect(store).toMatchObject({ bar: 2, beat: 1, bpm: 120 });
    player.setLoopRegion(0, 2000);
    expect(store).toMatchObject({ loopStart: 0, loopEnd: 2000 });

    dispose();
    at(2500);
    expect(seen).toHaveLength(5);
    expect(store).toMatchObject({ bar: 2, beat: 1 });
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

  it('calls back on every beat and keeps the bar and beat in its snapshot, until its injector is destroyed', async () => {
    const { player, at } = await manual({ bpm: 120 });
    const injector = Injector.create({ providers: [angular.provideMidiPlayer(player)] });
    const seen: string[] = [];
    let counted = 0;
    const { snapshot, stop } = runInInjectionContext(injector, () => {
      angular.injectMidiBeat(({ bar, beat, downbeat }) => seen.push(`${bar}.${beat}${downbeat ? '!' : ''}`));
      return { snapshot: angular.injectMidiSnapshot(), stop: angular.injectMidiBeat(() => counted++, { player }) };
    });
    expect(snapshot()).toMatchObject({ bar: 1, beat: 1, bpm: 120, loopStart: null, loopEnd: null });
    at(0);
    at(500);
    expect(snapshot()).toMatchObject({ bar: 1, beat: 2 });
    stop();
    at(2000); // a slow frame: every beat it passed, in order
    expect(seen).toEqual(['1.1!', '1.2', '1.3', '1.4', '2.1!']);
    expect(counted).toBe(2);
    expect(snapshot()).toMatchObject({ bar: 2, beat: 1, bpm: 120 });
    player.setLoopRegion(0, 2000);
    expect(snapshot()).toMatchObject({ loopStart: 0, loopEnd: 2000 });

    (injector as unknown as { destroy(): void }).destroy();
    at(2500);
    expect(seen).toHaveLength(5);
    expect(snapshot()).toMatchObject({ bar: 2, beat: 1 });
  });

  it('explains a missing player', () => {
    const injector = Injector.create({ providers: [] });
    expect(() => runInInjectionContext(injector, () => angular.injectMidiPlayer())).toThrow(/provideMidiPlayer/);
  });

  it('leaves nothing subscribed when it is called where inject() does not work', async () => {
    const { player, at } = await manual({ bpm: 120 });
    let called = 0;
    // In ngOnInit or an event handler, say. The player is passed, so only the cleanup has no injector to ask.
    expect(() => angular.injectMidiAction('kick', () => called++, { player })).toThrow(/NG0203/);
    expect(() => angular.injectMidiBeat(() => called++, { player })).toThrow(/NG0203/);
    expect(() => angular.injectMidiEnvelope('kick', { player })).toThrow(/NG0203/);
    expect(() => angular.injectMidiState(player)).toThrow(/NG0203/);
    expect(() => angular.injectMidiSnapshot(player)).toThrow(/NG0203/);
    expect(listeners(player)).toEqual(none);
    at(0);
    expect(called).toBe(0);
  });

  it('with zone.js, starts the frame loop outside the zone and comes back in to call back and to write signals', async () => {
    const zone = fakeZone();
    // zone.js runs an animation frame callback in the zone that asked for it, and the player asks
    // for the next one from inside the one before: where the first request is made decides it all.
    const requestedInside: boolean[] = [];
    vi.stubGlobal('requestAnimationFrame', () => requestedInside.push(zone.inside));
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const starters: Array<[string, () => unknown]> = [
      ['injectMidiAction', () => angular.injectMidiAction('kick', () => {})],
      ['injectMidiBeat', () => angular.injectMidiBeat(() => {})],
      ['injectMidiEnvelope', () => angular.injectMidiEnvelope('kick')],
      ['injectMidiSnapshot', () => angular.injectMidiSnapshot()],
    ];
    for (const [name, start] of starters) {
      const player = createMidiPlayer({ bpm: 120 }); // autoUpdate left on: its loop starts with the first listener
      const injector = Injector.create({ providers: [angular.provideMidiPlayer(player), { provide: NgZone, useValue: zone }] });
      requestedInside.length = 0;
      runInInjectionContext(injector, start); // a constructor: inside the zone
      expect([name, requestedInside]).toEqual([name, [false]]);
      (injector as unknown as { destroy(): void }).destroy();
      expect(listeners(player)).toEqual(none);
    }

    const { player, at } = await manual({ bpm: 120 });
    const injector = Injector.create({ providers: [angular.provideMidiPlayer(player), { provide: NgZone, useValue: zone }] });
    const seen: string[] = [];
    const side = (): string => (zone.inside ? 'inside' : 'outside');
    const { state, snapshot } = runInInjectionContext(injector, () => {
      angular.injectMidiAction('kick', () => seen.push(`kick ${side()}`), { fallback: () => seen.push(`fallback ${side()}`) });
      angular.injectMidiBeat(({ index }) => seen.push(`beat ${index} ${side()}`));
      return { state: angular.injectMidiState(), snapshot: angular.injectMidiSnapshot() };
    });
    zone.inside = false; // from here on, what the frame loop does
    zone.entered = 0;
    at(0);
    expect(seen).toEqual(['kick inside', 'beat 0 inside']);
    expect(snapshot().activeNotes).toEqual([36]);
    at(100); // nothing matched: the fallback is called where the frame is
    expect(seen).toEqual(['kick inside', 'beat 0 inside', 'fallback outside']);
    const entered = zone.entered;
    seen.length = 0;
    at(110); // nothing to call back for and nothing new to show: the zone is left alone
    expect(seen).toEqual(['fallback outside']);
    expect(zone.entered).toBe(entered);
    player.loop = true;
    expect(state().loop).toBe(true);
    expect(zone.entered).toBe(entered + 2); // the state signal and the snapshot signal
    (injector as unknown as { destroy(): void }).destroy();
    expect(listeners(player)).toEqual(none);
  });

  it('with zone.js, keeps the frame loop outside the zone whatever a callback does to the player', async () => {
    const zone = fakeZone();
    const requestedInside: boolean[] = [];
    const frames: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (frame: () => void) => {
      requestedInside.push(zone.inside);
      frames.push(frame);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    /** Runs the frame the player asked for, as zone.js does: in the zone that asked for it. */
    const frame = (): void => {
      const run = frames.shift();
      const inside = requestedInside.shift();
      if (!run) throw new Error('The player asked for no frame.');
      if (inside) zone.run(run);
      else zone.runOutsideAngular(run);
    };

    // Each of these reaches the player's loop from inside a callback, which runs in the zone.
    const meddlers: Array<[string, (player: MidiPlayer, stop: () => void) => void]> = [
      ['its own stop function', (_player, stop) => stop()],
      ['loop', (player) => void (player.loop = true)],
      ['a new subscription', (player) => void player.onFrame(() => {})],
      ['setAutoUpdate', (player) => player.setAutoUpdate(true)],
    ];
    for (const [name, meddle] of meddlers) {
      const clock = { ms: 0 };
      requestedInside.length = 0;
      frames.length = 0;
      // A clock of your own always runs, so this player starts its loop as it is made: outside.
      zone.inside = false;
      const player = createMidiPlayer({ clock: () => clock.ms, maxCatchUp: 5000 });
      await player.load({ midi: beat });
      const injector = Injector.create({ providers: [angular.provideMidiPlayer(player), { provide: NgZone, useValue: zone }] });
      const sides: boolean[] = [];
      zone.inside = true; // a constructor
      runInInjectionContext(injector, () => {
        const stop = angular.injectMidiAction('snare', () => {});
        angular.injectMidiAction('kick', () => {
          sides.push(zone.inside);
          meddle(player, stop);
        });
      });
      zone.inside = false; // from here on, what the browser does
      frame(); // the kick at 0
      clock.ms = 1000;
      frame(); // the kick at 1000
      expect([name, sides]).toEqual([name, [true, true]]);
      expect([name, requestedInside]).toEqual([name, [false]]);
      (injector as unknown as { destroy(): void }).destroy();
      player.dispose();
    }
  });
});

const nodeRequire = createRequire(import.meta.url);
/** A file of an installed package, by its place in the package. */
const packageFile = (name: string, file: string): string =>
  pathToFileURL(join(dirname(nodeRequire.resolve(`${name}/package.json`)), file)).href;

/** Module names, each with the package and the file in it to load in its place. */
type ServerBuilds = Record<string, [name: string, file: string]>;

/**
 * The tests are set up to resolve Svelte and Solid to their browser builds. A server render
 * needs the server builds, in the renderer and in the binding alike: `work` runs with the given
 * modules replaced by those files, and imports the binding itself so that it gets them too.
 */
async function onServerBuilds(builds: ServerBuilds, work: () => Promise<void>): Promise<void> {
  vi.resetModules();
  for (const [module, [name, file]] of Object.entries(builds)) vi.doMock(module, () => import(packageFile(name, file)));
  try {
    await work();
  } finally {
    for (const module of Object.keys(builds)) vi.doUnmock(module);
    vi.resetModules();
  }
}

describe('server rendering', () => {
  it('react: renders without subscribing, loading or asking for a frame', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const { player } = await manual({ bpm: 120 });
    const owned: MidiPlayer[] = [];
    function Hooks(props: { own?: boolean }) {
      const current = react.useMidiPlayer();
      if (props.own) owned.push(current);
      react.useMidiAction('kick', () => {});
      react.useMidiBeat(() => {});
      const envelope = react.useMidiEnvelope('kick');
      const status = react.useMidiState((state) => state.status);
      return createElement('p', null, `${status} ${envelope.current}`);
    }
    const sources = { midi: '/drums.mid', audio: '/song.mp3', bpm: 120, loop: true, loopEnd: 2000 };
    for (let request = 0; request < 3; request++) {
      const html = renderReact(
        createElement(
          'div',
          null,
          createElement(react.MidiProvider, { player }, createElement(Hooks)),
          createElement(react.MidiProvider, sources, createElement(Hooks, { own: true })),
        ),
      );
      expect(html).toBe('<div><p>ready 0</p><p>idle 0</p></div>');
    }
    expect(listeners(player)).toEqual(none);
    // A provider makes its player in the render, one for each request, and no effect ever disposes
    // it on the server: it must not have started anything that would keep it alive.
    expect(owned).toHaveLength(3);
    for (const made of owned) {
      expect(listeners(made)).toEqual(none);
      expect(made.getState()).toMatchObject({ status: 'idle', hasAudio: false, playing: false });
    }
    expect(fetched).not.toHaveBeenCalled();
  });

  it('svelte: a component rendered on the server lets go of the player when the render is done', async () => {
    const { player } = await manual({ bpm: 120 });
    const source = `<script>
      import { onMidi, onMidiBeat, midiEnvelope, midiState, midiStore } from 'react-three-midi/svelte';
      let { player, during } = $props();
      onMidi('kick', () => {}, { player });
      onMidiBeat(() => {}, { player });
      const envelope = midiEnvelope('kick', { player });
      const state = midiState(player);
      const store = midiStore(player);
      during();
    </script>
    <p>{$state.status} {$store.bar}.{$store.beat} {envelope.current}</p>`;
    // Compiled here the way the Svelte plugin does it for a server build, and handed this
    // repository's binding in place of the import.
    const { compile } = nodeRequire('svelte/compiler') as typeof import('svelte/compiler');
    const { js } = compile(source, { generate: 'server', filename: 'Probe.svelte' });
    const body = js.code
      .replace(/import \* as \$ from 'svelte\/internal\/server';/, '')
      .replace(/import (\{[^}]+\}) from 'react-three-midi\/svelte';/, 'const $1 = binding;')
      .replace('export default function', 'return function');
    expect(body).not.toMatch(/^\s*import /m);

    const builds: ServerBuilds = { svelte: ['svelte', 'src/index-server.js'], 'svelte/store': ['svelte', 'src/store/index-server.js'] };
    await onServerBuilds(builds, async () => {
      const binding: typeof svelte = await import('../svelte.js');
      const internal = await import(packageFile('svelte', 'src/internal/server/index.js'));
      const { render }: typeof import('svelte/server') = await import(packageFile('svelte', 'src/server/index.js'));
      const Probe = new Function('$', 'binding', body)(internal, binding);

      const seen: Array<ReturnType<typeof listeners>> = [];
      for (let request = 0; request < 3; request++) {
        const { body: html } = render(Probe, { props: { player, during: () => seen.push(listeners(player)) } });
        expect(html).toContain('<p>ready 1.1 0</p>');
        expect(listeners(player)).toEqual(none);
      }
      // It did subscribe while rendering, each time from nothing.
      expect(seen).toEqual(Array(3).fill({ events: 2, beats: 1, frames: 1, state: 0 }));
    });
  });

  it('solid: what a server render subscribed is cleaned up with its root', async () => {
    const { player } = await manual({ bpm: 120 });
    const builds: ServerBuilds = { 'solid-js': ['solid-js', 'dist/server.js'], 'solid-js/store': ['solid-js', 'store/dist/server.js'] };
    await onServerBuilds(builds, async () => {
      const binding: typeof solid = await import('../solid.js');
      const { renderToString }: typeof import('solid-js/web') = await import(packageFile('solid-js', 'web/dist/server.js'));

      const seen: Array<ReturnType<typeof listeners>> = [];
      for (let request = 0; request < 3; request++) {
        const html = renderToString(() => {
          binding.createMidiAction('kick', () => {}, { player });
          binding.createMidiBeat(() => {}, { player });
          const envelope = binding.createMidiEnvelope('kick', { player });
          const state = binding.createMidiState(player);
          const store = binding.createMidiStore(player);
          seen.push(listeners(player));
          return `${state().status} ${store.bar}.${store.beat} ${envelope.current}`;
        });
        expect(html).toBe('ready 1.1 0');
        await new Promise((resolve) => setTimeout(resolve, 0)); // Solid disposes the root of a render in a timeout
        expect(listeners(player)).toEqual(none);
      }
      // It did subscribe while rendering, each time from nothing.
      expect(seen).toEqual(Array(3).fill({ events: 3, beats: 1, frames: 2, state: 2 }));
    });
  });
});
