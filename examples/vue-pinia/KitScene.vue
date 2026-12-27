<script setup>
import { useLoop } from '@tresjs/core';
import { useMidiPlayer } from 'react-three-midi/vue';
import { BoxGeometry, EdgesGeometry, GridHelper } from 'three';
import { onBeforeUnmount, onMounted, onUnmounted, shallowRef } from 'vue';
import { attachLiveCode } from '../shared/livecode';
import { FIELD_OF_VIEW, useFraming } from './framing';
import { PANEL } from './reactions';
import { kitStage, outline } from './stage';
import { useKitStore } from './stores';
import { SUN_HEIGHT, sunBands } from './sun';

const kit = useKitStore();
const player = useMidiPlayer();

// ---- What the template below is made of

const BLOCK_SIZE = 2.2;
// Origin at the base, so a block grows upwards from the floor when it is scaled.
const blockGeometry = new BoxGeometry(BLOCK_SIZE, BLOCK_SIZE, BLOCK_SIZE).translate(0, BLOCK_SIZE / 2, 0);
const edgeGeometry = new EdgesGeometry(blockGeometry);
const barGeometry = new BoxGeometry(0.16, 1, 0.16).translate(0, 0.5, 0);
const bands = sunBands();

// Places and sizes are worked out once. An array written in the template is a new one on every
// re-render; TresJS would take that for a change and put the object back there, over whatever
// the code in the panel had done to it.
const BLOCK_PLACES = kit.pads.map((_, index) => [(index - (kit.pads.length - 1) / 2) * 3.4, 0, 0]);
const BARS = 72;
const BAR_PLACES = Array.from({ length: BARS }, (_, index) => {
  const angle = (index / BARS) * Math.PI * 2;
  return [Math.cos(angle) * 13, 0, Math.sin(angle) * 13];
});
const BAR_REST = [1, 0.05, 1];
const LIGHT_PLACE = [6, 12, 8];
// The floor fades out between these two distances beyond the blocks, as seen from the camera.
// The sun stands where it is gone.
const FADE_FROM = 4;
const FADE_TO = 56;
const SUN_PLACE = [0, SUN_HEIGHT, -FADE_TO];
const FOG = ['#1d0040'];

// The floor is plain three.js, added to the scene as a primitive. The canvas is see-through and
// the page's own gradient is the sky, so the floor cannot fade to one fog colour: its lines turn
// transparent with distance instead. One colour for all of them: bright centre lines would cut
// through the blocks.
const floor = new GridHelper(200, 200, '#5a1a7a', '#5a1a7a');
floor.material.transparent = true;
floor.material.onBeforeCompile = (shader) => {
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <fog_fragment>',
    'gl_FragColor.a *= 1.0 - smoothstep( fogNear, fogFar, vFogDepth );',
  );
};

// ---- Template refs: the objects themselves, for the frame loop and for the code panel

const blocks = [];
const bars = [];
const sun = shallowRef();
const camera = shallowRef();
const kitGroup = shallowRef();
const ring = shallowRef();

const { distance, avoid } = useFraming(camera);

// ---- The frame

// TresJS draws the scene, so the player is advanced from its loop rather than from a loop of its
// own: the notes and beats of a frame, and every onFrame callback, have then run by the time the
// picture is made, and a reaction never shows a frame late.
player.setAutoUpdate(false);
const { onBeforeRender } = useLoop();
let turned = 0;
onBeforeRender(({ delta }) => {
  player.update();
  // The one thing the page itself moves, switched from the Pinia store: the ring turns slowly,
  // and the row of blocks sways with it. It does not turn all the way: seen end on, the first
  // block would hide the other three.
  if (kit.spin && kitGroup.value && ring.value) {
    turned += delta;
    kitGroup.value.rotation.y = Math.sin(turned * 0.25) * 0.5;
    ring.value.rotation.y -= delta * 0.05;
  }
});

// ---- What the music does

// Nothing above makes a block jump. That is the code in the panel (reactions.js), which gets the
// objects behind the template refs and moves them from the player's callbacks. It can only be
// started once the refs are filled, and it goes before they are emptied again.
let panel;
onMounted(() => {
  panel = attachLiveCode(player, kitStage({ blocks, bars, sun, kit }), PANEL);
  // The open panel covers part of the canvas: the picture moves over into what is left.
  avoid(panel.element);
});
onBeforeUnmount(() => panel?.dispose());

onUnmounted(() => {
  player.setAutoUpdate(true);
  blockGeometry.dispose();
  edgeGeometry.dispose();
  barGeometry.dispose();
  for (const band of bands) band.geometry.dispose();
  floor.geometry.dispose();
  floor.material.dispose();
});
</script>

<template>
  <TresPerspectiveCamera ref="camera" :fov="FIELD_OF_VIEW" :near="0.1" :far="300" />
  <!-- Distance dims the bars at the back of the ring, from where the floor starts to fade. -->
  <TresFog :args="FOG" :near="distance + FADE_FROM" :far="distance + FADE_TO" />
  <TresAmbientLight :intensity="0.5" />
  <TresDirectionalLight :position="LIGHT_PLACE" :intensity="1.7" />
  <primitive :object="floor" />

  <TresGroup ref="kitGroup">
    <!-- Colours come straight from the Pinia store: change one in the controls and the block follows. -->
    <TresMesh
      v-for="(pad, index) in kit.pads"
      :key="pad.note"
      :ref="(mesh) => (blocks[index] = mesh)"
      :geometry="blockGeometry"
      :position="BLOCK_PLACES[index]"
    >
      <TresMeshStandardMaterial :color="pad.color" :emissive="pad.color" :emissive-intensity="0.05" :roughness="0.4" />
      <!-- A lighter outline: `outline()` is in stage.js, which also puts it back after the code has painted it. -->
      <TresLineSegments :geometry="edgeGeometry">
        <TresLineBasicMaterial :color="outline(pad.color)" />
      </TresLineSegments>
    </TresMesh>
  </TresGroup>

  <!-- The ring: a material for each bar, so that the code can colour one without colouring them all. -->
  <TresGroup ref="ring">
    <TresMesh
      v-for="(place, index) in BAR_PLACES"
      :key="index"
      :ref="(mesh) => (bars[index] = mesh)"
      :geometry="barGeometry"
      :position="place"
      :scale="BAR_REST"
    >
      <TresMeshBasicMaterial color="#c92a80" />
    </TresMesh>
  </TresGroup>

  <TresGroup ref="sun" :position="SUN_PLACE">
    <TresMesh v-for="band in bands" :key="band.color" :geometry="band.geometry">
      <TresMeshBasicMaterial :color="band.color" :fog="false" :transparent="true" :opacity="0.9" />
    </TresMesh>
  </TresGroup>
</template>
