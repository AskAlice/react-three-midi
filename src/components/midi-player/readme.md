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

| Property   | Attribute  | Description                                                                          | Type                  | Default     |
| ---------- | ---------- | ------------------------------------------------------------------------------------ | --------------------- | ----------- |
| `audio`    | `audio`    | URL of the audio the MIDI belongs to. Without it the player keeps time itself.       | `string \| undefined` | `undefined` |
| `autoplay` | `autoplay` | Try to start as soon as the sources are loaded. Browsers may refuse without a click. | `boolean`             | `false`     |
| `bpm`      | `bpm`      | Play the file at this constant tempo and ignore the tempo inside it.                 | `number \| undefined` | `undefined` |
| `loop`     | `loop`     | Start again from the top when the end is reached.                                    | `boolean`             | `false`     |
| `midi`     | `midi`     | URL of a Standard MIDI File.                                                         | `string \| undefined` | `undefined` |
| `offset`   | `offset`   | Milliseconds added to the clock before events are looked up; negative delays them.   | `number`              | `0`         |


## Events

| Event       | Description                                                                    | Type                           |
| ----------- | ------------------------------------------------------------------------------ | ------------------------------ |
| `midiNote`  | Fires for every noteOn and noteOff, from the file or from a live input.        | `CustomEvent<MidiEvent>`       |
| `midiState` | Fires whenever the player state changes (playing, duration, status, error...). | `CustomEvent<MidiPlayerState>` |


## Methods

### `getPlayer() => Promise<MidiPlayer>`

The player itself, for subscribing to events from a script.

#### Returns

Type: `Promise<MidiPlayer>`



### `pause() => Promise<void>`



#### Returns

Type: `Promise<void>`



### `play() => Promise<boolean>`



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



### `toggle() => Promise<boolean>`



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
