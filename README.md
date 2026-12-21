# react-three-midi

Drive three.js scenes from MIDI files, live keyboards and the audio they belong to.

This branch is a re-implementation as web components, built with [Stencil](https://stenciljs.com),
with the MIDI processing written in Rust and compiled to WebAssembly. The `master` branch holds
the TypeScript library with React, Vue, Svelte, Solid and Angular bindings.

A MIDI file says exactly when every drum hit and note happens. The components keep such a file
in step with a clock (usually the song that is playing) and react on the frame each note lands:
a kick flashes a material, a snare reshapes a landscape, a held chord lights a pad.

```html
<script type="module" src="build/midi3d.esm.js"></script>

<midi-player midi="drums.mid" audio="song.mp3" bpm="174" autoplay>
  <midi-night-walk assets="assets"></midi-night-walk>
  <midi-transport></midi-transport>
  <midi-pads notes="Kick:36, Snare:40, Tom:41, Hat:42"></midi-pads>
  <midi-gate></midi-gate>
</midi-player>
```

Being custom elements, they work in plain HTML and inside any framework.

## Running it

You need Node 20.19 or newer, and Rust with the WebAssembly target:

```bash
rustup target add wasm32-unknown-unknown   # once
npm install
npm start                                  # http://localhost:3333
```

`npm start`, `npm run build` and `npm test` compile the Rust core first, so there is no separate
step to remember.

| Command | Does |
| --- | --- |
| `npm start` | Demo pages with rebuild on save |
| `npm test` | Rust tests (`cargo test`), then the TypeScript tests against the compiled core |
| `npm run build` | Components into `dist/` and `loader/`, demo site into `www/` |
| `npm run typecheck` | Type-check the TypeScript (after a build, which generates `src/components.d.ts`) |
| `npm run deploy` | Build and publish `www/` to GitHub Pages |

## Components

Every component finds the `<midi-player>` it sits inside. Outside one, point its `player`
attribute at a player with a CSS selector. Each folder in `src/components` has a generated
`readme.md` listing its properties, events and methods.

| Element | What it is |
| --- | --- |
| `<midi-player>` | Loads a MIDI file and its audio and keeps them in sync. Renders nothing. Methods `play()`, `pause()`, `toggle()`, `seek(ms)`, `trigger(event)`, `getPlayer()`; events `midiState` and `midiNote`. |
| `<midi-transport>` | Play / pause, clock and seek bar. Space toggles playback. |
| `<midi-gate>` | A start button over the page until music plays, since browsers only allow sound after a click. Shows load errors. |
| `<midi-pads>` | One pad per note: lights while it sounds, counts hits, plays the note when pressed. |
| `<midi-night-walk>` | The original scene: a walker on a wire landscape among crystals. Drums recolour her and reshape the terrain, the spectrum drives the rest. |
| `<midi-monoliths>` | One block per note, raised on every hit, in a ring of spectrum bars. |
| `<midi-piano-roll>` | A scrolling piano roll. Open or drop any MIDI file, with or without audio, or connect a MIDI keyboard. |
| `<midi-part-strip>` | Every note of the loaded part on one lane per pad. |

Note lists are written as `"Kick:36, Snare:D2, Hat:closedHat:#9d7bff"`: a name, a note (a number,
a pitch or a General MIDI drum name) and optionally a colour.

### From a script

`getPlayer()` gives the player itself, with the same API as on `master`:

```js
const player = await document.querySelector('midi-player').getPlayer()

player.on('kick', ({ event }) => flash(event.velocity / 127))
player.on({ note: { min: 'C3', max: 'C5' }, channel: 0 }, ({ events }) => { /* ... */ })
player.onFrame(({ time }) => { mesh.position.y = player.audio.band(20, 150) * 3 })
```

Filters accept a note (`36`, `'C2'`, `'kick'`), an event type (`'noteOff'`), an object
(`{ note: [36, 38], channel: 9, minVelocity: 64 }`, `{ controller: 1 }`, `{ meta: 'marker' }`) or a
function. `createEnvelope(player, 'kick', { decay: 250 })` gives a number that jumps on each hit
and eases back to 0, and `playerStore(player)` a reactive [`@stencil/store`](https://stenciljs.com/docs/stencil-store)
with `playing`, `time`, `duration`, `activeNotes` and the rest of the player state.

Without a build step, `createMidiPlayer()` is exported from the package for use on its own.

## What runs where

```
crates/midi-core/     Rust, no dependencies
  parse.rs            Standard MIDI Files: formats 0/1/2, tempo maps, SMPTE, running status, .rmi
  timeline.rs         sorting, note-on / note-off pairing, timelines from hand-written events
  filter.rs           compiled filters: a few bit sets per subscription
  scheduler.rs        which events each frame reaches; seeks, loops, stalls; held notes
  notes.rs            "C4", "F#2", "kick"
  lib.rs              the WebAssembly interface
src/midi/             TypeScript: what needs the browser
  core.ts             the only file that calls into WebAssembly
  player.ts           clock (audio element, built-in, or your own), transport, subscriptions
  audio.ts            Web Audio analyser: spectrum, waveform, level, bands
src/scenes/           three.js scenes, no framework
src/components/       the Stencil components
```

The interface between the two halves is a plain C ABI with no generated bindings. A parsed file
stays in WebAssembly memory as columns (times, notes, velocities...) and is read once through
typed arrays into event objects. Each frame is one call that advances the scheduler; the indices
of the events it reached, already sorted per subscription, are read back the same way. Nothing is
serialised and nothing is copied per frame.

The module is 73 KiB and is embedded in the JavaScript bundle, so there is no `.wasm` file to
host or locate, and it works from every Stencil output target.

Events look the same whatever their source:

```js
{ type: 'noteOn', time: 22068.9, note: 36, velocity: 100, channel: 0, track: 0, duration: 344.8 }
```

`time` and `duration` are in milliseconds. A note-on with velocity 0 is reported as `noteOff`.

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
