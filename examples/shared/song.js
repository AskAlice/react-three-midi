// The demo song, and the small things every example's controls need: time as text, starting
// the music without unhandled rejections, what to show while it loads, and pads that play.
import audio from './tesselated.mp3';
import midi from './drums.mid?url';

/**
 * The demo track and the drum part that was programmed for it.
 *
 * The MIDI file carries no tempo, so it is played at the song's 174 bpm. Measured against the
 * audio (onset detection on the kick and the snare, correlated with their notes), the drums
 * sound 48 ms after their MIDI times, the same at the start and the end of the song. The
 * negative offset delays the events by that much, so a note-on lands on the hit you hear.
 */
export const song = { midi, audio, bpm: 174, offset: -48 };

/** The four drums in the part, by MIDI note number, each with the colour it has in every example. */
export const DRUMS = [
  { note: 36, name: 'Kick', color: '#ff69b4' },
  { note: 40, name: 'Snare', color: '#ffd23f' },
  { note: 41, name: 'Tom', color: '#3ee6d0' },
  { note: 42, name: 'Hat', color: '#9d7bff' },
];

/** "1:05" */
export function formatTime(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** "17.3" for bar 17, beat 3: the `bar` and `beat` of a snapshot. A dash while no tempo is known. */
export function formatBar(bar, beat) {
  return bar > 0 ? `${bar}.${beat}` : '-';
}

/** What a screen reader says for the seek slider: "1:05 of 4:25". */
export function seekText(time, duration) {
  return `${formatTime(Math.min(time, duration))} of ${formatTime(duration)}`;
}

/** The seek slider moves in whole seconds: one arrow key press is one second of music. */
export const SEEK_STEP = 1000;

const quiet = () => false;

/**
 * `player.play()` that never rejects. A browser that blocks sound until the first click shows
 * up as `blocked` in the player's state, and a file that cannot be played as `error`: the page
 * reads both from its store, so there is nothing left to catch.
 */
export function startMusic(player) {
  return player.play().catch(quiet);
}

/** `player.toggle()` that never rejects, for the same reason. */
export function toggleMusic(player) {
  return player.toggle().catch(quiet);
}

/** Loads the song again and plays it: what "Try again" does after a load error. */
export function reloadSong(player) {
  return player
    .load({ midi: song.midi, audio: song.audio })
    .then(() => startMusic(player))
    .catch(quiet);
}

/**
 * What to lay over the scene, from a snapshot of the player (the store of your framework's
 * binding) and two things only the page knows:
 *
 * - `starting`: the page's first `startMusic()` has not settled yet. The player already says
 *   `playing` while the audio is still on its way, so this is how the page knows it is waiting;
 * - `started`: the music has played at some point.
 *
 * Returns "error" (show `midi.error.message`), "blocked" (the browser wants a click first: show
 * the start button and say why), "loading", "start" (nothing has played yet: show the start
 * button), or null for no curtain. Once the music has played there is no start button again,
 * paused or not.
 */
export function curtainState(midi, { started = false, starting = false } = {}) {
  if (midi.error) return 'error';
  if (midi.blocked) return 'blocked';
  if (starting || midi.status === 'loading') return 'loading';
  if (started || midi.playing) return null;
  return 'start';
}

/** True when the visitor asked their system for less motion. Ask again whenever it matters: it can change. */
export function prefersReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Draws on every animation frame, with the player advanced right before. Note, beat and frame
 * callbacks have then all run by the time `draw` paints what they changed, whenever they were
 * subscribed; left to its own loop, the player might run after the page has drawn and every
 * reaction would show a frame late. Returns the function that stops the drawing and hands the
 * player its own loop back.
 */
export function drawWithPlayer(player, draw) {
  player.setAutoUpdate(false);
  let frame = requestAnimationFrame(function loop() {
    frame = requestAnimationFrame(loop);
    player.update();
    draw();
  });
  return () => {
    cancelAnimationFrame(frame);
    player.setAutoUpdate(true);
  };
}

/**
 * Makes a button play a note for as long as it is pressed, with a pointer or with Enter or
 * Space. The pointer is captured, so the note also ends when the finger slides off the pad, and
 * `aria-pressed` on the element follows the press (style the pressed look on that attribute:
 * `:active` does not cover the keyboard). Returns the function that undoes it.
 *
 * Give the button a name that stays the same (`aria-label="Kick pad"`): a name with a counter
 * in it is read out again on every hit.
 */
export function drumPad(element, player, note) {
  let pressed = false;
  const press = (down) => {
    if (down === pressed) return;
    pressed = down;
    element.setAttribute('aria-pressed', String(down));
    player.trigger({ type: down ? 'noteOn' : 'noteOff', note });
  };
  const release = () => press(false);
  const isKey = (event) => event.key === ' ' || event.key === 'Enter';
  const listeners = {
    pointerdown(event) {
      if (event.button !== 0) return;
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // A pointer that is already gone: pointerup or pointercancel still ends the note.
      }
      press(true);
    },
    pointerup: release,
    pointercancel: release,
    lostpointercapture: release,
    keydown(event) {
      if (!isKey(event) || event.altKey || event.ctrlKey || event.metaKey) return;
      // Also for the repeats of a held key: the button must not click, nor the page scroll.
      event.preventDefault();
      press(true);
    },
    keyup(event) {
      if (isKey(event)) release();
    },
    blur: release,
    // A long press on a touch screen is a long note, not a request for the menu.
    contextmenu: (event) => event.preventDefault(),
  };
  element.setAttribute('aria-pressed', 'false');
  for (const type in listeners) element.addEventListener(type, listeners[type]);
  return () => {
    release();
    for (const type in listeners) element.removeEventListener(type, listeners[type]);
  };
}

/**
 * Space plays and pauses, wherever the focus is, except on something that uses the key itself
 * (buttons, pads, sliders, the code editor). Returns the function that removes the shortcut.
 */
export function spaceToggles(player) {
  const onKey = (event) => {
    if (event.code !== 'Space' || event.defaultPrevented || event.repeat) return;
    if (event.target instanceof Element && event.target.closest('button, input, textarea, select, a, summary, [contenteditable]')) return;
    event.preventDefault();
    toggleMusic(player);
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}
