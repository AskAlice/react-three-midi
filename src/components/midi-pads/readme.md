# midi-pads



<!-- Auto Generated Below -->


## Overview

One pad per note: it lights up while the note sounds, counts how often it was played, and
plays the note itself when pressed.

## Properties

| Property | Attribute | Description                                                                                  | Type                  | Default                    |
| -------- | --------- | -------------------------------------------------------------------------------------------- | --------------------- | -------------------------- |
| `notes`  | `notes`   | The pads, as `"Kick:36, Snare:40"`. Notes may be numbers, pitches (C2) or drum names (kick). | `string`              | `'Kick:kick, Snare:snare'` |
| `player` | `player`  | CSS selector of the player to follow, when this element is not inside one.                   | `string \| undefined` | `undefined`                |


----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
