import { createStore } from '@stencil/store';
import { initialSnapshot, mirrorPlayer, type MidiPlayer, type MidiSnapshot } from '../midi';

export type SnapshotStore = ReturnType<typeof createStore<MidiSnapshot>>;

interface Mirror {
  store: SnapshotStore;
  /** Stops feeding the store, or null while nothing feeds it. */
  stop: (() => void) | null;
}

const mirrors = new WeakMap<MidiPlayer, Mirror>();
/** Players whose `<midi-player>` is out of the document. */
const parked = new WeakSet<MidiPlayer>();

function feed(player: MidiPlayer, mirror: Mirror): void {
  const { store } = mirror;
  mirror.stop = mirrorPlayer(player, (patch) => {
    for (const key of Object.keys(patch) as Array<keyof MidiSnapshot>) store.set(key, patch[key] as never);
  });
}

/**
 * One reactive store per player, shared by every component that shows its state: reading
 * `store.state.playing` in `render()` is enough for a component to follow it.
 */
export function playerStore(player: MidiPlayer): SnapshotStore {
  let mirror = mirrors.get(player);
  if (!mirror) {
    mirror = { store: createStore<MidiSnapshot>(initialSnapshot(player)), stop: null };
    mirrors.set(player, mirror);
    if (!parked.has(player)) feed(player, mirror);
  }
  return mirror.store;
}

/**
 * For `<midi-player>` when it leaves the document. Feeding the store listens to every frame,
 * which would keep the player's frame loop, and through it the player, alive for good.
 */
export function parkPlayerStore(player: MidiPlayer): void {
  parked.add(player);
  const mirror = mirrors.get(player);
  mirror?.stop?.();
  if (mirror) mirror.stop = null;
}

/** For `<midi-player>` when it is (back) in the document. */
export function unparkPlayerStore(player: MidiPlayer): void {
  parked.delete(player);
  const mirror = mirrors.get(player);
  if (!mirror || mirror.stop) return;
  const snapshot = initialSnapshot(player);
  for (const key of Object.keys(snapshot) as Array<keyof MidiSnapshot>) mirror.store.set(key, snapshot[key] as never);
  feed(player, mirror);
}
