<script setup>
import { TresCanvas } from '@tresjs/core';
import { useMidiAction } from 'react-three-midi/vue';
import { NoToneMapping } from 'three';
import { onErrorCaptured, shallowRef } from 'vue';
import Hud from './Hud.vue';
import KitScene from './KitScene.vue';
import { useKitStore } from './stores';

const kit = useKitStore();

// A MIDI event calling a store action. The subscription ends with this component.
useMidiAction({ note: kit.pads.map((pad) => pad.note) }, ({ events }) => {
  for (const event of events) kit.hit(event.note);
});

// What the picture shows, for those who cannot see it.
const LABEL =
  'Four coloured blocks on a grid floor, one per drum, each jumping when its drum is hit. ' +
  'Around them a ring of bars follows the sound, and a striped sun on the horizon swells with the beat.';
// Sharp enough on a dense screen, without drawing three times the pixels on a phone.
const PIXEL_RATIO = [1, 1.5];

// A browser without WebGL: the canvas throws while it is being set up (or reports an error, when
// its renderer starts up in its own time). Say so on the page, rather than leave it empty. Once
// the canvas is ready, an error is no longer about that and goes its usual way.
const failure = shallowRef(null);
let ready = false;
const onReady = () => {
  ready = true;
};
const onFailure = (error) => {
  failure.value = error;
};
onErrorCaptured((error) => {
  if (ready) return true;
  onFailure(error);
  // Handled: it is on the page now.
  return false;
});
</script>

<template>
  <main>
    <h1 class="visually-hidden">Drum monoliths, with Vue, TresJS and Pinia</h1>
    <!-- The page's own gradient is the sky, so the canvas is see-through; and the colours are drawn as picked, not tone-mapped. -->
    <TresCanvas
      window-size
      alpha
      :clear-alpha="0"
      :dpr="PIXEL_RATIO"
      :tone-mapping="NoToneMapping"
      role="img"
      :aria-label="LABEL"
      @ready="onReady"
      @error="onFailure"
    >
      <KitScene />
    </TresCanvas>
    <Hud :failure="failure" />
  </main>
</template>
