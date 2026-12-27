# midi-gate



<!-- Auto Generated Below -->


## Overview

Covers the page while there is a reason to: the track is loading, or the music has to be
started with a click, because the browser refused to play without one or because nothing
has started it yet. When the sources could not be loaded it says why.

It is a modal dialog: while it is up, nothing behind it can be reached. Escape closes it.

## Properties

| Property      | Attribute      | Description                                                                                                                                                                          | Type                  | Default             |
| ------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- | ------------------- |
| `label`       | `label`        | Text on the button.                                                                                                                                                                  | `string`              | `'Start the music'` |
| `player`      | `player`       | CSS selector of the player to start, when this element is not inside one.                                                                                                            | `string \| undefined` | `undefined`         |
| `returnFocus` | `return-focus` | CSS selector of what gets keyboard focus once the visitor has closed the gate, when focus was nowhere before it opened. Default: the `<midi-transport>` of the same `<midi-player>`. | `string \| undefined` | `undefined`         |


## Slots

| Slot | Description      |
| ---- | ---------------- |
|      | The default slot |


## CSS Custom Properties

| Name      | Description                                                                                   |
| --------- | --------------------------------------------------------------------------------------------- |
| `--amber` | The focus ring. Default #ffd23f.                                                              |
| `--dim`   | The text under the start button, and the reason of an error. Default: a dimmed light colour.  |
| `--ink`   | The lettering on the buttons, "Loading the track" and the title of an error. Default #f3e9ff. |
| `--void`  | Background of the buttons. Default #0a0014.                                                   |
| `--wire`  | Border of the buttons, and their fill under the pointer. Default #ff69b4.                     |


----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
