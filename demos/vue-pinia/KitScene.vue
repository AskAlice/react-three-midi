<script setup>
import { useLoop } from '@tresjs/core';
import { useMidiEnvelope, useMidiPlayer } from 'react-three-midi/vue';
import { BoxGeometry, Color, Group, Mesh, MeshBasicMaterial } from 'three';
import { onUnmounted, shallowRef } from 'vue';
import { useKitStore } from './stores';

const kit = useKitStore();
const player = useMidiPlayer();

// One envelope per drum: a plain number that jumps on each hit and eases back to zero.
// It is read in the render loop below and never touches Vue's reactivity.
const envelopes = kit.pads.map((pad) => useMidiEnvelope(pad.note, { decay: 320 }));
const blocks = [];
const kitGroup = shallowRef();
// Origin at the base, so a block grows upwards from the floor when it is scaled.
const blockGeometry = new BoxGeometry(2.2, 2.2, 2.2).translate(0, 1.1, 0);

// The ring of spectrum bars is plain three.js, added to the scene as a primitive.
const BARS = 72;
const ring = new Group();
const barGeometry = new BoxGeometry(0.16, 1, 0.16).translate(0, 0.5, 0);
const barMaterial = new MeshBasicMaterial({ color: new Color('#b3246f') });
for (let index = 0; index < BARS; index++) {
  const bar = new Mesh(barGeometry, barMaterial);
  const angle = (index / BARS) * Math.PI * 2;
  bar.position.set(Math.cos(angle) * 13, 0, Math.sin(angle) * 13);
  ring.add(bar);
}
onUnmounted(() => {
  blockGeometry.dispose();
  barGeometry.dispose();
  barMaterial.dispose();
});

const { onBeforeRender } = useLoop();
onBeforeRender(({ delta }) => {
  envelopes.forEach((envelope, index) => {
    const block = blocks[index];
    if (!block) return;
    const hit = envelope.current;
    block.scale.set(1 + hit * 0.2, 1 + hit * 1.8, 1 + hit * 0.2);
    block.material.emissiveIntensity = 0.05 + hit * 0.9;
  });

  const spectrum = player.audio.frequency;
  ring.children.forEach((bar, index) => {
    // Mirror the spectrum so the ring closes without a seam.
    const bin = index < BARS / 2 ? index : BARS - 1 - index;
    const level = spectrum[2 + bin * 4] / 255;
    bar.scale.y = 0.05 + level * level * 4;
  });

  if (kit.spin && kitGroup.value) {
    kitGroup.value.rotation.y += delta * 0.12;
    ring.rotation.y -= delta * 0.05;
  }
});
</script>

<template>
  <TresAmbientLight :intensity="0.5" />
  <TresDirectionalLight :position="[6, 12, 8]" :intensity="1.7" />
  <TresGridHelper :args="[80, 80, '#ff69b4', '#4a1466']" />
  <primitive :object="ring" />
  <TresGroup ref="kitGroup">
    <!-- Colours come straight from the Pinia store: change one in the controls and the block follows. -->
    <TresMesh
      v-for="(pad, index) in kit.pads"
      :key="pad.note"
      :ref="(mesh) => (blocks[index] = mesh)"
      :geometry="blockGeometry"
      :position="[(index - (kit.pads.length - 1) / 2) * 3.4, 0, 0]"
    >
      <TresMeshStandardMaterial :color="pad.color" :emissive="pad.color" :emissive-intensity="0.05" :roughness="0.4" />
    </TresMesh>
  </TresGroup>
</template>
