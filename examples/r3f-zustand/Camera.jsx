import { OrbitControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { onStage } from './stage';
import { useScene } from './store';

/** Where the camera starts. On an upright phone it stands further back: the walker is as tall on screen as the screen is. */
export const cameraStart = () => (window.innerHeight > window.innerWidth ? [10, 18, 16] : [0, 0, 8]);

// The share of the canvas height the walker needs to be seen whole.
const ROOM = 0.75;

/**
 * How much of the canvas is covered from the left and from the bottom: by the control strip, and
 * by the open code panel, which is a column on the left of a wide screen and a sheet along the
 * bottom of a narrow one.
 */
function covered(covers, width, height) {
  let left = 0;
  let bottom = 0;
  for (const cover of covers) {
    const box = cover.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue; // hidden
    if (box.width >= width * 0.9) bottom = Math.max(bottom, height - box.top);
    else if (box.left < width / 2) left = Math.max(left, box.right);
  }
  // Something that leaves next to nothing is not worth squeezing the picture for.
  return { left: left > width * 0.7 ? 0 : left, bottom: bottom > height * 0.75 ? 0 : bottom };
}

/** Orbit freely, but always from the same height, and with the walker in the part of the picture that nothing lies over. */
export default function Camera() {
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const panel = useScene((state) => state.panel);

  // The code in the panel may zoom it: see stage.js.
  useEffect(() => onStage({ camera }), [camera]);

  useFrame(({ camera }) => {
    camera.position.y = 18;
  });

  // The camera looks at the walker, which puts her in the middle of the canvas: half under the
  // open code panel, her feet under the strip. Shifting the view, not the camera, centres her
  // in what is left, and orbiting still turns around her.
  useEffect(() => {
    const covers = [document.querySelector('.strip'), panel].filter(Boolean);
    const frame = () => {
      const { width, height } = size;
      const { left, bottom } = covered(covers, width, height);
      if (left === 0 && bottom === 0) {
        camera.clearViewOffset();
      } else {
        // Where she should stand, and how much smaller: the panel as a sheet on a phone leaves
        // less than half the height, and she is as tall as the picture.
        const centreX = (left + width) / 2;
        const centreY = (height - bottom) / 2;
        const scale = Math.min(1, (height - bottom) / (height * ROOM));
        // A view that is larger than the full picture shows more of the scene: a zoom that
        // leaves `camera.zoom` to the code in the panel.
        camera.setViewOffset(width, height, width / 2 - centreX / scale, height / 2 - centreY / scale, width / scale, height / scale);
      }
      camera.updateProjectionMatrix();
    };
    // An element that is shown or hidden changes size too, so this also sees the panel open and close.
    const observer = new ResizeObserver(frame);
    for (const cover of covers) observer.observe(cover);
    frame();
    return () => {
      observer.disconnect();
      camera.clearViewOffset();
      camera.updateProjectionMatrix();
    };
  }, [camera, size, panel]);

  return <OrbitControls makeDefault enableDamping dampingFactor={0.5} rotateSpeed={2} minDistance={15} maxDistance={80} />;
}
