import { createPinia, setActivePinia, storeToRefs } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, createSSRApp, defineComponent, effectScope, h, nextTick, ref, shallowRef } from 'vue';
import { renderToString } from 'vue/server-renderer';
import type { MidiFilter } from '../core/filter.js';
import { createMidiPlayer, type MidiPlayer, type MidiPlayerOptions } from '../core/player.js';
import type { MidiEvent, MidiEventInput } from '../core/types.js';
import { defineMidiStore } from '../pinia.js';
import { midiPlugin, useMidiAction, useMidiBeat, useMidiEnvelope, useMidiPlayer, useMidiState } from '../vue.js';
import { builtIn } from './harness.js';

const beat: MidiEventInput[] = [
  { time: 0, note: 'kick', duration: 50 },
  { time: 500, note: 'snare', duration: 50 },
  { time: 1000, note: 'kick', duration: 50 },
];

afterEach(() => {
  vi.restoreAllMocks();
});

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

describe('vue composables', () => {
  it('subscribe for the lifetime of their effect scope', async () => {
    const { player, at } = await manual();
    const scope = effectScope();
    let kicks = 0;
    const envelope = scope.run(() => {
      useMidiAction('kick', () => kicks++, { player });
      return useMidiEnvelope('kick', { player, velocity: false });
    });
    at(0);
    expect(kicks).toBe(1);
    expect(envelope?.current).toBe(1);
    scope.stop();
    at(1000);
    expect(kicks).toBe(1);
  });

  it('follow a filter ref', async () => {
    const { player, at } = await manual();
    const filter = ref<MidiFilter>('kick');
    const seen: Array<number | undefined> = [];
    const scope = effectScope();
    scope.run(() => useMidiAction(filter, ({ event }) => seen.push(event.note), { player }));
    at(0);
    filter.value = 'snare';
    await nextTick();
    at(500);
    at(1000);
    expect(seen).toEqual([36, 38]);
    scope.stop();
  });

  it('follow a filter ref to another function, which reads the same as the one before', async () => {
    const kick = (event: MidiEvent): boolean => event.type === 'noteOn' && event.note === 36;
    const snare = (event: MidiEvent): boolean => event.type === 'noteOn' && event.note === 38;
    const { player, at } = await manual();
    const predicate = shallowRef<MidiFilter>(kick);
    const object = ref<MidiFilter>({ type: 'noteOn', test: kick });
    const forEnvelope = shallowRef<MidiFilter>(kick);
    const byPredicate: Array<number | undefined> = [];
    const byTest: Array<number | undefined> = [];
    const scope = effectScope();
    const envelope = scope.run(() => {
      useMidiAction(predicate, ({ event }) => byPredicate.push(event.note), { player });
      useMidiAction(object, ({ event }) => byTest.push(event.note), { player });
      return useMidiEnvelope(forEnvelope, { player, velocity: false, decay: 1e9 });
    });
    at(0);
    expect(envelope?.current).toBe(1);
    predicate.value = snare;
    object.value = { type: 'noteOn', test: snare };
    forEnvelope.value = snare;
    await nextTick();
    expect(envelope?.current).toBe(0); // a new filter starts from rest
    at(500);
    expect(envelope?.current).toBe(1);
    forEnvelope.value = kick;
    await nextTick();
    at(1000); // a kick, which only the envelope listens to by now
    expect(byPredicate).toEqual([36, 38]);
    expect(byTest).toEqual([36, 38]);
    expect(envelope?.current).toBe(1);

    const on = vi.spyOn(player, 'on');
    predicate.value = snare; // the function it has already: nothing to do
    await nextTick();
    expect(on).not.toHaveBeenCalled();
    scope.stop();
    expect(listeners(player)).toEqual(none);
  });

  it('follow a filter ref with an envelope, which stays the same object', async () => {
    const { player, at } = await manual();
    const filter = ref<MidiFilter>('snare');
    const scope = effectScope();
    const envelope = scope.run(() => useMidiEnvelope(filter, { player, velocity: false, decay: 1e9 }));
    at(0); // a kick: not what it listens to
    expect(envelope?.current).toBe(0);
    filter.value = 'kick';
    await nextTick();
    at(500); // a snare: no longer what it listens to
    expect(envelope?.current).toBe(0);
    at(1000);
    expect(envelope?.current).toBe(1);

    filter.value = 'snare'; // a new filter starts from rest
    await nextTick();
    expect(envelope?.current).toBe(0);

    const on = vi.spyOn(player, 'on');
    scope.stop();
    filter.value = 'kick';
    await nextTick();
    expect(on).not.toHaveBeenCalled(); // stopped with its scope: the ref is no longer followed
    expect(envelope?.current).toBe(0);
  });

  it('call back on every beat until stopped or their scope ends', async () => {
    const { player, at } = await manual({ bpm: 120 });
    const scope = effectScope();
    const seen: string[] = [];
    let counted = 0;
    const stop = scope.run(() => {
      useMidiBeat(({ bar, beat, downbeat }) => seen.push(`${bar}.${beat}${downbeat ? '!' : ''}`), { player });
      return useMidiBeat(() => counted++, { player });
    });
    at(0);
    at(500);
    stop?.();
    at(2000); // a slow frame: every beat it passed, in order
    expect(seen).toEqual(['1.1!', '1.2', '1.3', '1.4', '2.1!']);
    expect(counted).toBe(2);
    scope.stop();
    at(2500);
    expect(seen).toHaveLength(5);
  });

  it('expose player state as a ref', async () => {
    const { player } = await manual();
    const scope = effectScope();
    const state = scope.run(() => useMidiState(player));
    expect(state?.value.hasMidi).toBe(true);
    player.loop = true;
    expect(state?.value.loop).toBe(true);
    scope.stop();
  });

  it('find the installed player without an injection context, as inside <TresCanvas>', async () => {
    const { player } = await manual();
    createApp({ render: () => null }).use(midiPlugin(player));
    expect(useMidiPlayer()).toBe(player);
  });

  it('leave nothing on the player when a component is rendered on the server, where no scope ever ends', async () => {
    const { player, at } = await manual({ bpm: 120 });
    player.loop = true;
    const useMidiStore = defineMidiStore(player, { id: 'server' });
    let called = 0;
    const Page = defineComponent({
      setup() {
        const state = useMidiState();
        const midi = useMidiStore();
        const filter = ref<MidiFilter>('kick');
        const stops = [useMidiAction('kick', () => called++), useMidiAction(filter, () => called++), useMidiBeat(() => called++)];
        const envelopes = [useMidiEnvelope('kick', { velocity: false }), useMidiEnvelope(filter, { velocity: false })];
        for (const stop of stops) stop(); // what they hand back can still be called
        // What is rendered is the player as it is now.
        return () => h('p', `${state.value.status} ${state.value.loop} ${midi.status} ${midi.bar}.${midi.beat} ${envelopes[0].current}`);
      },
    });
    for (let request = 0; request < 3; request++) {
      const html = await renderToString(createSSRApp(Page).use(createPinia()).use(midiPlugin(player)));
      expect(html).toBe('<p>ready true ready 1.1 0</p>');
    }
    expect(listeners(player)).toEqual(none);
    at(0);
    expect(called).toBe(0);
  });

  it('still subscribe in a component that is mounted, with the plugin installed', async () => {
    // The other half of the server test: the same calls, in an application that is not being
    // rendered to a string. Mounting needs a document, so the setup function is run by hand.
    const { player, at } = await manual({ bpm: 120 });
    const app = createApp({ render: () => null }).use(createPinia()).use(midiPlugin(player));
    const useMidiStore = defineMidiStore(player, { id: 'client' });
    let kicks = 0;
    const scope = effectScope();
    const store = app.runWithContext(() =>
      scope.run(() => {
        useMidiAction('kick', () => kicks++);
        useMidiState();
        return useMidiStore();
      }),
    );
    at(0);
    expect(kicks).toBe(1);
    expect(store?.activeNotes).toEqual([36]);
    expect(listeners(player).state).toBe(2); // useMidiState and the store
    scope.stop();
    store?.$dispose();
    expect(listeners(player)).toEqual(none);
  });
});

