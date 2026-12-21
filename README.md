# react-three-midi

Drive three.js scenes from MIDI files, live keyboards and the audio they belong to.

A MIDI file says exactly when every drum hit and note happens. This library keeps such a file in
step with a clock (usually the song that is playing) and calls you on the frame each note lands,
so a kick can flash a material, a snare can reshape a landscape, and a held chord can light a pad.

The core has no dependencies and no framework. Thin bindings connect it to React and
react-three-fiber, Vue, Svelte, Solid and Angular, and to zustand and Pinia stores.

[Live demos](https://askalice.github.io/react-three-midi/)

## Demos

```bash
npm install
npm run dev
```

Then open the address Vite prints. Needs Node 20.19 or newer.

| Demo | Stack | Shows |
| --- | --- | --- |
| Night walk (`demos/r3f-zustand`) | React 19, react-three-fiber, drei, zustand | The original scene. Drums recolour the walker and reshape the terrain; the spectrum drives the crystals. Transport, pads and switches read from zustand stores. |
| Drum monoliths (`demos/vue-pinia`) | Vue 3, TresJS, Pinia | One block per drum. Colours live in a Pinia store and every hit is counted into it. |
| Drum monoliths (`demos/svelte`, `demos/solid`, `demos/angular`) | Svelte 5, Solid, Angular 22 | The same blocks in plain three.js, once per framework, each using its own binding for state, events and envelopes. |
| Piano roll (`demos/vanilla`) | No framework | Drop in any MIDI file, with or without its audio, or connect a MIDI keyboard. |

Browsers only start audio after a click, so each demo shows a start button when autoplay is refused.

## Using it

The library lives in `src/`. The demos import it as `react-three-midi` through an alias in
`vite.config.js`, exactly as an app would import the package.

It is not on npm yet. `npm run build:lib` builds it into `lib/` with type declarations,
`npm pack` gives a tarball you can install anywhere, and `npm publish` publishes it. Every framework is an optional peer
dependency, so an app only needs the ones it uses.

| Import | For |
| --- | --- |
| `react-three-midi` | The player, parser, filters and envelopes. No framework. |
| `react-three-midi/react` | React 18+ provider and hooks. Preact works through `preact/compat`. |
| `react-three-midi/r3f` | Frame-loop sync for react-three-fiber |
| `react-three-midi/vue` | Vue 3 plugin and composables |
| `react-three-midi/svelte` | Svelte stores and lifecycle helpers |
| `react-three-midi/solid` | Solid provider and primitives |
| `react-three-midi/angular` | Angular injection functions and signals |
| `react-three-midi/zustand`, `react-three-midi/pinia` | The player mirrored into a store |

### React and react-three-fiber

```jsx
import { Canvas, useFrame } from '@react-three/fiber'
import { useRef } from 'react'
import { MidiProvider, useMidiAction, useMidiEnvelope, useMidiPlayer, useMidiState } from 'react-three-midi/react'
import { MidiFrameSync } from 'react-three-midi/r3f'

function Drum() {
  const mesh = useRef()
  const player = useMidiPlayer()

  // Runs on the frame a kick is played.
  useMidiAction('kick', ({ event }) => {
    mesh.current.material.color.setHSL(Math.random(), 1, 0.5)
  })

  // A number that jumps to 1 on each snare and eases back to 0.
  const snare = useMidiEnvelope('snare', { decay: 250 })
  useFrame(() => {
    mesh.current.scale.setScalar(1 + snare.current * 0.5)
    mesh.current.position.y = player.audio.band(20, 150) * 3 // bass energy, 0 to 1
  })

  return <mesh ref={mesh}><boxGeometry /><meshStandardMaterial /></mesh>
}

function PlayButton() {
  const player = useMidiPlayer()
  const playing = useMidiState((state) => state.playing)
  return <button onClick={() => player.toggle()}>{playing ? 'Pause' : 'Play'}</button>
}

export default function App() {
  return (
    <MidiProvider midi="/drums.mid" audio="/song.mp3">
      <Canvas>
        <MidiFrameSync />
        <Drum />
      </Canvas>
      <PlayButton />
    </MidiProvider>
  )
}
```

`MidiFrameSync` moves the player onto react-three-fiber's frame loop, so callbacks run right before
the frame they affect is drawn. Without it the player uses its own `requestAnimationFrame`, which is
what you want outside a canvas.

Hooks:

| Hook | Purpose |
| --- | --- |
| `useMidiAction(filter, callback, options?)` | Call `callback` on every frame in which a matching event was played. `options.fallback` runs on the other frames. The callback and filter may be written inline. |
| `useMidiEnvelope(filter, { decay, hold, velocity })` | A `{ current }` handle that spikes on each hit and fades. Never re-renders. |
| `useMidiState(selector)` | Player state for UI: `playing`, `blocked`, `duration`, `status`, `error`... |
| `useMidiPlayer()` | The player itself. |

### zustand

Create the player once, outside React, and mirror it into a store.

```js
import { createMidiPlayer } from 'react-three-midi'
import { createMidiStore } from 'react-three-midi/zustand'
import { useStore } from 'zustand'

export const player = createMidiPlayer({ midi: '/drums.mid', audio: '/song.mp3' })
export const midiStore = createMidiStore(player)
export const useMidi = (selector) => useStore(midiStore, selector)
```

```jsx
const playing = useMidi((s) => s.playing)
const kickDown = useMidi((s) => s.activeNotes.includes(36))
const toggle = useMidi((s) => s.toggle)
```

The store holds the player state plus `time` (updated ten times a second by default),
`activeNotes`, `lastNote` and the actions `play`, `pause`, `toggle`, `seek`, `load`. MIDI events can
also drive any other store directly:

```js
player.on('kick', () => useGame.getState().addScore(10))
```

Pass the same player to `<MidiProvider player={player}>` to use the hooks alongside the store.

### Vue and Pinia

```js
// main.js
import { createMidiPlayer } from 'react-three-midi'
import { defineMidiStore } from 'react-three-midi/pinia'
import { midiPlugin } from 'react-three-midi/vue'

export const player = createMidiPlayer({ midi: '/drums.mid', audio: '/song.mp3' })
export const useMidiStore = defineMidiStore(player)

createApp(App).use(createPinia()).use(midiPlugin(player)).mount('#app')
```

```vue
<script setup>
import { useLoop } from '@tresjs/core'
import { useMidiAction, useMidiEnvelope } from 'react-three-midi/vue'

const midi = useMidiStore()            // midi.playing, midi.activeNotes, midi.toggle()
const kick = useMidiEnvelope('kick')   // kick.current, read in the render loop
useMidiAction('snare', () => { flashes.value++ })

useLoop().onBeforeRender(() => { mesh.value.scale.setScalar(1 + kick.current) })
</script>
```

The composables stop when their component unmounts. They work inside `<TresCanvas>` too.

### Svelte

```svelte
<script>
  import { createMidiPlayer } from 'react-three-midi'
  import { midiEnvelope, midiStore, onMidi, setMidiPlayer } from 'react-three-midi/svelte'

  const player = setMidiPlayer(createMidiPlayer({ midi: '/drums.mid', audio: '/song.mp3' }))
  const midi = midiStore()                 // a readable store
  const kick = midiEnvelope('kick')        // kick.current, read in the render loop
  let hits = $state(0)
  onMidi('snare', () => hits++)            // stops when the component is destroyed
</script>

<button onclick={() => player.toggle()}>{$midi.playing ? 'Pause' : 'Play'}</button>
```

Child components call `midiStore()`, `onMidi()` and `midiEnvelope()` without arguments and get the
player from context. `midiState()` is the lighter store with player state only.

### Solid

```jsx
import { createMidiAction, createMidiEnvelope, createMidiStore, MidiProvider } from 'react-three-midi/solid'

function Controls() {
  const midi = createMidiStore()           // midi.playing, midi.time, midi.activeNotes
  const kick = createMidiEnvelope('kick')
  const [hits, setHits] = createSignal(0)
  createMidiAction('snare', () => setHits((n) => n + 1))
  return <button onClick={() => player.toggle()}>{midi.playing ? 'Pause' : 'Play'}</button>
}

render(() => <MidiProvider player={player}><Controls /></MidiProvider>, root)
```

Written for Solid 1.x.

### Angular

```ts
import { injectMidiAction, injectMidiEnvelope, injectMidiSnapshot, provideMidiPlayer } from 'react-three-midi/angular'

bootstrapApplication(App, { providers: [provideMidiPlayer(player)] })

@Component({ template: `<button (click)="player.toggle()">{{ midi().playing ? 'Pause' : 'Play' }}</button>` })
export class Controls {
  player = injectMidiPlayer()
  midi = injectMidiSnapshot()              // a signal: midi().playing, midi().activeNotes
  kick = injectMidiEnvelope('kick')
  hits = signal(0)
  constructor() { injectMidiAction('snare', () => this.hits.update((n) => n + 1)) }
}
```

The functions clean up through `DestroyRef`, so call them where `inject()` works. In an
application that still uses zone.js, create the player outside the zone
(`ngZone.runOutsideAngular`), or its frame loop triggers change detection on every frame.

### Any other store

`mirrorPlayer(player, (patch) => ...)` reports every change of the player's snapshot (state, `time`,
`activeNotes`, `lastNote`) as a patch. The zustand, Pinia, Svelte, Solid and Angular stores are each a
few lines on top of it, and so is one for Redux, MobX, Jotai or nanostores.

