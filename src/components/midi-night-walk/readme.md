# midi-night-walk



<!-- Auto Generated Below -->


## Overview

The night walk: a walker on a wire landscape, among crystals, under stars. Three drums
recolour her and reshape the terrain; the audio spectrum drives the rest.

## Properties

| Property          | Attribute           | Description                                                                | Type                  | Default     |
| ----------------- | ------------------- | -------------------------------------------------------------------------- | --------------------- | ----------- |
| `assets`          | `assets`            | Folder that holds the `scifi`, `crystal` and `weaver` model folders.       | `string`              | `'assets'`  |
| `cameraKeepsPace` | `camera-keeps-pace` | Let the camera travel with the walker instead of watching her walk away.   | `boolean`             | `true`      |
| `kick`            | `kick`              | The note that recolours her body. A number, a pitch (C2) or a drum name.   | `number \| string`    | `36`        |
| `player`          | `player`            | CSS selector of the player to follow, when this element is not inside one. | `string \| undefined` | `undefined` |
| `secondWalker`    | `second-walker`     | Show a second walker beside the first.                                     | `boolean`             | `false`     |
| `snare`           | `snare`             | The note that recolours her dress and reshapes the terrain.                | `number \| string`    | `40`        |
| `tom`             | `tom`               | The note that recolours her hair.                                          | `number \| string`    | `41`        |
| `wireframe`       | `wireframe`         | Draw the walker's body as wire.                                            | `boolean`             | `true`      |


## Events

| Event        | Description                      | Type                |
| ------------ | -------------------------------- | ------------------- |
| `sceneReady` | Fires once the scene is drawing. | `CustomEvent<void>` |


----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
