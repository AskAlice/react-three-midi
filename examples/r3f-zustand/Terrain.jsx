import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import { DataTexture, NearestFilter, RedFormat, UnsignedByteType, Vector2 } from 'three';
import { calm, onStage } from './stage';
import { terrainVertexChunks } from './terrainShader';

const WIDTH = 1000;
const LENGTH = 5000;
const COLUMNS = 200;
const ROWS = 1000;
const BINS = 1024;
// The landscape at rest, and how slowly it follows for a visitor who asked for less motion.
const ROUGHNESS = 1.3;
const CALM_SECONDS = 0.5;

const chunks = terrainVertexChunks({ width: WIDTH, length: LENGTH, columns: COLUMNS, rows: ROWS, bins: BINS });

export default function Terrain() {
  const { uniforms, spectrum, terrain } = useMemo(() => {
    const texture = new DataTexture(new Uint8Array(BINS), BINS, 1, RedFormat, UnsignedByteType);
    texture.minFilter = texture.magFilter = NearestFilter;
    texture.needsUpdate = true;
    return {
      spectrum: texture,
      uniforms: {
        uSpectrum: { value: texture },
        // Where in the endless noise field the landscape is cut from.
        uSeed: { value: new Vector2(300, 300) },
        uRestSeed: { value: new Vector2(400, 400) },
        uRoughness: { value: ROUGHNESS },
      },
      // What the landscape is asked to be: the frame loop below hands it to the shader.
      terrain: { seed: new Vector2(300, 300), roughness: ROUGHNESS },
    };
  }, []);
  useEffect(() => () => spectrum.dispose(), [spectrum]);

  // The landscape has no opinion about the music. The code in reactions.js writes its seed, its
  // roughness and the heights of its bars (the bytes of the texture).
  useEffect(() => onStage({ terrain, bars: spectrum.image.data }), [terrain, spectrum]);

  // The only per-frame work left on the CPU: a few uniforms, and the bars (1 KB). <MidiFrameSync />
  // has run the code's frame callbacks by now, so what they wrote is drawn in this same frame.
  useFrame((_, delta) => {
    spectrum.needsUpdate = true;
    if (calm()) {
      // Less motion: the landscape keeps the shape it has, and swells slowly where it would snap.
      const step = 1 - Math.exp(-delta / CALM_SECONDS);
      uniforms.uRoughness.value += (terrain.roughness - uniforms.uRoughness.value) * step;
    } else {
      uniforms.uSeed.value.copy(terrain.seed);
      uniforms.uRoughness.value = terrain.roughness;
    }
  });

  const patch = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${chunks.declarations}`)
      .replace('#include <begin_vertex>', chunks.displace);
  };

  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[WIDTH, LENGTH, COLUMNS, ROWS]} />
      <meshBasicMaterial wireframe color="hotpink" onBeforeCompile={patch} />
    </mesh>
  );
}
