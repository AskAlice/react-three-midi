# midi-monoliths



<!-- Auto Generated Below -->


## Overview

One block per note, raised on every hit, inside a ring that follows the audio spectrum.

## Properties

| Property | Attribute | Description                                                                       | Type                  | Default                    |
| -------- | --------- | --------------------------------------------------------------------------------- | --------------------- | -------------------------- |
| `decay`  | `decay`   | How long a block takes to settle after a hit, in milliseconds.                    | `number`              | `320`                      |
| `notes`  | `notes`   | The blocks, as `"Kick:36, Snare:40:#ffd23f"`: name, note and optionally a colour. | `string`              | `'Kick:kick, Snare:snare'` |
| `player` | `player`  | CSS selector of the player to follow, when this element is not inside one.        | `string \| undefined` | `undefined`                |
| `spin`   | `spin`    | Turn the blocks slowly.                                                           | `boolean`             | `true`                     |


----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
