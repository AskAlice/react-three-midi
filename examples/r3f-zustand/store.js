import { createMidiPlayer } from 'react-three-midi';
import { createMidiStore } from 'react-three-midi/zustand';
import { create, useStore } from 'zustand';
import { DRUMS, song } from '../shared/song';

// One player for the page. It lives outside React, so StrictMode, Suspense and hot reloads
// never restart the music.
export const player = createMidiPlayer(song);

// The player mirrored into a zustand store: playing, time, bar and beat, held notes, seek()...
export const midiStore = createMidiStore(player);
export const useMidi = (selector) => useStore(midiStore, selector);

// The example's own state is an ordinary zustand store that knows nothing about MIDI.
export const useScene = create((set) => ({
  wireframe: true,
  weaver: false,
  stats: false,
  // Whether the camera travels with the walker or stays behind and watches her go.
  cameraKeepsPace: true,
  hits: Object.fromEntries(DRUMS.map((drum) => [drum.note, 0])),
  // What went wrong in the 3D scene (no WebGL, a model that did not load), for the curtain to say.
  failure: null,
  // The element of the open code panel, so that the camera can frame the walker next to it.
  panel: null,
  set,
  countHits: (notes) =>
    set((state) => {
      const hits = { ...state.hits };
      for (const note of notes) hits[note] = (hits[note] ?? 0) + 1;
      return { hits };
    }),
}));

// MIDI events can drive any store directly; no component has to be mounted for this.
const stopCounting = player.on({ note: DRUMS.map((drum) => drum.note) }, ({ events }) => {
  useScene.getState().countHits(events.map((event) => event.note));
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    stopCounting();
    midiStore.dispose();
    player.dispose();
  });
}
