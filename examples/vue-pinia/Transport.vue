<script setup>
// The part of the strip that follows the clock. The store's `time` changes ten times a second,
// and a component re-renders as a whole: kept apart, those ten renders redo these four elements
// and not the pads and switches next to them.
import { formatBar, formatTime, SEEK_STEP, seekText, toggleMusic } from '../shared/song';
import { useMidiStore } from './stores';

const midi = useMidiStore();
</script>

<template>
  <div class="transport">
    <button type="button" class="key" :class="{ on: midi.playing }" @click="toggleMusic(midi.player)">
      {{ midi.playing ? 'Pause' : 'Play' }}
    </button>
    <span class="clock">{{ formatTime(midi.time) }} / {{ formatTime(midi.duration) }}</span>
    <span class="beat" :class="{ down: midi.beat === 1 }" title="Bar and beat">{{ formatBar(midi.bar, midi.beat) }}</span>
    <input
      class="seek"
      type="range"
      aria-label="Position in the track"
      :aria-valuetext="seekText(midi.time, midi.duration)"
      min="0"
      :max="Math.max(1, Math.round(midi.duration))"
      :step="SEEK_STEP"
      :value="Math.min(midi.time, midi.duration)"
      @input="midi.seek(Number($event.target.value))"
    />
  </div>
</template>
