<script>
  import { onMount } from 'svelte';
  import { createMidiPlayer } from 'react-three-midi';
  import { midiEnvelope, midiStore, onMidi, setMidiPlayer } from 'react-three-midi/svelte';
  import { createKitScene, KIT_COLORS } from '../shared/kitScene';
  import { DRUMS, formatTime, song } from '../shared/song';

  const player = setMidiPlayer(createMidiPlayer(song));

  // A readable store: $midi.playing, $midi.time, $midi.activeNotes...
  const midi = midiStore();

  // Ordinary Svelte state, driven by MIDI events. Both stop when this component is destroyed.
  let hits = $state(DRUMS.map(() => 0));
  onMidi({ note: DRUMS.map((drum) => drum.note) }, ({ events }) => {
    for (const event of events) hits[DRUMS.findIndex((drum) => drum.note === event.note)]++;
  });

  // One envelope per drum, read in the render loop rather than through reactivity.
  const envelopes = DRUMS.map((drum) => midiEnvelope(drum.note, { decay: 320 }));

  let canvas;
  let started = $state(false);
  $effect(() => {
    if ($midi.playing) started = true;
  });

  onMount(() => {
    const scene = createKitScene(canvas);
    const stop = player.onFrame(() => scene.render(envelopes.map((envelope) => envelope.current), player.audio.frequency));
    player.play();
    return () => {
      stop();
      scene.dispose();
      player.dispose();
    };
  });
</script>

<canvas bind:this={canvas} class="stage" style="width: 100%; height: 100%"></canvas>
<a class="back" href="../../">All demos</a>
<div class="strip">
  <div class="transport">
    <button type="button" class="key" aria-pressed={$midi.playing} onclick={() => player.toggle()}>
      {$midi.playing ? 'Pause' : 'Play'}
    </button>
    <span class="clock">{formatTime($midi.time)} / {formatTime($midi.duration)}</span>
    <input
      class="seek"
      type="range"
      aria-label="Position in the track"
      min="0"
      max={Math.max(1, Math.round($midi.duration))}
      step="100"
      value={Math.min($midi.time, $midi.duration)}
      oninput={(event) => player.seek(Number(event.currentTarget.value))}
    />
  </div>
  <div class="pads">
    {#each DRUMS as drum, index (drum.note)}
      <button
        type="button"
        class={['pad', $midi.activeNotes.includes(drum.note) && 'lit']}
        style:--pad-color={KIT_COLORS[index]}
        aria-label={`${drum.name}, played ${hits[index]} times. Press to play it yourself.`}
        onpointerdown={() => player.trigger({ type: 'noteOn', note: drum.note })}
        onpointerup={() => player.trigger({ type: 'noteOff', note: drum.note })}
      >
        <span class="pad-name">{drum.name}</span>
        <span class="pad-count">{hits[index]}</span>
      </button>
    {/each}
  </div>
</div>
{#if $midi.error}
  <div class="curtain" role="alert"><p>The track could not be loaded. {$midi.error.message}</p></div>
{:else if !started}
  <div class="curtain">
    <button type="button" class="start" onclick={() => player.play()}>Start the music</button>
    <p>Browsers only play sound after a click.</p>
  </div>
{/if}