### Without a framework

```js
import { createMidiPlayer } from 'react-three-midi'

const player = createMidiPlayer({ midi: '/song.mid', audio: '/song.mp3' })

player.on({ note: ['C2', 'D2'], channel: 9 }, ({ event, events, time }) => { /* ... */ })
player.onFrame(({ time, delta }) => { /* every frame */ })
player.subscribe((state) => { button.textContent = state.playing ? 'Pause' : 'Play' })

button.onclick = () => player.toggle()
```

With three.js's own loop, turn the internal loop off and call `update()` yourself:

```js
const player = createMidiPlayer({ midi, audio, autoUpdate: false })
renderer.setAnimationLoop(() => { player.update(); renderer.render(scene, camera) })
```

## Filters

Everything that takes a filter accepts any of these:

```js
'kick'                                  // a General MIDI drum name, matches its noteOn
36                                      // a note number
'C2'                                    // a pitch name (C4 is middle C)
'noteOff'                               // an event type
{ note: [36, 38], channel: 9 }          // several notes on one channel
{ note: { min: 'C3', max: 'C5' } }      // a range
{ type: ['noteOn', 'noteOff'], track: 2, minVelocity: 64 }
{ controller: 1 }                       // mod wheel
{ meta: 'marker' }                      // markers, lyrics, tempo changes...
(event) => event.velocity > 100         // anything else
```

