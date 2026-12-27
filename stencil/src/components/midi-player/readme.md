# midi-player



<!-- Auto Generated Below -->


## Overview

Owns one player: loads a MIDI file and its audio, keeps them in sync, and makes the player
available to the components inside it. It renders nothing of its own.

```html
<midi-player midi="drums.mid" audio="song.mp3" bpm="174">
  <midi-transport></midi-transport>
</midi-player>
```

## Properties

| Property    | Attribute    | Description                                                                                                                                                                                                                 | Type                  | Default     |
| ----------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ----------- |
| `audio`     | `audio`      | URL of the audio the MIDI belongs to. Without it the player keeps time itself.                                                                                                                                              | `string \| undefined` | `undefined` |
| `autoplay`  | `autoplay`   | Try to start as soon as the sources are loaded: when the element appears, and again when `midi` or `audio` is changed to another URL. A new `bpm` alone leaves a paused player paused. Browsers may refuse without a click. | `boolean`             | `false`     |
| `bpm`       | `bpm`        | Play the file at this constant tempo and ignore the tempo inside it.                                                                                                                                                        | `number \| undefined` | `undefined` |
| `loop`      | `loop`       | Start again from the top when the end is reached, or from `loop-start` when `loop-end` is set.                                                                                                                              | `boolean`             | `false`     |
| `loopEnd`   | `loop-end`   | End of the loop region in milliseconds: while `loop` is on, playback goes round between `loop-start` and here instead of through the whole piece. It may lie beyond the last note.                                          | `number \| undefined` | `undefined` |
| `loopStart` | `loop-start` | Start of the loop region in milliseconds. Only used together with `loop-end`; 0 when left out.                                                                                                                              | `number \| undefined` | `undefined` |
| `midi`      | `midi`       | URL of a Standard MIDI File.                                                                                                                                                                                                | `string \| undefined` | `undefined` |
| `offset`    | `offset`     | Milliseconds added to the clock before events are looked up; negative delays them.                                                                                                                                          | `number`              | `0`         |


## Events

| Event       | Description                                                                                | Type                           |
| ----------- | ------------------------------------------------------------------------------------------ | ------------------------------ |
| `midiBeat`  | Fires on every beat while a tempo is known: from the MIDI, or from `bpm` with audio alone. | `CustomEvent<MidiBeat>`        |
| `midiNote`  | Fires for every noteOn and noteOff, from the file or from a live input.                    | `CustomEvent<MidiEvent>`       |
| `midiState` | Fires whenever the player state changes (playing, duration, status, error...).             | `CustomEvent<MidiPlayerState>` |


## Methods

### `clearLoopRegion() => Promise<void>`

Goes back to looping the whole piece.

#### Returns

Type: `Promise<void>`



### `getPlayer() => Promise<Player>`

The player itself (a `MidiPlayer`, as `createMidiPlayer()` returns), for subscribing to events from a script.

#### Returns

Type: `Promise<MidiPlayer>`



### `pause() => Promise<void>`

Stops the clock where it is.

#### Returns

Type: `Promise<void>`



### `play() => Promise<boolean>`

Starts playback. Resolves to false when the browser refused to without a click.

#### Returns

Type: `Promise<boolean>`



### `seek(ms: number) => Promise<void>`

Jumps to a position in milliseconds.

#### Parameters

| Name | Type     | Description |
| ---- | -------- | ----------- |
| `ms` | `number` |             |

#### Returns

Type: `Promise<void>`



### `setLoopRegion(start: number, end: number) => Promise<void>`

Loops between two times in milliseconds while `loop` is on, like the `loop-start` and
`loop-end` attributes. Rejects with a RangeError unless 0 <= start < end.

#### Parameters

| Name    | Type     | Description |
| ------- | -------- | ----------- |
| `start` | `number` |             |
| `end`   | `number` |             |

#### Returns

Type: `Promise<void>`



### `stop() => Promise<void>`

Pauses and goes back to the start.

#### Returns

Type: `Promise<void>`



### `toggle() => Promise<boolean>`

Plays when paused, pauses when playing.

#### Returns

Type: `Promise<boolean>`



### `trigger(event: MidiEventInput | NoteSpec) => Promise<void>`

Injects an event as if it had just been played.

#### Parameters

| Name    | Type                         | Description |
| ------- | ---------------------------- | ----------- |
| `event` | `NoteSpec \| MidiEventInput` |             |

#### Returns

Type: `Promise<void>`




----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
