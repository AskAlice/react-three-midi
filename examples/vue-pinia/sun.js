// The sun on the horizon: a disc cut into stripes that get thinner towards the floor, with the
// night showing between them. Only the shapes are made here; KitScene.vue declares the meshes.
import { Shape, ShapeGeometry } from 'three';

const RADIUS = 9;
// How much of the sun's lower half shows above the floor, as a fraction of its radius.
const DIP = 0.3;
const COLORS = ['#ffd23f', '#ffc04a', '#ffab5c', '#ff9670', '#ff8389', '#ff74a0', '#ff69b4', '#e85cb8', '#c44fbb'];

/** How high the centre of the sun stands above the floor. */
export const SUN_HEIGHT = DIP * RADIUS;

/** One horizontal slice of a disc, between two heights. */
function discBand(from, to) {
  const steps = 12;
  const shape = new Shape();
  for (let step = 0; step <= steps; step++) {
    const y = from + ((to - from) * step) / steps;
    const x = Math.sqrt(Math.max(0, RADIUS * RADIUS - y * y));
    if (step === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let step = steps; step >= 0; step--) {
    const y = from + ((to - from) * step) / steps;
    shape.lineTo(-Math.sqrt(Math.max(0, RADIUS * RADIUS - y * y)), y);
  }
  return new ShapeGeometry(shape);
}

/** The stripes, top first: `[{ color, geometry }]`. Whoever makes them disposes of the geometries. */
export function sunBands() {
  const slice = ((1 + DIP) * RADIUS) / COLORS.length;
  return COLORS.map((color, index) => {
    const top = RADIUS - slice * index;
    const gap = slice * 0.08 * index;
    return { color, geometry: discBand(top - slice + gap, top) };
  });
}
