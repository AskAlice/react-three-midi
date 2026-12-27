// Keeps the four blocks in the picture. A narrow canvas sees less to the sides, so the camera
// steps back on a phone; and the picture is centred in the part of the canvas that nothing lies
// over: the strip of controls along the bottom, the code panel when it is open.
import { useTres } from '@tresjs/core';
import { onMounted, onUnmounted, shallowRef } from 'vue';

const DEGREES = Math.PI / 180;
export const FIELD_OF_VIEW = 42;
// The camera looks at the middle of the blocks from a little above the floor: low enough to keep
// the far end of the floor, and the sun that stands on it, inside the picture.
const TARGET_HEIGHT = 2.4;
const ELEVATION = 10.5 * DEGREES;
const DISTANCE = 27;
// Half the width that has to stay in view at the blocks: the four of them and some air.
const HALF_WIDTH = 7.5;

/**
 * @param {import('vue').ShallowRef<import('three').PerspectiveCamera | undefined>} camera
 *   The template ref of the scene's `<TresPerspectiveCamera>`.
 * @returns {{ distance: import('vue').ShallowRef<number>, place: () => void, avoid: (element: Element) => void }}
 *   `distance` is how far the camera stands from the blocks; `place()` puts the camera where it
 *   belongs again; `avoid(element)` keeps the picture clear of an element that lies over the canvas.
 */
export function useFraming(camera) {
  const canvas = useTres().renderer.domElement;
  const covers = new Set();
  // The part of the canvas that nothing covers, in pixels from its top left corner. One object, reused.
  const free = { left: 0, top: 0, right: 0, bottom: 0 };
  const distance = shallowRef(DISTANCE);

  /** Works out `free`: the canvas, less the bands and columns that the covering elements take from its edges. */
  const measure = (width, height) => {
    const box = canvas.getBoundingClientRect();
    free.left = 0;
    free.top = 0;
    free.right = width;
    free.bottom = height;
    for (const cover of covers) {
      const rect = cover.getBoundingClientRect();
      const left = Math.max(0, rect.left - box.left);
      const right = Math.min(width, rect.right - box.left);
      const top = Math.max(0, rect.top - box.top);
      const bottom = Math.min(height, rect.bottom - box.top);
      if (right - left >= width * 0.9) {
        // As wide as the canvas: a band along the bottom (the strip, the panel as a sheet) or the top.
        if (top + bottom > height) free.bottom = Math.min(free.bottom, top);
        else free.top = Math.max(free.top, bottom);
      } else if (bottom - top >= height * 0.5) {
        // Tall: a column on the left (the panel on a wide screen) or on the right.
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
  };

  const place = () => {
    const view = camera.value;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!view || !width || !height) return;
    measure(width, height);
    view.aspect = width / height;
    const reach = Math.tan((FIELD_OF_VIEW / 2) * DEGREES) * ((free.right - free.left) / height);
    const away = Math.max(DISTANCE, HALF_WIDTH / reach);
    view.position.set(0, TARGET_HEIGHT + Math.sin(ELEVATION) * away, Math.cos(ELEVATION) * away);
    view.lookAt(0, TARGET_HEIGHT, 0);
    // Centre the picture in the free part instead of in the canvas.
    const shiftX = (free.left + free.right - width) / 2;
    const shiftY = (free.top + free.bottom - height) / 2;
    if (shiftX !== 0 || shiftY !== 0) view.setViewOffset(width, height, -shiftX, -shiftY, width, height);
    else view.clearViewOffset();
    view.updateProjectionMatrix();
    distance.value = away;
  };

  // The same observer watches the canvas and what covers it: an element that is shown or hidden
  // changes size too.
  const observer = new ResizeObserver(place);
  const avoid = (element) => {
    covers.add(element);
    observer.observe(element);
  };
  onMounted(() => {
    observer.observe(canvas);
    const strip = document.querySelector('.strip');
    if (strip) avoid(strip);
    place();
  });
  onUnmounted(() => observer.disconnect());

  return { distance, place, avoid };
}
