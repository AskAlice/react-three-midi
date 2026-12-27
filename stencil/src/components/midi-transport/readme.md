# midi-transport



<!-- Auto Generated Below -->


## Overview

Play / pause, a clock, the bar and beat when a tempo is known, and a seek bar for the
surrounding `<midi-player>`.

Space toggles playback, unless it was pressed in a field, on a button or on anything else that
uses the key itself. One press is for one player: on a page with several, the transport that
keyboard focus is in or nearest to answers (being inside its `<midi-player>` counts), and with
focus nowhere in particular the first transport on the page does. A transport that is not
displayed does not answer, and neither does one with the `no-shortcut` attribute, which is how a
page keeps the key for itself. A key pressed in a transport with `no-shortcut`, or in its
`<midi-player>`, is not passed on to the transport of another player either.

## Properties

| Property     | Attribute     | Description                                                                                                                                                        | Type                  | Default     |
| ------------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- | ----------- |
| `noShortcut` | `no-shortcut` | Leaves the Space key alone: this transport then only plays and pauses when its button is pressed, and Space pressed in it or in its player starts no other player. | `boolean`             | `false`     |
| `player`     | `player`      | CSS selector of the player to control, when this element is not inside one.                                                                                        | `string \| undefined` | `undefined` |


## Methods

### `setFocus() => Promise<void>`

Moves keyboard focus to the play button.

#### Returns

Type: `Promise<void>`




## CSS Custom Properties

| Name       | Description                                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `--amber`  | "No player", "Not loaded" and the focus ring. Default: #ffd23f, mixed with the page's text colour where it lies on the page. |
| `--dim`    | The clock and "Loading". Default: the page's text colour, dimmed.                                                            |
| `--ink`    | Lettering on the play button. Default #f3e9ff.                                                                               |
| `--panel`  | Background of the play button. Default #1a0633.                                                                              |
| `--violet` | Background of the play button under the pointer. Default #30005d.                                                            |
| `--void`   | Lettering on the play button while the music plays. Default #0a0014.                                                         |
| `--wire`   | Border of the play button, its fill while the music plays, and the seek bar. Default #ff69b4.                                |


----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
