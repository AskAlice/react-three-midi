# react-three-midi

Drive three.js scenes from MIDI files, live keyboards and the audio they belong to.

A MIDI file says exactly when every drum hit and note happens. This library keeps such a file in
step with a clock (usually the song that is playing) and calls you on the frame each note lands,
so a kick can flash a material, a snare can reshape a landscape, and a held chord can light a pad.

The core has no dependencies and no framework. Thin bindings connect it to React and
react-three-fiber, Vue, Svelte, Solid and Angular, and to zustand and Pinia stores.

There is a second implementation, [`@askalice/midi-library`](stencil/README.md), in `stencil/`:
the same player as a library of web components built with Stencil, with the MIDI processing written
in Rust and compiled to WebAssembly. The two are independent packages; only their examples share
anything (the song, its drum part and the models).

[Live examples](https://askalice.github.io/react-three-midi/)

## Install

```bash
npm install react-three-midi
```

The package holds the built library, as ES modules, and its type declarations. It has no
dependencies. The core needs nothing else. A binding needs its framework, which an app that uses
the binding has already: the frameworks are optional peer dependencies, so npm installs none of
them for you and does not ask for the ones you leave out.

| Import | For | Needs in your app |
| --- | --- | --- |
| `react-three-midi` | The player, parser, filters and envelopes. No framework. | Nothing |
| `react-three-midi/react` | React provider and hooks. Preact works through `preact/compat`. | `react` 18 or newer |
| `react-three-midi/r3f` | Frame-loop sync for react-three-fiber | `react` 18 or newer and `@react-three/fiber` 8 or newer |
| `react-three-midi/zustand` | The player mirrored into a zustand store | `zustand` 4 or newer |
| `react-three-midi/vue` | Vue plugin and composables | `vue` 3.3 or newer |
| `react-three-midi/pinia` | The player mirrored into a Pinia store | `vue` 3.3 or newer and `pinia` 2 or newer |
| `react-three-midi/svelte` | Svelte stores and lifecycle helpers | `svelte` 4 or newer |
| `react-three-midi/solid` | Solid provider and primitives | `solid-js` 1.7 or a later 1.x |
| `react-three-midi/angular` | Angular injection functions and signals | `@angular/core` 17 or newer |

To build the package from source instead, clone the repository and pack it. [Scripts](#scripts)
says which Node version that needs.

```bash
npm install
npm pack                                   # builds lib/ and writes a .tgz that npm install accepts
```

## Using it

One section per binding follows. They all hand you the same player; what it can do is described
from [Filters](#filters) on.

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
what you want outside a canvas. With `<Canvas frameloop="demand">` it stands aside, because frames
then only come when someone asks for one: the player stays on its own loop, and a callback that
changes the picture calls `invalidate()`. In an XR session it takes over whatever the setting.
While something in the canvas is suspended, the player runs on its own loop until the canvas is
back.

Hooks:

| Hook | Purpose |
| --- | --- |
| `useMidiAction(filter, callback, options?)` | Call `callback` on every frame in which a matching event was played. `options.fallback` runs on the other frames. The callback and filter may be written inline, including a `test` function that closes over state. |
| `useMidiBeat(callback, options?)` | Call `callback` on every beat, with its bar and its place in it (see [Bars and beats](#bars-and-beats)). The callback may be written inline. |
| `useMidiEnvelope(filter, options?)` | A `{ current }` handle that spikes on each hit and fades. Takes every [envelope option](#envelopes). Never re-renders. |
| `useMidiState(selector, player?)` | Player state for UI: `playing`, `blocked`, `duration`, `status`, `error`, `loopStart`... |
| `useMidiPlayer(player?)` | The player itself. |

Each hook can follow another player than the provider's. `useMidiAction`, `useMidiBeat` and
`useMidiEnvelope` take it as `options.player`; `useMidiState(selector, player)` and
`useMidiPlayer(player)` take it as an argument.

`<MidiProvider>` takes the options of `createMidiPlayer` as props. These are followed after the
first render too: `midi`, `audio` and `bpm` (only what changed is loaded again, so a new `midi`
leaves the audio playing), `offset`, `loop`, `loopStart` / `loopEnd` and `playbackRate`.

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
`activeNotes`, `lastNote`, `bar`, `beat` and `bpm`, and the actions `play`, `pause`, `toggle`,
`stop`, `seek`, `load`. MIDI events can also drive any other store directly:

```js
player.on('kick', () => useGame.getState().addScore(10))
```

Pass the same player to `<MidiProvider player={player}>` to use the hooks alongside the store.
Pass `player` on every render or on none: `<MidiProvider>` throws if the prop goes away or turns up
after the first render. To switch, give the provider a new `key`.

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
`useMidiBeat(({ bar, beat }) => ...)` is the one for beats. The Pinia store holds the same fields
and actions as the zustand one; its type is `MidiStore`.

Pass a ref as the filter to change it later; a new predicate or a new `test` function counts as a
change. In a server render the composables and the store subscribe to nothing and show the player
as it is at that moment, and in the browser the store takes its values from the player, not from
the state the server put in the page. `midi.player` is the player itself; it is not state, so
`storeToRefs(midi)` does not return it. A store that is first used outside a component on the
server, in a route guard or a plugin, still follows the player: call `store.$dispose()` when the
request is done.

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
player from context. `midiState()` is the lighter store with player state only, and
`onMidiBeat(({ bar, beat }) => ...)` runs on every beat.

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

`createMidiBeat(({ bar, beat }) => ...)` runs on every beat. Written for Solid 1.x.

### Angular

```ts
import { injectMidiAction, injectMidiEnvelope, injectMidiPlayer, injectMidiSnapshot, provideMidiPlayer } from 'react-three-midi/angular'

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

`injectMidiBeat(({ bar, beat }) => ...)` runs on every beat. The functions clean up through
`DestroyRef`, so call them where `inject()` works.

In an application that still uses zone.js these functions keep the player's frame loop out of the
Angular zone: they subscribe outside it and come back in only to call your callback or to write
their signal, so change detection runs once for a frame in which something happened and not at all
for the others. `fallback`, which is called on all those other frames, stays outside the zone. A
frame loop runs in the zone it was started in, and it starts with the first subscription or with
playback, whichever comes first. So wrap in `ngZone.runOutsideAngular` what your own code does
inside the zone to start it: `player.on()`, `player.onBeat()`, `player.onFrame()`, and
`player.play()` or `player.toggle()` when they can be called before `injectMidiAction`,
`injectMidiBeat`, `injectMidiEnvelope` or `injectMidiSnapshot` has run. A loop that has stopped,
with nothing subscribed and nothing playing, is started again by the next of those calls, in the
zone that call is made in. Or run the loop yourself:
create the player with `autoUpdate: false` and call `player.update()` from a
`requestAnimationFrame` loop started inside `runOutsideAngular`.

### Any other store

`mirrorPlayer(player, (patch) => ...)` reports every change of the player's snapshot (state, `time`,
`activeNotes`, `lastNote`, `bar`, `beat`, `bpm`) as a patch, and `initialSnapshot(player)` is what
such a store starts from. The zustand, Pinia, Svelte, Solid and Angular stores are each a few lines
on top of the two, and so is one for Redux, MobX, Jotai or nanostores.

`bar`, `beat` and `bpm` say where the music is. They arrive together in one patch, once a beat, and
are 0, 0 and `null` while no tempo is known. The state part includes the loop region, as
`loopStart` and `loopEnd`.

### Without a framework

```js
import { createMidiPlayer } from 'react-three-midi'

const player = createMidiPlayer({ midi: '/song.mid', audio: '/song.mp3' })

player.on({ note: ['C2', 'D2'], channel: 9 }, ({ event, events, time }) => { /* ... */ })
player.onBeat(({ bar, beat, downbeat }) => { /* every beat */ })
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
{ note: 'kick', test: (event) => event.velocity > 100 }   // any object, narrowed by a function
(event) => event.velocity > 100         // anything else
```

When `type` is left out it is inferred: `noteOn` if you gave a note, `controlChange` for a
controller, `meta` for a meta name. Unknown names throw a `TypeError` immediately, so a typo does
not fail silently: a drum or a pitch that does not exist, an event type, a meta name. A filter
function, or a `test`, that throws is logged and counts as no match for that event. Filters
written for the `midifile` package, such as `{ type: 8, subtype: 9, note: 40 }`, keep working.

Events look the same whatever their source:

```js
{ type: 'noteOn', time: 22068.9, note: 36, velocity: 100, channel: 0, track: 0, duration: 344.8 }
```

`time` and `duration` are in milliseconds. A note-on with velocity 0 in a MIDI file is reported as `noteOff`.

## Envelopes

An envelope is a number that jumps up when a matching note is played and eases back to 0, ready to
multiply into a scale, an emissive intensity or a shader uniform. `useMidiEnvelope`, `midiEnvelope`,
`createMidiEnvelope` and `injectMidiEnvelope` are this function with the cleanup done, and take the
same options.

```js
import { createEnvelope } from 'react-three-midi'

const kick = createEnvelope(player, 'kick', { decay: 250 })
const keys = createEnvelope(player, { note: { min: 'C3', max: 'C5' } }, { hold: true, attack: 80, sustain: 0.6 })

player.onFrame(() => {
  mesh.scale.setScalar(1 + kick.current * 0.5)
  mesh.material.emissiveIntensity = keys.current
})

kick.dispose()                          // stops following the player
```

| Option | Default | |
| --- | --- | --- |
| `attack` | `0` | Milliseconds to rise to the peak. At 0 the peak is reached on the frame of the hit. |
| `decay` | `300` | Milliseconds to fall from the peak to 0, or to the sustain level while a note is held. |
| `hold` | `false` | Stay up while a matching note is held, and fall once it is released. |
| `sustain` | `1` | With `hold`: the level kept while held, as a fraction of the peak. |
| `velocity` | `true` | Scale the peak by the note's velocity. With `false` every hit peaks at 1. |

A softer hit while the value is still high does not pull it down. A note-off is never a hit,
whatever velocity it carries, so an envelope whose filter matches note-offs alone stays at 0. A
held envelope lets go when its notes do, also when a seek or a loop ends them without a note-off.
With several notes held, releasing the loudest lets it fall to the level of the loudest still down.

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
for output latency or a lead-in in the audio. It can be changed while the music plays. After
lowering it nothing is played twice and held notes stay held: the player waits until the music is
back where it was. After raising it, the next frame plays what was passed over. A change of more
than `maxCatchUp` (500 ms unless you set it) is a jump, like a seek.

When the audio cannot be loaded, or breaks off while it plays, the player state says so: `status`
is `'error'`, `error` holds the reason and `playing` is false. `play()` and `toggle()` then reject
with that error (`Could not load audio: ...`). That is different from a browser that refuses to
start sound without a click: then they resolve to `false` and `blocked` is true.

### Looping a part

`loop` starts the piece over when it ends. With a loop region it goes round between two times
instead:

```js
player.loop = true
player.setLoopRegion(8000, 12000)       // milliseconds
player.clearLoopRegion()                // the whole piece again
```

`setLoopRegion` throws a `RangeError` unless `0 <= start < end`. The options `loopStart` and
`loopEnd` of `createMidiPlayer` set the same region: `loopStart` is 0 when left out, and without
`loopEnd` there is none. The region only matters while `loop` is on. The player state has it as
`loopStart` and `loopEnd`, both `null` without one.

- A note that ends exactly on the end of the region ends there. A note that starts there belongs
  to the next lap.
- The end may lie beyond the last note. Without audio the clock runs on to it, so a pattern whose
  last note ends early still loops on the bar.
- With audio the player moves the element back itself, on the frame that passes the end of the
  region; the element's own `loop` is only used for the whole piece. With `autoUpdate: false`
  that frame is your `update()` call.
- Seeking outside the region is allowed. From before it, playback runs into it. From beyond it,
  playback runs to the end of the piece and goes on from the start of the region.
- A clock function of your own cannot be moved, so the region is ignored for it.

## Bars and beats

When the tempo is known, the player counts bars and beats.

```js
player.onBeat(({ bar, beat, downbeat }) => {
  light.intensity = downbeat ? 3 : 1.5
})

player.getMusicalTime()                 // { bar: 17, beat: 3, beatPhase: 0.42, barPhase: 0.605, quarters: 66.42,
                                        //   bpm: 174, timeSignature: [4, 4] }, or null
player.timeAt(17)                       // the millisecond at which bar 17 starts, or null
player.timeAt(17, 3)                    // and its third beat

player.setLoopRegion(player.timeAt(17), player.timeAt(19))   // loop bars 17 and 18
```

Bars and beats count from 1. A beat is the unit of the time signature, so an eighth note in 6/8.
Without time signature events it is 4/4, and a new signature starts a new bar where it falls. A
signature with a denominator above 128 is ignored, and such an event from a file has no
`timeSignature` field.

`onBeat` calls back with `{ index, bar, beat, downbeat, time, bpm, timeSignature }`: `index` counts
the beats from 0 and `time` is where the beat falls, in milliseconds. Beats are found like notes,
at `time + offset`: every beat that playback passes is reported, in order, those a seek or a long
stall jumps over are skipped, and nothing is reported while paused. Within a frame the `on`
callbacks run first, then `onBeat`, then `onFrame`. It returns the unsubscribe function.

Beats are not looked for beyond the end of the piece, whatever the `offset`. While looping, the
beat that falls on the end is the first beat of the next lap. A player with a `bpm` and nothing
loaded has no end and counts on. One frame reports at most a thousand beats: a tempo too fast for
that is not counted beat by beat, the count skips to where the music is.

`getMusicalTime(ms)` answers for any time; without an argument it is where notes are being played.
`beatPhase` and `barPhase` run from 0 to 1 through the beat and the bar. `player.tempo` is the
whole tempo map, with `at(ms)`, `timeOf(bar, beat?)`, `beatIndexAt(ms)`, `beatAt(index)`,
`quartersAt(ms)`, `timeAtQuarters(quarters)` and `bpmAt(ms)`. `createTempoMap(timeline, bpm?)`
makes one without a player, for a timeline from `loadMidi()` or `parseMidi()`.

Where the tempo comes from:

| Loaded | Tempo |
| --- | --- |
| A Standard MIDI File | Its ticks, which is exact: with tempo changes in the file, and with a fixed `bpm`. A file without a tempo event is at 120, as the format says. Files timed in SMPTE frames have no tempo. |
| An array of events | Tempo events in it, such as `{ time: 0, type: 'meta', meta: 'setTempo', bpm: 96 }`. |
| A `@tonejs/midi` object | The first tempo in its header. |
| Anything without one of these, or audio alone | The `bpm` option: `createMidiPlayer({ audio: '/song.mp3', bpm: 174 })`. |

When none of these gives a tempo it is unknown: `player.tempo`, `getMusicalTime()` and `timeAt()`
are `null`, `onBeat` never calls, and the stores show `bar` 0, `beat` 0 and `bpm` `null`.

## Looking ahead

```js
// The notes of the next two seconds, for a piano roll.
const notes = player.eventsBetween(player.time, player.time + 2000, 'noteOn')

// A block that ducks in the 200 ms before each kick.
player.onFrame(() => {
  const next = player.upcoming(200, 'kick')[0]          // { event, delay } or undefined
  block.scale.y = next ? 0.6 + 0.4 * (next.delay / 200) : 1
})
```

`eventsBetween(from, to, filter?)` returns the events of the timeline with `from <= time < to`, in
order. It finds its start by binary search, so asking every frame is fine.

`upcoming(windowMs, filter?)` returns what is about to be played, nearest first: the events not yet
reached and at most `windowMs` ahead, each with its `delay`, the milliseconds of timeline until it
is played. It is measured from `time + offset` and starts where the scheduler is, so an event is
never both upcoming and already delivered to `on`. While looping, the window carries on from the
start of the loop, for as many laps as fit. Without `loop`, on the built-in clock, no `delay`
reaches beyond the end of the piece: what an offset would push past it is played as the piece
ends. Events from live input never appear.

Both return an empty array when no MIDI is loaded. Their filters are compiled once and remembered.
An object filter is recognised by identity, so keep it in a constant instead of writing it out in
the call.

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

## Scopes

`player.scope()` gives a view of the player that remembers what was subscribed through it, so a
component, a plugin, or code that is run again and again can remove all of it in one call.

```js
const scope = player.scope({ onError: (error) => showError(error) })

scope.on('kick', () => flash())
scope.onBeat(({ downbeat }) => pulse(downbeat))
const snare = scope.envelope('snare', { decay: 250 })   // createEnvelope, disposed with the scope
scope.add(() => scene.remove(mesh))                      // anything else to undo
scope.offset = 20                                        // the rest is the player's own

scope.dispose()                                          // removes all of it; the player plays on
```

`on`, `onFrame`, `onBeat`, `subscribe` and `connectInput` are tracked and undone in reverse order.
Everything else reads and writes straight through to the player (`scope.play()`, `scope.loop`,
`scope.audio`), and `scope.player` is the player itself. With `onError`, whatever a callback
registered through the scope throws goes there and the rest of the frame carries on. So does what
a filter function or a filter's `test` throws, which counts as no match. Without `onError`, errors
are logged as usual. `scope.scope()` makes a scope of its own that is disposed with this
one. After `dispose()` the scope subscribes nothing more, and `scope.disposed` is true.

## Examples

The [`examples/`](examples) folder holds one small app per framework. Each imports the library by
its package name, `react-three-midi` (an alias in `vite.config.js` points that at `src/`), so their
code is what an app that installed the package would write. Nothing in the library depends on them.

```bash
npm install
npm run dev
```

Then open the address Vite prints. For the Node version this needs, see [Scripts](#scripts).

| Example | Stack | Shows |
| --- | --- | --- |
| Night walk (`examples/r3f-zustand`) | React 19, react-three-fiber, drei, zustand | The original scene. Drums recolour the walker and reshape the terrain; the spectrum drives the crystals. Transport, pads and switches read from zustand stores. |
| Monoliths in Vue (`examples/vue-pinia`) | Vue 3, TresJS, Pinia | One block per drum, under a striped sun that swells on the beat. Colours live in a Pinia store and every hit is counted into it. |
| Monoliths in Svelte, Solid and Angular (`examples/svelte`, `examples/solid`, `examples/angular`) | Svelte 5, Solid, Angular 22 | The same blocks in plain three.js, once per framework, each using its own binding for state and events. |
| Piano roll (`examples/vanilla`) | No framework | Bars, beats and notes move past a playhead. Drop in any MIDI file, with or without its audio, or connect a MIDI keyboard. |
| Web components (`stencil/examples`) | Stencil, Rust, WebAssembly | The night walk, the monoliths and the piano roll again, on the custom elements of the second library. It has its own install and build, see [its README](stencil/README.md); the gallery links to these once they are built. |

Browsers only start audio after a click, so each example shows a start button when autoplay is refused.

### Editing the code while it plays

Every example has an **Edit the code** button, top left. It opens the code that makes the picture
follow the music: what the notes, the beats and the spectrum do to the things on screen. That code
is not a copy. The scene has no other reactions, so changing it changes the scene, as you type and
without stopping the music. Code that does not compile, or throws while starting, is not applied:
the last version that worked keeps running and the error is shown under the editor. The buttons
after "Try" load other versions that each show one feature (`onBeat`, `upcoming`, an envelope with
`hold`, a loop of two bars), and Reset brings back the original. Of the web component pages, the
night walk and the monoliths have the button.

An edit is kept in the browser. If one ever freezes the page, the next visit shows it without
running it; press Run to try it again, or close its tab and open the page with `?reset` at the end
of its address to drop it.

The code is a plain string in each example: `reactions.js` in its folder, and
`examples/shared/kitReactions.js` for the monoliths. It runs with `player`, a [scope](#scopes) of
the page's player, so what one run subscribes to is removed before the next. A timer or a listener
of its own is not removed for it: the code hands its undoing to `onCleanup(fn)`. The panel itself
is `examples/shared/livecode.js`, which has no dependencies.

`npm run dev` also hot-reloads the sources: save a file of an example or of the library and the
open page picks it up.

## Scripts

| Command | Does |
| --- | --- |
| `npm run dev` | The examples, with hot reload |
| `npm test` | Unit tests for the core and every binding |
| `npm run typecheck` | Type-check the library |
| `npm run build` | Build the library into `lib/`, with type declarations |
| `npm pack` | Build the library and write the package as a `.tgz`, as it would be published |
| `npm run build:examples` | Production build of the examples into `dist/` |
| `npm run build:stencil` | Build the web components in `stencil/` and their examples (needs `npm --prefix stencil install` and Rust) |
| `npm run deploy` | Build both for GitHub Pages and publish `dist/`, with the web component examples under `web-components/` |

Working on the repository needs Node 22.22.3 or newer in the 22 line, or 24.15 or newer. Vite and
the test runner ask for 22.12, and Angular 22, which the Angular binding is tested and shown with,
for a little more. That is a requirement of these scripts only. The published package is code for
the browser and asks for no Node version.

## Layout

```
src/            the library
  core/         parser, timeline adapters, filters, player, tempo map, scopes, envelopes
  react.ts      provider and hooks
  r3f.ts        frame-loop sync for react-three-fiber
  zustand.ts    createMidiStore
  vue.ts        plugin and composables
  pinia.ts      defineMidiStore
  svelte.ts     stores and lifecycle helpers
  solid.ts      provider and primitives
  angular.ts    injection functions and signals
examples/       one app per framework, and what they share (song, drum part, styles, code panel)
public/assets/  3D models for the examples
stencil/        the web component library: its own package, examples and Rust core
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
