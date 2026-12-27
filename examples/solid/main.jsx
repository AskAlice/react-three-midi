import { createMidiPlayer } from 'react-three-midi';
import { createMidiAction, createMidiStore, MidiProvider } from 'react-three-midi/solid';
import { createEffect, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import { createStore } from 'solid-js/store';
import { render } from 'solid-js/web';
import '../shared/demo.css';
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

const player = createMidiPlayer(song);

function Kit() {
  // A Solid store: midi.playing, midi.time, midi.bar, midi.beat, midi.activeNotes... each read
  // tracks only its own field.
  const midi = createMidiStore();

  // Ordinary Solid state, driven by MIDI events. It stops when this component is disposed.
  const [hits, setHits] = createStore(DRUMS.map(() => 0));
  createMidiAction({ note: DRUMS.map((drum) => drum.note) }, ({ events }) => {
    for (const event of events) setHits(DRUMS.findIndex((drum) => drum.note === event.note), (count) => count + 1);
  });

  // What lies over the scene until the music plays: all of it read from the store.
  const [started, setStarted] = createSignal(false);
  const [starting, setStarting] = createSignal(true);
  const [failure, setFailure] = createSignal(null);
  createEffect(() => midi.playing && setStarted(true));
  const curtain = createMemo(() => (failure() ? 'error' : curtainState(midi, { started: started(), starting: starting() })));

  let canvas;
  onMount(() => {
    onCleanup(spaceToggles(player));
    let scene;
    try {
      scene = createKitScene(canvas);
    } catch (error) {
      // No WebGL: say so, rather than leave an empty page.
      setFailure(error);
      setStarting(false);
      return;
    }
    // The page draws, and advances the player right before it does.
    const stopDrawing = drawWithPlayer(player, scene.render);
    // What the notes do to the scene is the code in the panel (../shared/kitReactions.js): it is
    // the only thing that moves the blocks. The panel runs it, and again after every edit.
    const panel = attachLiveCode(player, kitStage(scene), KIT_PANEL);
    // The open panel covers part of the canvas: the scene moves over into what is left.
    scene.avoid(panel.element);
    onCleanup(() => {
      panel.dispose();
      stopDrawing();
      scene.dispose();
    });
    startMusic(player).then(() => setStarting(false));
  });

  return (
    <main>
      <h1 class="visually-hidden">Drum monoliths, with Solid</h1>
      <canvas ref={canvas} class="stage" role="img" aria-label={KIT_LABEL} />
      <a class="back" href="../../">All examples</a>
      <div class="strip">
        <div class="transport">
          <button type="button" class="key" classList={{ on: midi.playing }} onClick={() => toggleMusic(player)}>
            {midi.playing ? 'Pause' : 'Play'}
          </button>
          <span class="clock">
            {formatTime(midi.time)} / {formatTime(midi.duration)}
          </span>
          <span class="beat" classList={{ down: midi.beat === 1 }} title="Bar and beat">
            {formatBar(midi.bar, midi.beat)}
          </span>
          <input
            class="seek"
            type="range"
            aria-label="Position in the track"
            aria-valuetext={seekText(midi.time, midi.duration)}
            min="0"
            max={Math.max(1, Math.round(midi.duration))}
            step={SEEK_STEP}
            value={Math.min(midi.time, midi.duration)}
            onInput={(event) => player.seek(Number(event.currentTarget.value))}
          />
        </div>
        <div class="pads" role="group" aria-label="Drum pads">
          <For each={DRUMS}>
            {(drum, index) => (
              // drumPad plays the note while the pad is held, by pointer or by key, and keeps aria-pressed.
              <button
                type="button"
                class="pad"
                classList={{ lit: midi.activeNotes.includes(drum.note) }}
                style={{ '--pad-color': drum.color }}
                aria-label={`${drum.name} pad`}
                ref={(element) => onCleanup(drumPad(element, player, drum.note))}
              >
                <span class="pad-name">{drum.name}</span>
                <span class="pad-count">{hits[index()]}</span>
              </button>
            )}
          </For>
        </div>
      </div>
      <Switch>
        <Match when={curtain() === 'error'}>
          <div class="curtain" data-state="error" role="alert">
            <p class="curtain-title">{failure() ? 'The scene could not be drawn' : 'The track could not be loaded'}</p>
            <p class="curtain-detail">{(failure() ?? midi.error)?.message}</p>
            <Show when={!failure()}>
              <button type="button" class="key" onClick={() => reloadSong(player)}>
                Try again
              </button>
            </Show>
          </div>
        </Match>
        <Match when={curtain() === 'loading'}>
          <div class="curtain" data-state="loading" role="status">
            <p>Loading the track</p>
          </div>
        </Match>
        <Match when={curtain()}>
          <div class="curtain" data-state={curtain()}>
            <button type="button" class="start" onClick={() => startMusic(player)}>
              Start the music
            </button>
            <Show when={curtain() === 'blocked'}>
              <p>Your browser plays sound only after a click.</p>
            </Show>
          </div>
        </Match>
      </Switch>
    </main>
  );
}

const dispose = render(
  () => (
    <MidiProvider player={player}>
      <Kit />
    </MidiProvider>
  ),
  document.getElementById('app'),
);

// On a hot reload the old page is taken down whole: the panel and the scene with the component, then the player.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    dispose();
    player.dispose();
  });
}