When `type` is left out it is inferred: `noteOn` if you gave a note, `controlChange` for a
controller, `meta` for a meta name. Unknown names throw immediately, so a typo does not fail
silently. Filters written for the `midifile` package, such as `{ type: 8, subtype: 9, note: 40 }`,
keep working.

Events look the same whatever their source:

```js
{ type: 'noteOn', time: 22068.9, note: 36, velocity: 100, channel: 0, track: 0, duration: 344.8 }
```

`time` and `duration` are in milliseconds. A note-on with velocity 0 is reported as `noteOff`.

## What it reads

| Source | Notes |
| --- | --- |
| Standard MIDI Files | Formats 0, 1 and 2, tempo maps, SMPTE timing, running status, RIFF-wrapped `.rmi`. Pass a URL, `File`, `Blob`, `Response`, `ArrayBuffer` or typed array. |
| Arrays of events | `[{ time: 0, note: 'kick' }, { time: 500, note: 'C4', duration: 250 }]`, for patterns written or generated in code. |
| [`@tonejs/midi`](https://github.com/Tonejs/Midi) | A `Midi` object or its JSON. |
| [`midifile`](https://github.com/nfroidure/midifile) | A `MIDIFile` instance. |
| Live MIDI | `await player.connectInput()` listens to keyboards and pads through Web MIDI. |
| Anything else | `player.trigger({ note: 60, velocity: 90 })` injects an event from a key handler, a WebSocket, a test. |

`createMidiPlayer({ bpm: 174 })` plays a file at a fixed tempo and ignores the tempo inside it,
which is what loops exported without tempo need.

## Clocks

The player follows whichever of these you give it:

- **Audio**: a URL, `File` or an existing `<audio>` / `<video>` element. Events follow `currentTime`,
  so seeking, looping and stalls stay in sync.
- **Nothing**: a built-in clock with `play()`, `pause()`, `seek()`, `loop` and `playbackRate`.
- **Your own**: `clock: () => Tone.getTransport().seconds * 1000` or `() => howl.seek() * 1000`.
  Any function that returns milliseconds.

`offset` shifts the lookup, in milliseconds. Positive values fire events early, which compensates
for output latency or a lead-in in the audio.

## Audio data

`player.audio` gives the spectrum of whatever is playing. It is read once per frame however many
components ask for it.

```js
player.audio.frequency      // Uint8Array, one byte per frequency bin
player.audio.waveform       // Uint8Array, 128 is silence
player.audio.level          // overall loudness, 0 to 1
player.audio.band(20, 150)  // energy between two frequencies, 0 to 1
player.audio.analyser       // the AnalyserNode, for anything else
```

Pass `analyser: false` to leave the audio element untouched, or an `AnalyserNode` of your own if
the audio already runs through a Web Audio graph.

## Scripts

| Command | Does |
| --- | --- |
| `npm run dev` | Demo gallery with hot reload |
| `npm test` | Unit tests for the core and every binding |
| `npm run typecheck` | Type-check the library |
| `npm run build` | Production build of the demos into `dist/` |
| `npm run build:lib` | Build the library into `lib/` |
| `npm run deploy` | Build for GitHub Pages and publish `dist/` |

## Layout

```
src/            the library
  core/         parser, timeline adapters, filters, player, envelopes
  react.ts      provider and hooks
  r3f.ts        frame-loop sync for react-three-fiber
  zustand.ts    createMidiStore
  vue.ts        plugin and composables
  pinia.ts      defineMidiStore
  svelte.ts     stores and lifecycle helpers
  solid.ts      provider and primitives
  angular.ts    injection functions and signals
demos/          the demos and what they share
public/assets/  3D models
```

## Licence

The code is MIT licensed, see [LICENSE](LICENSE). The music and the 3D models are not part of
that grant and keep their own terms, listed below; note that the walker model is licensed for
non-commercial use only.

## Credits

The demo track is "Tesselated" by Vacant Future, included here with permission.

The models are from Sketchfab:

- [Sci-fi Girl v.02 Walkcycle Test](https://sketchfab.com/3d-models/sci-fi-girl-v02-walkcycle-test-07ac452d75cc47969234b224422ea85d) by patrix, CC BY-NC-SA 4.0. Changed here: its 4096 px textures are scaled down to 2048 px.
- [Stylized Crystal](https://sketchfab.com/3d-models/stylized-crystal-0a0c75dab0844e7fa5b299d4af858bec) by LowlyPoly, CC BY 4.0
- ["The Weaver" (V2, Rigged)](https://sketchfab.com/3d-models/the-weaver-v2-rigged-553ea1808c8346e8ac90f04285c63e54) by zetxune, CC BY 4.0

The terrain shader uses the simplex noise from [webgl-noise](https://github.com/stegu/webgl-noise)
by Ian McEwan and Stefan Gustavson, MIT licensed.
