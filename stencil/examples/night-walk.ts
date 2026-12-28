// The night walk: a three.js scene of your own, driven by the player of the page's <midi-player>.
// The page builds the scene and draws it; what the music does to it is the code in
// night-walk-code.ts, shown in a panel where it can be changed while the music plays.
import { findPlayer, parsePads } from '@askalice/midi-library';
import '@askalice/midi-library/components/midi-player';
import '@askalice/midi-library/components/midi-transport';
import '@askalice/midi-library/components/midi-pads';
import '@askalice/midi-library/components/midi-gate';
import { attachLiveCode } from '../../examples/shared/livecode.js';
import { NIGHT_PANEL, nightStage } from './night-walk-code';
import { drawWithPlayer, pageNotice, panelAbove } from './page';
import { NightWalk } from './scenes/night-walk';

type Option = 'cameraKeepsPace' | 'wireframe' | 'secondWalker';

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const notice = pageNotice(document.querySelector<HTMLElement>('#notice')!);
// What to undo when this module is swapped for a newer one, last first.
const undo: Array<() => void> = [];
let swapped = false;

if (import.meta.hot) {
  // Editing this file or the code it imports swaps the module in without restarting the music.
  import.meta.hot.accept();
  import.meta.hot.dispose(() => {
    swapped = true;
    for (const step of undo.reverse()) step();
  });
}

try {
  // The player behind the surrounding <midi-player>: `on()`, `onFrame()`, `audio` and the rest.
  const player = await findPlayer(canvas);
  // The same list the <midi-pads> element on the page shows.
  const pads = parsePads(document.querySelector('midi-pads')?.getAttribute('notes') ?? '');
  // Throws when there is no WebGL to draw with.
  const scene = new NightWalk({
    canvas,
    player,
    assets: 'assets',
    avoid: [...document.querySelectorAll('.strip')],
    onError: (error) => notice.error('The second walker could not be loaded.', error),
  });
  undo.push(() => scene.dispose());

  // Applied once at the start too: a browser may bring a reloaded page back with the boxes as
  // the visitor left them.
  for (const box of document.querySelectorAll<HTMLInputElement>('.switches input')) {
    const apply = (): void => {
      scene[box.dataset.option as Option] = box.checked;
    };
    box.addEventListener('change', apply);
    undo.push(() => box.removeEventListener('change', apply));
    apply();
  }

  // The player runs inside the render loop: the code's frame callbacks first, then the picture.
  // The landscape is there at once; the walker and the crystals join it when they have loaded.
  undo.push(drawWithPlayer(player, () => scene.render()));
  notice.loading('Loading the walker and the crystals');
  await scene.ready;
  notice.clear();

  if (!swapped) {
    // The panel runs the code with `player` and the scene's objects in reach, and again after every edit.
    const panel = attachLiveCode(player, nightStage(scene, pads), NIGHT_PANEL);
    undo.push(() => panel.dispose());
    // Open, it ends above the strip, however many rows that has.
    undo.push(panelAbove(document.querySelector('.strip')));
    // The camera shows the walker next to the open panel.
    scene.avoid(panel.element);
  }
} catch (error) {
  if (!swapped) notice.error('The scene could not be shown.', error);
}
