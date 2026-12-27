import { Stats } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { Component, Suspense, useState } from 'react';
import { MidiFrameSync } from 'react-three-midi/r3f';
import { MidiProvider } from 'react-three-midi/react';
import Camera, { cameraStart } from './Camera';
import Crystal from './Crystal';
import Hud from './Hud';
import LiveCode from './LiveCode';
import SciFiGirl from './SciFiGirl';
import { player, useScene } from './store';
import Terrain from './Terrain';
import Weaver from './Weaver';

const CRYSTALS = [
  [150, 0, -120],
  [-30, 0, -40],
  [85, 0, -260],
  [150, 0, 680],
  [-100, 0, 560],
  [-64, 0, 460],
  [-80, 0, 160],
  [54, 0, 380],
];

const PICTURE = 'A figure walks through a wire landscape at night, among crystals and stars. Her colours and the land follow the drums.';

/** Marks the canvas as the picture it is. Drag to look around. */
function describe({ gl }) {
  gl.domElement.setAttribute('role', 'img');
  gl.domElement.setAttribute('aria-label', PICTURE);
}

/**
 * Whatever goes wrong inside the canvas (no WebGL, a model that does not load) arrives here:
 * react-three-fiber throws it on to the React tree around `<Canvas>`. The curtain in the HUD
 * says what it was.
 */
class SceneBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    useScene.setState({ failure: error });
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export default function App() {
  const weaver = useScene((state) => state.weaver);
  const stats = useScene((state) => state.stats);
  // Once: a new array on every render would make fiber place the camera again.
  const [start] = useState(cameraStart);

  return (
    <MidiProvider player={player}>
      <main>
        <h1 className="visually-hidden">Night walk, with react-three-fiber and zustand</h1>
        <div className="stage">
          <SceneBoundary>
            {/* `linear` keeps the look the scene was made with: tone-mapped, without sRGB encoding. */}
            {/* Capped at 1.5x: on a high-density display the wire landscape is fill-rate bound, and the
                extra pixels are not visible on lines this thin. */}
            <Canvas linear dpr={[1, 1.5]} camera={{ position: start }} onCreated={describe}>
              {/* Run MIDI callbacks inside the render loop, right before each frame is drawn. The code in
                  the panel relies on it: what its frame callbacks change is in the very next picture. */}
              <MidiFrameSync />
              <ambientLight intensity={Math.PI} />
              <pointLight position={[10, 10, 10]} intensity={Math.PI} decay={0} />
              <Camera />
              {/* Top right, under the link back: the top left corner belongs to the code panel's button. */}
              {stats && <Stats className="frame-rate" />}
              <Suspense fallback={null}>
                <SciFiGirl position={[-10, 0, 0]} />
                <Terrain />
                {CRYSTALS.map((position) => (
                  <Crystal key={position.join()} position={position} />
                ))}
              </Suspense>
              {weaver && (
                <Suspense fallback={null}>
                  <group scale={0.15}>
                    <Weaver />
                  </group>
                </Suspense>
              )}
            </Canvas>
          </SceneBoundary>
        </div>
        {/* What the music does to the scene: the code in reactions.js, in a panel where it can be changed. */}
        <LiveCode />
        <Hud />
      </main>
    </MidiProvider>
  );
}
