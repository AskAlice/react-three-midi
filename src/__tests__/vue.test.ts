import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import { createApp, effectScope, nextTick, ref } from 'vue';
import type { MidiFilter } from '../core/filter.js';
import { createMidiPlayer } from '../core/player.js';
import type { MidiEventInput } from '../core/types.js';
import { defineMidiStore } from '../pinia.js';
import { midiPlugin, useMidiAction, useMidiEnvelope, useMidiPlayer, useMidiState } from '../vue.js';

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
});
