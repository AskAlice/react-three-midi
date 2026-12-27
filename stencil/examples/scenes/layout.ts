// What the two scenes share about the page around them: which part of the canvas is in plain
// view, and whether the visitor asked for less motion.

/** A rectangle of a canvas, in CSS pixels from its top left corner. */
export interface FreeArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Works out the part of a canvas that nothing lies over, and writes it to `free`. The elements
 * in `covers` take a band from the top or the bottom when they are as wide as the canvas (the
 * control strip, the code panel as a sheet on a phone) and a column from a side when they are
 * tall (the code panel on a wide screen). Anything smaller, or hidden, takes nothing.
 */
export function freeArea(canvas: HTMLCanvasElement, covers: Iterable<Element>, free: FreeArea): FreeArea {
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  const box = canvas.getBoundingClientRect();
  free.left = 0;
  free.top = 0;
  free.right = width;
  free.bottom = height;
  for (const cover of covers) {
    const rect = cover.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue; // hidden
    const left = Math.max(0, rect.left - box.left);
    const right = Math.min(width, rect.right - box.left);
    const top = Math.max(0, rect.top - box.top);
    const bottom = Math.min(height, rect.bottom - box.top);
    if (right - left >= width * 0.9) {
      if (top + bottom > height) free.bottom = Math.min(free.bottom, top);
      else free.top = Math.max(free.top, bottom);
    } else if (bottom - top >= height * 0.5) {
      if (left + right < width) free.left = Math.max(free.left, right);
      else free.right = Math.min(free.right, left);
    }
  }
  // Something that leaves next to nothing is not worth squeezing the picture for.
  if (free.right - free.left < width * 0.3) {
    free.left = 0;
    free.right = width;
  }
  if (free.bottom - free.top < height * 0.25) {
    free.top = 0;
    free.bottom = height;
  }
  return free;
}

const lessMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

/** True for a visitor who asked their system for less motion. Asked again each time: the setting can change. */
export function prefersReducedMotion(): boolean {
  return lessMotion?.matches ?? false;
}
