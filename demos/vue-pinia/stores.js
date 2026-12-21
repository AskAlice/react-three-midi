import { defineStore } from 'pinia';
import { createMidiPlayer } from 'react-three-midi';
import { defineMidiStore } from 'react-three-midi/pinia';
import { DRUMS, song } from '../shared/song';

// One player for the page, created outside any component.
export const player = createMidiPlayer(song);

// The player mirrored into a Pinia store: playing, duration, activeNotes, play() / pause()...
export const useMidiStore = defineMidiStore(player);

const COLORS = ['#ff69b4', '#ffd23f', '#3ee6d0', '#9d7bff'];

// The demo's own state is an ordinary Pinia store. The scene reads colours from it, the
// controls write them, and MIDI events count hits into it.
export const useKitStore = defineStore('kit', {
  state: () => ({
    pads: DRUMS.map((drum, index) => ({ ...drum, color: COLORS[index], hits: 0 })),
    spin: true,
  }),
  actions: {
    hit(note) {
      const pad = this.pads.find((candidate) => candidate.note === note);
      if (pad) pad.hits++;
    },
  },
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => player.dispose());
}
