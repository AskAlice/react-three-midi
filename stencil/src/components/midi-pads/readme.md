# midi-pads



<!-- Auto Generated Below -->


## Overview

One pad per note: it lights up while the note sounds, counts how often it was played, and
plays the note itself while it is held down, with the pointer or with Enter or Space.

## Properties

| Property | Attribute | Description                                                                                  | Type                  | Default                    |
| -------- | --------- | -------------------------------------------------------------------------------------------- | --------------------- | -------------------------- |
| `notes`  | `notes`   | The pads, as `"Kick:36, Snare:40"`. Notes may be numbers, pitches (C2) or drum names (kick). | `string`              | `'Kick:kick, Snare:snare'` |
| `player` | `player`  | CSS selector of the player to follow, when this element is not inside one.                   | `string \| undefined` | `undefined`                |


## CSS Custom Properties

| Name      | Description                                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `--amber` | The focus ring, and the text shown when the notes cannot be read. Default: #ffd23f, for the text mixed with the page's text colour. |
| `--dim`   | Count on a pad. Default #a892c4.                                                                                                    |
| `--ink`   | Name on a pad, and the ring inside a pad that is held down. Default #f3e9ff.                                                        |
| `--line`  | Border of a pad. Default rgba(255, 105, 180, 0.28).                                                                                 |
| `--panel` | Background of a pad. Default #1a0633.                                                                                               |
| `--void`  | Lettering on a pad while its note sounds. Default #0a0014.                                                                          |


----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
