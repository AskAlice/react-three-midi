import { OrbitControls, Stats } from '@react-three/drei';
import { Canvas, useFrame } from '@react-three/fiber';
import { Suspense } from 'react';
import { MidiFrameSync } from 'react-three-midi/r3f';
import { MidiProvider } from 'react-three-midi/react';
import Crystal from './Crystal';
import Hud from './Hud';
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

/** Orbit freely, but always from the same height. */
function Camera() {
  useFrame(({ camera }) => {
    camera.position.y = 18;
  });
  return (
    <OrbitControls
      makeDefault
      enableDamping
      dampingFactor={0.5}
      rotateSpeed={2}
      minDistance={15}
      maxDistance={80}
      minPolarAngle={-Math.PI * 2}
      maxPolarAngle={Math.PI * 2}
    />
  );
}

export default function App() {
  const weaver = useScene((state) => state.weaver);
  const stats = useScene((state) => state.stats);

  return (
    <MidiProvider player={player}>
      <div className="stage">
        {/* `linear` keeps the look the scene was made with: tone-mapped, without sRGB encoding. */}
        {/* Capped at 1.5x: on a high-density display the wire landscape is fill-rate bound, and the
            extra pixels are not visible on lines this thin. */}
        <Canvas linear dpr={[1, 1.5]} camera={{ position: [0, 0, 8] }}>
          {/* Run MIDI callbacks inside the render loop, right before each frame is drawn. */}
          <MidiFrameSync />
          <ambientLight intensity={Math.PI} />
          <pointLight position={[10, 10, 10]} intensity={Math.PI} decay={0} />
          <Camera />
          {stats && <Stats />}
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
      </div>
      <Hud />
    </MidiProvider>
  );
}
