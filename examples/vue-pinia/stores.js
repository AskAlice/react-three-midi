import { defineStore } from 'pinia';
import { createMidiPlayer } from 'react-three-midi';
import { defineMidiStore } from 'react-three-midi/pinia';
import { DRUMS, prefersReducedMotion, song } from '../shared/song';

// One player for the page, created outside any component.
export const player = createMidiPlayer(song);

// The player mirrored into a Pinia store: playing, time, bar, beat, activeNotes, seek()...
export const useMidiStore = defineMidiStore(player);

// The example's own state is an ordinary Pinia store. The scene reads the colours from it, the
// controls write them, MIDI events count hits into it, and the code in the panel may repaint it.
export const useKitStore = defineStore('kit', {
  state: () => ({
    // `color` is what a block and its pad show. `picked` is what the visitor chose: what the
    // block goes back to when the code that painted it is replaced.
    pads: DRUMS.map((drum) => ({ ...drum, picked: drum.color, hits: 0 })),
    // A slow turn of the whole scene: off for a visitor who asked for less motion.
    spin: !prefersReducedMotion(),
  }),
  actions: {
    hit(note) {
      const pad = this.pads.find((candidate) => candidate.note === note);
      if (pad) pad.hits++;
    },
    /** The visitor's choice of colour for a drum. */
    pick(note, color) {
      const pad = this.pads.find((candidate) => candidate.note === note);
      if (pad) pad.color = pad.picked = color;
    },
    /** Every drum back to the colour that was picked for it. */
    restoreColors() {
      for (const pad of this.pads) pad.color = pad.picked;
    },
  },
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => player.dispose());
}
