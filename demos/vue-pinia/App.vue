<script setup>
import { TresCanvas } from '@tresjs/core';
import { useMidiAction } from 'react-three-midi/vue';
import Hud from './Hud.vue';
import KitScene from './KitScene.vue';
import { useKitStore } from './stores';

const kit = useKitStore();

// A MIDI event calling a store action. The subscription ends with this component.
useMidiAction({ note: kit.pads.map((pad) => pad.note) }, ({ events }) => {
  for (const event of events) kit.hit(event.note);
});
</script>

<template>
  <div class="stage">
    <TresCanvas alpha :clear-alpha="0" window-size>
      <TresPerspectiveCamera :position="[0, 10, 24]" :look-at="[0, 2, 0]" />
      <KitScene />
    </TresCanvas>
  </div>
  <Hud />
</template>
