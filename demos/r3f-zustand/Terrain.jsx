import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import { useMidiAction, useMidiPlayer } from 'react-three-midi/react';
import { DataTexture, NearestFilter, RedFormat, UnsignedByteType, Vector2 } from 'three';
import { terrainVertexChunks } from './terrainShader';

const WIDTH = 1000;
const LENGTH = 5000;
const COLUMNS = 200;
const ROWS = 1000;
const BINS = 1024;
const SNARE = 40;

const chunks = terrainVertexChunks({ width: WIDTH, length: LENGTH, columns: COLUMNS, rows: ROWS, bins: BINS });

/** A repeatable pseudo-random number in [0, 1000) for a given input. */
function scatter(value) {
  const s = Math.sin(value * 12.9898) * 43758.5453;
  return (s - Math.floor(s)) * 1000;
}

export default function Terrain() {
  const player = useMidiPlayer();

  const { uniforms, spectrum } = useMemo(() => {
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
        uRoughness: { value: 1.3 },
      },
    };
  }, []);
  useEffect(() => () => spectrum.dispose(), [spectrum]);

  // Every snare hit throws the landscape into a new, rougher shape. The shape depends only on
  // when in the song the hit is, so seeking back shows the same landscape again.
  useMidiAction(SNARE, ({ event }) => {
    uniforms.uSeed.value.set(scatter(event.time), scatter(event.time + 1));
    uniforms.uRoughness.value = 1.7;
  });

  // The only per-frame work left on the CPU: hand this frame's spectrum (1 KB) to the shader.
  useFrame(() => {
    const data = player.audio.frequency;
    spectrum.image.data.set(data.length > BINS ? data.subarray(0, BINS) : data);
    spectrum.needsUpdate = true;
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