describe('defineMidiStore (pinia)', () => {
  it('mirrors player state, held notes and the last note', async () => {
    const { player, at } = await manual();
    setActivePinia(createPinia());
    const store = defineMidiStore(player, { timeStep: 100 })();
    expect(store.status).toBe('ready');
    expect(store.hasMidi).toBe(true);
    expect(store.player).toBe(player); // raw, not a reactive proxy

    at(0);
    expect(store.activeNotes).toEqual([36]);
    expect(store.lastNote?.note).toBe(36);
    at(260);
    expect(store.time).toBe(200);
    expect(store.activeNotes).toEqual([]);

    player.loop = true;
    expect(store.loop).toBe(true);

    store.$dispose();
    at(500);
    expect(store.lastNote?.note).toBe(36);
  });

  it('exposes the bar, the beat, the tempo and the loop region', async () => {
    const { player, at } = await manual({ bpm: 120 });
    setActivePinia(createPinia());
    const store = defineMidiStore(player, { id: 'musical' })();
    expect(store).toMatchObject({ bar: 1, beat: 1, bpm: 120, loopStart: null, loopEnd: null });
    at(0);
    at(500);
    expect(store).toMatchObject({ bar: 1, beat: 2 });
    at(2000);
    expect(store).toMatchObject({ bar: 2, beat: 1, bpm: 120 });

    player.setLoopRegion(500, 1500);
    expect(store).toMatchObject({ loopStart: 500, loopEnd: 1500 });
    player.clearLoopRegion();
    expect(store.loopEnd).toBeNull();
    store.$dispose();
  });

  it('shows the player, not what a server render left in the page, when its state is hydrated', async () => {
    // On the server the same store was made over a player that could not load anything.
    const server = createMidiPlayer({ autoUpdate: false });
    const serverPinia = createPinia();
    defineMidiStore(server)(serverPinia);
    const payload = JSON.stringify(serverPinia.state.value);
    expect(JSON.parse(payload).midi).toMatchObject({ status: 'idle', hasMidi: false, duration: 0 });

    // In the browser the player has loaded by the time the first component asks for the store.
    const { player } = await manual({ bpm: 120 });
    const pinia = createPinia();
    pinia.state.value = JSON.parse(payload); // what Nuxt and the Pinia guide do before the app starts
    const store = defineMidiStore(player)(pinia);
    expect(store).toMatchObject({ status: 'ready', hasMidi: true, duration: 1050, bpm: 120 });
    store.$dispose();
    server.dispose();
  });

  it('keeps `player` on the store and out of storeToRefs, in the types as at run time', async () => {
    const { player } = await manual();
    setActivePinia(createPinia());
    const store = defineMidiStore(player, { id: 'refs' })();
    const refs = storeToRefs(store);
    expect(Object.keys(refs)).not.toContain('player');
    expect(refs.hasMidi.value).toBe(true);
    // @ts-expect-error `player` is not state: read it from the store itself
    expect(refs.player).toBeUndefined();
    expect(store.player).toBe(player);

    // The fields are typed: none of them is `any`.
    const time: number = store.time;
    const toggle: () => Promise<boolean> = store.toggle;
    // @ts-expect-error a number has no such method
    expect(() => store.time.nonsense()).toThrow();
    expect([time, typeof toggle]).toEqual([0, 'function']);
    store.$dispose();
  });

  it('has the transport actions, stop among them', async () => {
    const { player, run } = builtIn();
    await player.load({ midi: beat });
    setActivePinia(createPinia());
    const store = defineMidiStore(player, { id: 'transport' })();
    await store.play();
    run(700);
    expect(store).toMatchObject({ playing: true, time: 700 });

    store.stop();
    expect(store.playing).toBe(false);
    expect(player.time).toBe(0);
    player.update();
    expect(store.time).toBe(0);
    store.$dispose();
  });
});
