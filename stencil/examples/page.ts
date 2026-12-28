// What the two scene pages share: the loop that runs the player and draws, and the notice that
// says what is loading or what went wrong.
import type { MidiPlayer } from '@askalice/midi-library';

/**
 * Runs the player from the page's own render loop instead of from the player's: on every frame
 * the player first hands out the notes and beats and runs the frame callbacks of whoever
 * subscribed (the code in the panel), and `draw` then paints what they changed. The other way
 * round, the picture would always be a frame behind the music.
 *
 * Returns the function that stops the loop and lets the player run itself again.
 */
export function drawWithPlayer(player: MidiPlayer, draw: () => void): () => void {
  player.setAutoUpdate(false);
  let frame = 0;
  const step = (): void => {
    // Asked for first, so that a frame that fails is not the last one.
    frame = requestAnimationFrame(step);
    player.update();
    draw();
  };
  frame = requestAnimationFrame(step);
  return () => {
    cancelAnimationFrame(frame);
    player.setAutoUpdate(true);
  };
}

/**
 * Keeps the open code panel clear of the control strip, however many rows the strip has at this
 * width: the panel ends at `--livecode-bottom` above the bottom edge of the window.
 * Returns the function that stops watching.
 */
export function panelAbove(strip: Element | null): () => void {
  if (!strip) return () => {};
  const root = document.documentElement;
  const observer = new ResizeObserver(() => {
    root.style.setProperty('--livecode-bottom', `${Math.ceil(strip.getBoundingClientRect().height) + 8}px`);
  });
  observer.observe(strip);
  return () => {
    observer.disconnect();
    root.style.removeProperty('--livecode-bottom');
  };
}

/** The message over the scene. */
export interface PageNotice {
  /** Says what the page is waiting for. */
  loading(text: string): void;
  /** Says what went wrong, with the reason the browser or the loader gave. It stays until closed. */
  error(title: string, error: unknown): void;
  /** Takes the loading text away. An error stays: it is for the visitor to close. */
  clear(): void;
}

/** Makes `element` (empty, and hidden while there is nothing to say) the page's notice. */
export function pageNotice(element: HTMLElement): PageNotice {
  let failed = false;
  const show = (role: 'status' | 'alert', children: Array<HTMLElement | string>): void => {
    // The role first: a screen reader announces what is put into a live region, not the region.
    element.setAttribute('role', role);
    element.dataset.kind = role === 'alert' ? 'error' : 'loading';
    element.replaceChildren(...children);
    element.hidden = false;
  };
  const hide = (): void => {
    element.hidden = true;
    element.replaceChildren();
  };
  return {
    loading(text) {
      if (failed) return;
      const line = document.createElement('p');
      line.textContent = text;
      show('status', [line]);
    },
    error(title, error) {
      failed = true;
      console.error(error);
      const heading = document.createElement('p');
      heading.className = 'notice-title';
      heading.textContent = title;
      const reason = document.createElement('p');
      reason.className = 'notice-reason';
      reason.textContent = error instanceof Error ? error.message : String(error);
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'notice-close';
      close.textContent = 'Close';
      close.addEventListener('click', () => {
        failed = false;
        hide();
      });
      show('alert', [heading, reason, close]);
    },
    clear() {
      if (!failed) hide();
    },
  };
}
