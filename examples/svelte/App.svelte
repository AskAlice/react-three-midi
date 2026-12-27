<script>
  import { onMount } from 'svelte';
  import { createMidiPlayer } from 'react-three-midi';
  import { midiStore, onMidi, setMidiPlayer } from 'react-three-midi/svelte';
  import { KIT_PANEL, kitStage } from '../shared/kitReactions';
  import { createKitScene, KIT_LABEL } from '../shared/kitScene';
  import { attachLiveCode } from '../shared/livecode';
  import {
    curtainState,
    DRUMS,
    drawWithPlayer,
    drumPad,
    formatBar,
    formatTime,
    reloadSong,
    SEEK_STEP,
    seekText,
    song,
    spaceToggles,
    startMusic,
    toggleMusic,
  } from '../shared/song';

  const player = setMidiPlayer(createMidiPlayer(song));

  // A readable store: $midi.playing, $midi.time, $midi.bar, $midi.beat, $midi.activeNotes...
  const midi = midiStore();

  // Ordinary Svelte state, driven by MIDI events. It stops when this component is destroyed.
  let hits = $state(DRUMS.map(() => 0));
  onMidi({ note: DRUMS.map((drum) => drum.note) }, ({ events }) => {
    for (const event of events) hits[DRUMS.findIndex((drum) => drum.note === event.note)]++;
  });

  // What lies over the scene until the music plays: all of it read from the store.
  let started = $state(false);
  let starting = $state(true);
  let failure = $state(null);
  $effect(() => {
    if ($midi.playing) started = true;
  });
  const curtain = $derived(failure ? 'error' : curtainState($midi, { started, starting }));

  let canvas;
  onMount(() => {
    const stopKeys = spaceToggles(player);
    let scene;
    try {
      scene = createKitScene(canvas);
    } catch (error) {
      // No WebGL: say so, rather than leave an empty page.
      failure = error;
      starting = false;
      return () => {
        stopKeys();
        player.dispose();
      };
    }
    // The page draws, and advances the player right before it does.
    const stopDrawing = drawWithPlayer(player, scene.render);
    // What the notes do to the scene is the code in the panel (../shared/kitReactions.js): it is
    // the only thing that moves the blocks. The panel runs it, and again after every edit.
    const panel = attachLiveCode(player, kitStage(scene), KIT_PANEL);
    // The open panel covers part of the canvas: the scene moves over into what is left.
    scene.avoid(panel.element);
    startMusic(player).then(() => (starting = false));
    return () => {
      panel.dispose();
      stopDrawing();
      scene.dispose();
      stopKeys();
      player.dispose();
    };
  });
</script>

<main>
  <h1 class="visually-hidden">Drum monoliths, with Svelte</h1>
  <!-- The canvas is a picture here, nothing to operate: the linter assumes every canvas is interactive. -->
  <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
  <canvas bind:this={canvas} class="stage" role="img" aria-label={KIT_LABEL}></canvas>
  <a class="back" href="../../">All examples</a>
  <div class="strip">
    <div class="transport">
      <button type="button" class={['key', $midi.playing && 'on']} onclick={() => toggleMusic(player)}>
        {$midi.playing ? 'Pause' : 'Play'}
      </button>
      <span class="clock">{formatTime($midi.time)} / {formatTime($midi.duration)}</span>
      <span class={['beat', $midi.beat === 1 && 'down']} title="Bar and beat">{formatBar($midi.bar, $midi.beat)}</span>
      <input
        class="seek"
        type="range"
        aria-label="Position in the track"
        aria-valuetext={seekText($midi.time, $midi.duration)}
        min="0"
        max={Math.max(1, Math.round($midi.duration))}
        step={SEEK_STEP}
        value={Math.min($midi.time, $midi.duration)}
        oninput={(event) => player.seek(Number(event.currentTarget.value))}
      />
    </div>
    <div class="pads" role="group" aria-label="Drum pads">
      {#each DRUMS as drum, index (drum.note)}
        <!-- drumPad plays the note while the pad is held, by pointer or by key, and keeps aria-pressed. -->
        <button
          type="button"
          class={['pad', $midi.activeNotes.includes(drum.note) && 'lit']}
          style:--pad-color={drum.color}
          aria-label={`${drum.name} pad`}
          {@attach (node) => drumPad(node, player, drum.note)}
        >
          <span class="pad-name">{drum.name}</span>
          <span class="pad-count">{hits[index]}</span>
        </button>
      {/each}
    </div>
  </div>
  {#if curtain === 'error'}
    <div class="curtain" data-state="error" role="alert">
      <p class="curtain-title">{failure ? 'The scene could not be drawn' : 'The track could not be loaded'}</p>
      <p class="curtain-detail">{(failure ?? $midi.error)?.message}</p>
      {#if !failure}
        <button type="button" class="key" onclick={() => reloadSong(player)}>Try again</button>
      {/if}
    </div>
  {:else if curtain === 'loading'}
    <div class="curtain" data-state="loading" role="status"><p>Loading the track</p></div>
  {:else if curtain}
    <div class="curtain" data-state={curtain}>
      <button type="button" class="start" onclick={() => startMusic(player)}>Start the music</button>
      {#if curtain === 'blocked'}
        <p>Your browser plays sound only after a click.</p>
      {/if}
    </div>
  {/if}
</main>
