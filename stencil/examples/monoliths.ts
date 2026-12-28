// One block per drum. The page builds the scene and draws it; what the music does to it is the
// code in monoliths-code.ts, shown in a panel where it can be changed while the music plays.
import { findPlayer, parsePads } from '@askalice/midi-library';
import '@askalice/midi-library/components/midi-player';
import '@askalice/midi-library/components/midi-transport';
import '@askalice/midi-library/components/midi-pads';
import '@askalice/midi-library/components/midi-gate';
import { attachLiveCode } from '../../examples/shared/livecode.js';
import { KIT_PANEL, kitStage, type KitSwitches } from './monoliths-code';
import { drawWithPlayer, pageNotice, panelAbove } from './page';
import { KitScene } from './scenes/kit-scene';

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const notice = pageNotice(document.querySelector<HTMLElement>('#notice')!);
// What to undo when this module is swapped for a newer one, last first.
const undo: Array<() => void> = [];

if (import.meta.hot) {
  // Editing this file or the code it imports swaps the module in without restarting the music.
  import.meta.hot.accept();
  import.meta.hot.dispose(() => {
    for (const step of undo.reverse()) step();
  });
}

try {
  // The player behind the surrounding <midi-player>: `on()`, `onFrame()`, `audio` and the rest.
  const player = await findPlayer(canvas);
  // The same list the <midi-pads> element on the page shows.
  const pads = parsePads(document.querySelector('midi-pads')?.getAttribute('notes') ?? '');
  // Throws when there is no WebGL to draw with.
  const scene = new KitScene({ canvas, colors: pads.map((pad) => pad.color), avoid: [...document.querySelectorAll('.strip')] });
  undo.push(() => scene.dispose());

  // The code reads the switch from here. It is read once at the start too: a browser may bring
  // a reloaded page back with the box as the visitor left it.
  const spin = document.querySelector<HTMLInputElement>('#spin')!;
  const switches: KitSwitches = { spin: spin.checked };
  const follow = (): void => void (switches.spin = spin.checked);
  spin.addEventListener('change', follow);
  undo.push(() => spin.removeEventListener('change', follow));

  // The player runs inside the render loop: the code's frame callbacks first, then the picture.
  undo.push(drawWithPlayer(player, () => scene.render()));

  // The panel runs the code with `player` and the scene's objects in reach, and again after every edit.
  const panel = attachLiveCode(player, kitStage(scene, pads, switches), KIT_PANEL);
  undo.push(() => panel.dispose());
  // Open, it ends above the strip, however many rows that has.
  undo.push(panelAbove(document.querySelector('.strip')));
  // The camera frames the blocks next to the open panel.
  scene.avoid(panel.element);
} catch (error) {
  notice.error('The scene could not be shown.', error);
}
