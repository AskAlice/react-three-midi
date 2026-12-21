import { createMidiPlayer } from 'react-three-midi';
import { createMidiAction, createMidiEnvelope, createMidiStore, MidiProvider } from 'react-three-midi/solid';
import { createEffect, createSignal, For, Match, onCleanup, onMount, Switch } from 'solid-js';
import { createStore } from 'solid-js/store';
import { render } from 'solid-js/web';
import '../shared/demo.css';
import { createKitScene, KIT_COLORS } from '../shared/kitScene';
import { DRUMS, formatTime, song } from '../shared/song';

const player = createMidiPlayer(song);

function Kit() {
  // A Solid store: midi.playing, midi.time, midi.activeNotes... each read tracks only its field.
  const midi = createMidiStore();

  // Ordinary Solid state, driven by MIDI events. Both stop when this component is disposed.
  const [hits, setHits] = createStore(DRUMS.map(() => 0));
  createMidiAction({ note: DRUMS.map((drum) => drum.note) }, ({ events }) => {
    for (const event of events) setHits(DRUMS.findIndex((drum) => drum.note === event.note), (count) => count + 1);
  });

  // One envelope per drum, read in the render loop rather than through reactivity.
  const envelopes = DRUMS.map((drum) => createMidiEnvelope(drum.note, { decay: 320 }));

  const [started, setStarted] = createSignal(false);
  createEffect(() => midi.playing && setStarted(true));

  let canvas;
  onMount(() => {
    const scene = createKitScene(canvas);
    onCleanup(player.onFrame(() => scene.render(envelopes.map((envelope) => envelope.current), player.audio.frequency)));
    onCleanup(() => scene.dispose());
    player.play();
  });

  return (
    <>
      <canvas ref={canvas} class="stage" style={{ width: '100%', height: '100%' }} />
      <a class="back" href="../../">All demos</a>
      <div class="strip">
        <div class="transport">
          <button type="button" class="key" aria-pressed={midi.playing} onClick={() => player.toggle()}>
            {midi.playing ? 'Pause' : 'Play'}
          </button>
          <span class="clock">
            {formatTime(midi.time)} / {formatTime(midi.duration)}
          </span>
          <input
            class="seek"
            type="range"
            aria-label="Position in the track"
            min="0"
            max={Math.max(1, Math.round(midi.duration))}
            step="100"
            value={Math.min(midi.time, midi.duration)}
            onInput={(event) => player.seek(Number(event.currentTarget.value))}
          />
        </div>
        <div class="pads">
          <For each={DRUMS}>
            {(drum, index) => (
              <button
                type="button"
                class="pad"
                classList={{ lit: midi.activeNotes.includes(drum.note) }}
                style={{ '--pad-color': KIT_COLORS[index()] }}
                aria-label={`${drum.name}, played ${hits[index()]} times. Press to play it yourself.`}
                onPointerDown={() => player.trigger({ type: 'noteOn', note: drum.note })}
                onPointerUp={() => player.trigger({ type: 'noteOff', note: drum.note })}
              >
                <span class="pad-name">{drum.name}</span>
                <span class="pad-count">{hits[index()]}</span>
              </button>
            )}
          </For>
        </div>
      </div>
      <Switch>
        <Match when={midi.error}>
          <div class="curtain" role="alert">
            <p>The track could not be loaded. {midi.error.message}</p>
          </div>
        </Match>
        <Match when={!started()}>
          <div class="curtain">
            <button type="button" class="start" onClick={() => player.play()}>
              Start the music
            </button>
            <p>Browsers only play sound after a click.</p>
          </div>
        </Match>
      </Switch>
    </>
  );
}

render(
  () => (
    <MidiProvider player={player}>
      <Kit />
    </MidiProvider>
  ),
  document.getElementById('app'),
);

if (import.meta.hot) import.meta.hot.dispose(() => player.dispose());
