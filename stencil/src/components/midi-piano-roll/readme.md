# midi-piano-roll



<!-- Auto Generated Below -->


## Overview

A scrolling piano roll of whatever the player has loaded, with bar and beat lines when a tempo
is known. Any MIDI file can be opened or dropped on it, with or without its audio, and a MIDI
keyboard can be connected to play along.

It is 240 pixels high until the page says otherwise: give it a `height`, or let a grid or
flex container stretch it. It fills whatever box it is given.

## Properties

| Property | Attribute | Description                                                                | Type                  | Default       |
| -------- | --------- | -------------------------------------------------------------------------- | --------------------- | ------------- |
| `name`   | `name`    | How the part that is loaded at the start is described.                     | `string`              | `'MIDI part'` |
| `player` | `player`  | CSS selector of the player to follow, when this element is not inside one. | `string \| undefined` | `undefined`   |


## CSS Custom Properties

| Name        | Description                                                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `--amber`   | The focus ring. Default #ffd23f.                                                                                                        |
| `--ink`     | The text over the roll and on its buttons. Default #f3e9ff.                                                                             |
| `--panel`   | Background of the buttons. Default #1a0633.                                                                                             |
| `--surface` | What the roll is drawn on. Default: nothing on a page with light text, which is taken to be dark, and #0a0014 on a page with dark text. |
| `--violet`  | Background of a button under the pointer. Default #30005d.                                                                              |
| `--void`    | The shadow that keeps the text apart from the notes. Default #0a0014.                                                                   |
| `--wire`    | Border of the buttons. Default #ff69b4.                                                                                                 |


----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
