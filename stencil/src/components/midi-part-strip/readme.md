# midi-part-strip



<!-- Auto Generated Below -->


## Overview

Draws every note of the loaded part on one lane per pad, start to finish, with the bar lines
when a tempo is known, the loop region when one is set, and a playhead. Click or drag in it
to go somewhere; with the keyboard, the arrow keys go bar by bar.

## Properties

| Property | Attribute | Description                                                                | Type                  | Default                    |
| -------- | --------- | -------------------------------------------------------------------------- | --------------------- | -------------------------- |
| `notes`  | `notes`   | The lanes, top to bottom, as `"Kick:36, Snare:40"`.                        | `string`              | `'Kick:kick, Snare:snare'` |
| `player` | `player`  | CSS selector of the player to follow, when this element is not inside one. | `string \| undefined` | `undefined`                |


## Slots

| Slot | Description      |
| ---- | ---------------- |
|      | The default slot |


## Shadow Parts

| Part        | Description |
| ----------- | ----------- |
| `"caption"` |             |


## CSS Custom Properties

| Name        | Description                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `--amber`   | The playhead, the loop region and the focus ring. Default #ffd23f.                                                                        |
| `--dim`     | The caption. Default: the page's text colour, dimmed.                                                                                     |
| `--line`    | The bar lines and the lines above and below the strip. Default rgba(255, 105, 180, 0.28).                                                 |
| `--surface` | What the notes are drawn on. Default: nothing on a page with light text, which is taken to be dark, and #0a0014 on a page with dark text. |


----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
