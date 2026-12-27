<script setup>
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { curtainState, drumPad, reloadSong, spaceToggles, startMusic } from '../shared/song';
import { useKitStore, useMidiStore } from './stores';
import Transport from './Transport.vue';

const props = defineProps({
  /** Why the scene could not be drawn, if it could not. */
  failure: { type: Object, default: null },
});

const midi = useMidiStore();
const kit = useKitStore();
const { player } = midi;

// What lies over the scene until the music plays: all of it read from the store.
const started = ref(false);
const starting = ref(true);
watch(
  () => midi.playing,
  (playing) => {
    if (playing) started.value = true;
  },
  { immediate: true },
);
const curtain = computed(() => (props.failure ? 'error' : curtainState(midi, { started: started.value, starting: starting.value })));

// A scene that cannot be drawn: the music that started by itself stops, once. It is the
// visitor's to start again, with the strip, which stays in reach under the message.
let halted = false;
watch(
  () => Boolean(props.failure) && midi.playing,
  (playsOn) => {
    if (!playsOn || halted) return;
    halted = true;
    player.pause();
  },
  { immediate: true },
);
const reloadPage = () => window.location.reload();

// `v-drum-pad="note"`: the button plays the note for as long as it is held, by pointer or by key,
// and keeps its own aria-pressed. A directive, so that it comes and goes with the element.
const undo = new WeakMap();
const vDrumPad = {
  mounted: (element, { value: note }) => undo.set(element, drumPad(element, player, note)),
  unmounted: (element) => undo.get(element)?.(),
};

// The open code panel ends where the strip begins, however many rows the strip takes.
const strip = useTemplateRef('strip');
const root = document.documentElement;
const clearance = new ResizeObserver(() => root.style.setProperty('--livecode-bottom', `${strip.value.offsetHeight}px`));

let stopKeys;
onMounted(() => {
  clearance.observe(strip.value);
  stopKeys = spaceToggles(player);
  // Try to start right away. A browser that wants a click first shows up as `blocked` in the store.
  startMusic(player).then(() => (starting.value = false));
});
onUnmounted(() => {
  clearance.disconnect();
  root.style.removeProperty('--livecode-bottom');
  stopKeys?.();
});
</script>

<template>
  <a class="back" href="../../">All examples</a>
  <div ref="strip" class="strip">
    <Transport />
    <div class="tray">
      <div class="pads" role="group" aria-label="Drum pads">
        <button
          v-for="pad in kit.pads"
          :key="pad.note"
          v-drum-pad="pad.note"
          type="button"
          class="pad"
          :class="{ lit: midi.activeNotes.includes(pad.note) }"
          :style="{ '--pad-color': pad.color }"
          :aria-label="`${pad.name} pad`"
        >
          <span class="pad-name">{{ pad.name }}</span>
          <span class="pad-count">{{ pad.hits }}</span>
        </button>
      </div>
      <div class="switches">
        <!-- In the order of the pads: a box paints its drum's block, through the store. -->
        <div class="swatches" role="group" aria-label="Block colours">
          <span aria-hidden="true">Colours</span>
          <input
            v-for="pad in kit.pads"
            :key="pad.note"
            type="color"
            :value="pad.color"
            :aria-label="`${pad.name} colour`"
            :title="`${pad.name} colour`"
            @input="kit.pick(pad.note, $event.target.value)"
          />
        </div>
        <label><input v-model="kit.spin" type="checkbox" /> Spin</label>
      </div>
    </div>
  </div>
  <div v-if="curtain === 'error'" class="curtain" data-state="error" role="alert">
    <p class="curtain-title">{{ failure ? 'The scene could not be drawn' : 'The track could not be loaded' }}</p>
    <p class="curtain-detail">{{ (failure ?? midi.error)?.message }}</p>
    <button v-if="failure" type="button" class="key" @click="reloadPage">Reload the page</button>
    <button v-else type="button" class="key" @click="reloadSong(player)">Try again</button>
  </div>
  <div v-else-if="curtain === 'loading'" class="curtain" data-state="loading" role="status"><p>Loading the track</p></div>
  <div v-else-if="curtain" class="curtain" :data-state="curtain">
    <button type="button" class="start" @click="startMusic(player)">Start the music</button>
    <p v-if="curtain === 'blocked'">Your browser plays sound only after a click.</p>
  </div>
</template>

<style scoped>
.swatches {
  display: flex;
  align-items: center;
  gap: 6px;
}

.swatches input {
  cursor: pointer;
}

@media (max-width: 560px) {
  /* On a phone the tray scrolls sideways, and what scrolls is clipped: room for the focus ring
     of the pads and boxes inside it. */
  .tray {
    margin: -4px;
    padding: 4px;
    scroll-padding-inline: 4px;
  }

  /* The boxes sit right next to the pads they belong to and need no caption. */
  .swatches span {
    display: none;
  }
}
</style>
