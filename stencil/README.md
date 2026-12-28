# @askalice/midi-library: react-three-midi as web components

Drive visuals from MIDI files, live keyboards and the audio they belong to.

This package is a second implementation of
[react-three-midi](https://github.com/AskAlice/react-three-midi#readme): a library of web
components built with [Stencil](https://stenciljs.com), with the MIDI processing written in Rust
and compiled to WebAssembly. The TypeScript library with React, Vue, Svelte, Solid and Angular
bindings is the package `react-three-midi`, at the root of the same repository; this one is its
`stencil/` folder. The two are independent packages; only their examples share anything (the song,
its drum part and the 3D models).

[Live examples](https://askalice.github.io/react-three-midi/web-components/)

A MIDI file says exactly when every drum hit and note happens. The components keep such a file
in step with a clock (usually the song that is playing) and react on the frame each note lands:
a kick flashes a material, a snare reshapes a landscape, a held chord lights a pad.

```html
<midi-player midi="drums.mid" audio="song.mp3" bpm="174" autoplay>
  <canvas id="scene"></canvas>
  <midi-transport></midi-transport>
  <midi-pads notes="Kick:36, Snare:40, Tom:41, Hat:42"></midi-pads>
  <midi-gate></midi-gate>
</midi-player>
```

```js
import { findPlayer } from '@askalice/midi-library'
import '@askalice/midi-library/components/midi-player'
import '@askalice/midi-library/components/midi-transport'
import '@askalice/midi-library/components/midi-pads'
import '@askalice/midi-library/components/midi-gate'

const player = await findPlayer(document.querySelector('#scene'))
player.on('kick', ({ event }) => flash(event.velocity / 127))
```

The elements load the files, keep time and give the page its controls. What the notes do to your
scene is your own code, in three.js or anything else: the library itself draws no 3D and has no
dependency on a renderer. Being custom elements, they work in plain HTML and inside any framework.

## Install

```bash
npm install @askalice/midi-library
```

That is all an app needs. The package holds the built components, with the WebAssembly module
inside the JavaScript, and their type declarations. npm installs its two dependencies with it,
`@stencil/core` and `@stencil/store`, which the type declarations refer to. There are no peer
dependencies: none of the three imports below needs anything else in your app, and three.js is
only what the example pages draw with.

| Import | Gives |
| --- | --- |
| `@askalice/midi-library` | `createMidiPlayer`, `findPlayer`, `createEnvelope`, `createTempoMap`, `playerStore`, `mirrorPlayer`, `parsePads`, the note helpers and the types. Registers no elements. |
| `@askalice/midi-library/components/midi-player`, one per element | Registers that element. This is the way in for apps with a bundler: only the elements you import end up in your bundle. |
| `@askalice/midi-library/loader` | `defineCustomElements()` registers every element and fetches each one's code when it first appears on a page. For pages without a bundler; Vite does not bundle code loaded that way, so with a bundler use the imports above. |

Without a bundler, one script tag does the same as the loader. Scripts then get the player from the
element:

```html
<script type="module" src="node_modules/@askalice/midi-library/dist/midi-library/midi-library.esm.js"></script>
<script type="module">
  const player = await document.querySelector('midi-player').getPlayer()
</script>
```

To build the package from source instead, clone the
[repository](https://github.com/AskAlice/react-three-midi). That needs Node 22.12 or newer, and
Rust with the WebAssembly target:

```bash
cd stencil
rustup target add wasm32-unknown-unknown   # once
npm install
npm pack                                   # builds the package and writes it as a .tgz
```

## Examples

The pages in
[`examples/`](https://github.com/AskAlice/react-three-midi/tree/master/stencil/examples)
of the repository use the library the way an app would: they import `@askalice/midi-library` by
name, which resolves through this package's `exports` to the build in `dist/`. The three.js scenes
are part of the examples, not of the library. They are not in the npm package; the commands below
are run in the `stencil/` folder of a clone.

| Page | Shows |
| --- | --- |
| `index.html` | `<midi-part-strip>`: the whole drum part at a glance, with its bar lines. |
| `night-walk.html` | A three.js scene driven from a script: `findPlayer()`, `player.on()`, `player.onBeat()` and the spectrum. A walker on a wire landscape among crystals. |
| `monoliths.html` | Envelopes read in a render loop: one block per drum, with `<midi-pads>`, `<midi-transport>` and `<midi-gate>` around it. |
| `piano-roll.html` | `<midi-piano-roll>`, the transport, pads and a gate, with no script at all beyond the imports. |

```bash
npm start                                  # builds the library, then http://localhost:3333
```

`npm start`, `npm run build` and `npm test` compile the Rust core first, so there is no separate
step to remember.

| Command | Does |
| --- | --- |
| `npm start` | Build the library, then serve the examples with reload on save |
| `npm run watch` | Rebuild the library on save, for working on it while the examples are open |
| `npm test` | Rust tests (`cargo test`), then the TypeScript tests against the compiled core |
| `npm run build` | The library into `dist/` and `loader/` |
| `npm pack` | Build the library and write the package as a `.tgz`, as it would be published |
| `npm run build:examples` | The example pages into `www/` (after a build) |
| `npm run typecheck` | Type-check the library, tests and examples (after a build, which generates `src/components.d.ts` and the types the examples import) |

The example pages are published together with the other examples: `npm run deploy` at the
repository root builds both and puts these under `web-components/`.

### Editing the code while it plays

The night walk and the monoliths have an **Edit the code** button, top left. It opens the code
that makes the picture follow the music: what the notes, the beats and the spectrum do to the
scene. That code is not a copy. The scene has no other reactions, so changing it changes the scene,
as you type and without stopping the music. Code that does not compile, or throws while starting,
is not applied: the last version that worked keeps running and the error is shown under the
editor. The buttons after "Try" load other versions that each show one feature (`onBeat`,
`upcoming`, an envelope with `hold`, a loop of two bars), and Reset brings back the original.

An edit is kept in the browser. If one ever freezes the page, the next visit shows it without
running it; press Run to try it again, or close its tab and open the page with `?reset` at the end
of its address to drop it.

The code is a plain string in `examples/night-walk-code.ts` and `examples/monoliths-code.ts`. It
runs with `player`, a [scope](#scopes) of the page's player, so what one run subscribes to is
removed before the next. A timer or a listener of its own is not removed for it: the code hands
its undoing to `onCleanup(fn)`. The panel is the one the examples of the root library use
(`examples/shared/livecode.js` at the root of the repository). The piano roll page has no panel,
since it has no script.

`npm start` also hot-reloads the example sources: save one of them and the open page picks it up
without restarting the music. For changes to the library itself, keep `npm run watch` running in
a second terminal.

## Components

Every component finds the `<midi-player>` it sits inside, through shadow roots too. Outside one,
point its `player` attribute at a player with a CSS selector. The selector is looked up in the
element's own shadow root first, then outwards to the document. A component follows its player
when that is replaced, and finds one that is added to the page later. Each folder in
[`src/components`](https://github.com/AskAlice/react-three-midi/tree/master/stencil/src/components)
has a generated `readme.md` listing its properties, events, methods and CSS custom properties.

The components paint their own dark buttons and pads with light lettering, so they can be read on
a page that has no styles for them, light or dark. Their colours are CSS custom properties, which
any ancestor can set: `--panel` and `--void` for the surfaces, `--ink` for the lettering on them,
`--wire` for borders, `--amber` for the playhead and the focus ring, `--dim` and `--line` for
quiet text and lines, and `--surface` for what the piano roll and the part strip are drawn on. A
page that makes the surfaces light sets `--ink` to a dark colour with them.

| Element | What it is |
| --- | --- |
| `<midi-player>` | Loads a MIDI file and its audio and keeps them in sync. Renders nothing. Attributes `midi`, `audio`, `bpm`, `offset`, `loop`, `loop-start`, `loop-end`, `autoplay`; methods `play()`, `pause()`, `toggle()`, `stop()`, `seek(ms)`, `setLoopRegion(start, end)`, `clearLoopRegion()`, `trigger(event)`, `getPlayer()`; events `midiState`, `midiNote` and `midiBeat`. `autoplay` starts the music when the element appears and again when `midi` or `audio` changes; a new `bpm` leaves a paused player paused. An attribute that changes writes only its own value to the player, so what a script set for the others stays. |
| `<midi-transport>` | Play / pause, clock, bar and beat, and seek bar. Space toggles playback, also with focus on the seek bar or the part strip, and for one player per press: the transport that the focus is in or nearest to answers (being inside its `<midi-player>` counts), otherwise the first on the page. One that is not displayed does not answer. The `no-shortcut` attribute leaves the key to the page: a transport that has it does not answer, and Space pressed in it or in its player starts no other player either (a player with a transport of its own inside that player keeps its key). Shift+Space is always left to the browser. Without a player it shows "No player". `setFocus()` moves keyboard focus to its play button. |
| `<midi-gate>` | A dialog over the page while the track loads, and a start button until music plays, since browsers only allow sound after a click. Shows load errors. Escape closes it. `label` is the text on the button, and `return-focus` a CSS selector of what gets keyboard focus once it is closed (default: the `<midi-transport>` of the same player). |
| `<midi-pads>` | One pad per note: lights while it sounds, counts hits, plays the note while it is held down, with the pointer or with Enter or Space. |
| `<midi-piano-roll>` | A scrolling piano roll with bar and beat lines. Open or drop any MIDI file, with or without audio, or connect a MIDI keyboard. A file that is not MIDI is refused with the reason in the roll's info line, and what is playing plays on. It is 240 px high until the page gives it a height, or a grid or flex container stretches it. |
| `<midi-part-strip>` | Every note of the loaded part on one lane per pad, with the bar lines and the loop region. Click or drag in it to seek; the arrow keys go bar by bar. |

Note lists are written as `"Kick:36, Snare:D2, Hat:closedHat:#9d7bff"`: a name, a note (a number,
a pitch or a General MIDI drum name) and optionally a colour.

`loop-start` and `loop-end` set a [loop region](#loop-region) in milliseconds, used while `loop`
is on:

```html
<midi-player midi="drums.mid" audio="song.mp3" loop loop-start="8000" loop-end="12000"></midi-player>
```

`loop-start` is 0 when left out, and without `loop-end` the whole piece loops. Values that do not
make a region (`0 <= start < end`) are reported with `console.error` and the region is cleared;
the `setLoopRegion()` method rejects with a `RangeError` instead.

`midiBeat` fires on every beat, with the bar and the beat in `event.detail` (see
[Bars and beats](#bars-and-beats)). It needs a tempo: from the MIDI, or from `bpm` when there is
only audio.

```js
document.querySelector('midi-player').addEventListener('midiBeat', ({ detail }) => {
  label.textContent = `${detail.bar}.${detail.beat}`
})
```

### From a script

`findPlayer(element)` gives the player of the `<midi-player>` around an element, as does the
`getPlayer()` method of the `<midi-player>` itself. It has the same API as the TypeScript library:

```js
const player = await findPlayer(canvas)

player.on('kick', ({ event }) => flash(event.velocity / 127))
player.on({ note: { min: 'C3', max: 'C5' }, channel: 0 }, ({ events }) => { /* ... */ })
player.onFrame(({ time }) => { mesh.position.y = player.audio.band(20, 150) * 3 })
```

Filters accept a note (`36`, `'C2'`, `'kick'`), an event type (`'noteOff'`), an object
(`{ note: [36, 38], channel: 9, minVelocity: 64 }`, `{ controller: 1 }`, `{ meta: 'marker' }`) or a
function; an object may carry a function of its own as `test`. Unknown names throw a `TypeError`
immediately, so a typo does not fail silently: a drum or a pitch that does not exist, an event
type, a meta name. A filter function, or a `test`, that throws is logged and counts as no match
for that event.

`playerStore(player)` gives a reactive [`@stencil/store`](https://stenciljs.com/docs/stencil-store)
with `playing`, `time`, `duration`, `activeNotes`, `lastNote`, the loop region (`loopStart`,
`loopEnd`), `bar`, `beat`, `bpm` and the rest of the player state. `bar` and `beat` are 0 and `bpm`
is `null` while no tempo is known.

The elements are optional: `createMidiPlayer({ midi, audio })` makes a player on its own.

`player.offset`, which is what the `offset` attribute sets, shifts the lookup in milliseconds and
can be changed while the music plays. After lowering it nothing is played twice and held notes
stay held: the player waits until the music is back where it was. After raising it, the next frame
plays what was passed over. A change of more than `maxCatchUp` (500 ms unless you set it) is a
jump, like a seek.

When the audio cannot be loaded, or breaks off while it plays, the player state says so: `status`
is `'error'`, `error` holds the reason and `playing` is false. `play()` and `toggle()`, of the
player and of the `<midi-player>` element, then reject with that error
(`Could not load audio: ...`). That is different from a browser that refuses to start sound
without a click: then they resolve to `false` and `blocked` is true.

#### Envelopes

`createEnvelope(player, 'kick', { decay: 250 })` gives a number that jumps on each hit and eases
back to 0. Read its `current` in your render loop, and call its `dispose()` when done.

| Option | Default | |
| --- | --- | --- |
| `attack` | `0` | Milliseconds to rise to the peak. At 0 the peak is reached on the frame of the hit. |
| `decay` | `300` | Milliseconds to fall from the peak to 0, or to the sustain level while a note is held. |
| `hold` | `false` | Stay up while a matching note is held, and fall once it is released. |
| `sustain` | `1` | With `hold`: the level kept while held, as a fraction of the peak. |
| `velocity` | `true` | Scale the peak by the note's velocity. With `false` every hit peaks at 1. |

A note-off is never a hit, whatever velocity it carries, so an envelope whose filter matches
note-offs alone stays at 0. With `hold` and several notes down, releasing the loudest lets the
value fall to the level of the loudest still held.

#### Bars and beats

When the tempo is known, the player counts bars and beats, both from 1.

```js
player.onBeat(({ bar, beat, downbeat }) => { light.intensity = downbeat ? 3 : 1.5 })

player.getMusicalTime()                 // { bar, beat, beatPhase, barPhase, quarters, bpm, timeSignature }, or null
player.timeAt(17)                       // the millisecond at which bar 17 starts, or null
player.timeAt(17, 3)                    // and its third beat
```

A beat is the unit of the time signature, so an eighth note in 6/8; without time signature events
it is 4/4. A signature with a denominator above 128 is ignored, and such an event from a file has
no `timeSignature` field.

`onBeat` calls back with `{ index, bar, beat, downbeat, time, bpm, timeSignature }`.
Beats are found like notes, at `time + offset`: those a seek or a long stall jumps over are
skipped, and nothing is reported while paused. They are not looked for beyond the end of the
piece, whatever the `offset`: while looping, the beat that falls on the end is the first beat of
the next lap. One frame reports at most a thousand beats; a tempo too fast for that is not counted
beat by beat, the count skips to where the music is.

`player.tempo` is the whole tempo map (`at(ms)`, `timeOf(bar, beat?)`, `beatIndexAt(ms)`,
`beatAt(index)`, `quartersAt(ms)`, `timeAtQuarters(quarters)`, `bpmAt(ms)`), and
`createTempoMap(timeline, bpm?)` makes one for any timeline.

The tempo comes from the ticks of a MIDI file, which is exact, also with tempo changes and with a
fixed `bpm`. An array of events gives it through tempo events
(`{ time: 0, type: 'meta', meta: 'setTempo', bpm: 96 }`), a `@tonejs/midi` object through the first
tempo in its header. For anything else, and for audio alone, it is the `bpm` of the player. When
none of these says one, the tempo is unknown: `player.tempo`, `getMusicalTime()` and `timeAt()`
are `null` and `onBeat` never calls.

#### Looking ahead

```js
// The notes of the next two seconds.
const notes = player.eventsBetween(player.time, player.time + 2000, 'noteOn')

// A block that ducks in the 200 ms before each kick.
player.onFrame(() => {
  const next = player.upcoming(200, 'kick')[0]          // { event, delay } or undefined
  block.scale.y = next ? 0.6 + 0.4 * (next.delay / 200) : 1
})
```

`eventsBetween(from, to, filter?)` returns the events of the timeline with `from <= time < to`, in
order. `upcoming(windowMs, filter?)` returns what is about to be played, nearest first: the events
not yet reached and at most `windowMs` ahead, each with its `delay`, the milliseconds of timeline
until it is played. While looping, the window carries on from the start of the loop. Without
`loop`, on the built-in clock, no `delay` reaches beyond the end of the piece: what an offset would
push past it is played as the piece ends. Events from live input never appear. An object filter is
compiled once and recognised by identity, so keep it in a constant instead of writing it out in
the call.

#### Loop region

`loop` starts the piece over when it ends. With a loop region it goes round between two times
instead:

```js
player.loop = true
player.setLoopRegion(player.timeAt(17), player.timeAt(19))   // bars 17 and 18; any two times in ms
player.clearLoopRegion()                                     // the whole piece again
```

`setLoopRegion` throws a `RangeError` unless `0 <= start < end`. `createMidiPlayer` takes the same
as `loopStart` and `loopEnd`. A note that ends exactly on the end of the region ends there; a note
that starts there belongs to the next lap. The end may lie beyond the last note, so a pattern
whose last note ends early still loops on the bar. With audio the player moves the element back
itself, on the frame that passes the end of the region; with `autoUpdate: false` that frame is
your `update()` call. A `clock` function of your own cannot be moved, so the region is ignored
for it.

#### Scopes

`player.scope()` gives a view of the player that remembers what was subscribed through it, so a
component, or code that is run again and again, can remove all of it in one call.

```js
const scope = player.scope({ onError: (error) => showError(error) })

scope.on('kick', () => flash())
scope.onBeat(({ downbeat }) => pulse(downbeat))
const snare = scope.envelope('snare', { decay: 250 })   // createEnvelope, disposed with the scope
scope.add(() => scene.remove(mesh))                      // anything else to undo

scope.dispose()                                          // removes all of it; the player plays on
```

`on`, `onFrame`, `onBeat`, `subscribe` and `connectInput` are tracked. Everything else reads and
writes straight through to the player, and `scope.player` is the player itself. With `onError`,
whatever a callback registered through the scope throws goes there and the rest of the frame
carries on; so does what a filter function or a filter's `test` throws, which counts as no match.
`scope.scope()` makes a scope of its own that is disposed with this one.

## What runs where

```
crates/midi-core/     Rust, no dependencies
  parse.rs            Standard MIDI Files: formats 0/1/2, tempo maps, SMPTE, running status, .rmi
  timeline.rs         sorting, note-on / note-off pairing, timelines from hand-written events
  filter.rs           compiled filters: a few bit sets per subscription
  scheduler.rs        which events each frame reaches; seeks, loops, loop regions, stalls; held notes
  notes.rs            "C4", "F#2", "kick"
  lib.rs              the WebAssembly interface
src/midi/             TypeScript: what needs the browser
  core.ts             the only file that calls into WebAssembly
  player.ts           clock (audio element, built-in, or your own), transport, subscriptions
  tempo.ts            bars, beats and tempo
  scope.ts            player.scope()
  match.ts            filters for eventsBetween() and upcoming(), which read the timeline in TypeScript
  audio.ts            Web Audio analyser: spectrum, waveform, level, bands
src/components/       the Stencil components
examples/             pages that use the built package, and their three.js scenes
```

The interface between the two halves is a plain C ABI with no generated bindings. A parsed file
stays in WebAssembly memory as columns (times, notes, velocities...) and is read once through
typed arrays into event objects. Each frame is one call that advances the scheduler; the indices
of the events it reached, already sorted per subscription, are read back the same way. Nothing is
serialised and nothing is copied per frame.

The module is about 74 KiB and is embedded in the JavaScript bundle, so there is no `.wasm` file to
host or locate, and it works from every Stencil output target.

Events look the same whatever their source:

```js
{ type: 'noteOn', time: 22068.9, note: 36, velocity: 100, channel: 0, track: 0, duration: 344.8 }
```

`time` and `duration` are in milliseconds. A note-on with velocity 0 in a MIDI file is reported as `noteOff`.

Sources a player accepts: a URL, `File`, `Blob`, `Response`, `ArrayBuffer` or typed array holding
a Standard MIDI File; an array of events (`[{ time: 0, note: 'kick' }, { time: 500, note: 'C4', duration: 250 }]`);
a `@tonejs/midi` object; a `midifile` instance; live input through `player.connectInput()`;
and `player.trigger()` for anything else.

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

The built files include the runtime of [Stencil](https://stenciljs.com), MIT licensed, copyright
Drifty Co. Its notice is in `THIRD-PARTY-NOTICES.md`, which is part of the package.
