<script setup>
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { formatTime } from '../shared/song';
import { player, useKitStore, useMidiStore } from './stores';

const midi = useMidiStore();
const kit = useKitStore();
const started = ref(false);

// Try to start right away; browsers that insist on a click first leave the button on screen.
onMounted(() => midi.play());
watch(
  () => midi.playing,
  (playing) => {
    if (playing) started.value = true;
  },
  { immediate: true },
);

function onKey(event) {
  if (event.code !== 'Space' || event.target.closest('button, input')) return;
  event.preventDefault();
  midi.toggle();
}
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));

const press = (note) => player.trigger({ type: 'noteOn', note });
const release = (note) => player.isNoteOn(note) && player.trigger({ type: 'noteOff', note });
</script>

<template>
  <a class="back" href="../../">All demos</a>
  <div class="strip">
    <div class="transport">
      <button type="button" class="key" :aria-pressed="midi.playing" @click="midi.toggle()">
        {{ midi.playing ? 'Pause' : 'Play' }}
      </button>
      <span class="clock">{{ formatTime(midi.time) }} / {{ formatTime(midi.duration) }}</span>
      <input
        class="seek"
        type="range"
        aria-label="Position in the track"
        min="0"
        :max="Math.max(1, Math.round(midi.duration))"
        step="100"
        :value="Math.min(midi.time, midi.duration)"
        @input="midi.seek(Number($event.target.value))"
      />
    </div>
    <div class="pads">
      <button
        v-for="pad in kit.pads"
        :key="pad.note"
        type="button"
        class="pad"
        :class="{ lit: midi.activeNotes.includes(pad.note) }"
        :style="{ '--pad-color': pad.color }"
        :aria-label="`${pad.name}, played ${pad.hits} times. Press to play it yourself.`"
        @pointerdown="press(pad.note)"
        @pointerup="release(pad.note)"
        @pointerleave="release(pad.note)"
      >
        <span class="pad-name">{{ pad.name }}</span>
        <span class="pad-count">{{ pad.hits }}</span>
      </button>
    </div>
    <div class="switches">
      <label v-for="pad in kit.pads" :key="pad.note">
        <input v-model="pad.color" type="color" :aria-label="`${pad.name} colour`" />
        {{ pad.name }}
      </label>
      <label><input v-model="kit.spin" type="checkbox" /> Spin</label>
    </div>
  </div>
  <div v-if="midi.error" class="curtain" role="alert">
    <p>The track could not be loaded. {{ midi.error.message }}</p>
  </div>
  <div v-else-if="!started" class="curtain">
    <button type="button" class="start" autofocus @click="midi.play()">Start the music</button>
    <p>Browsers only play sound after a click.</p>
  </div>
</template>
