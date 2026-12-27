// Vertex-shader source for the terrain. Everything that used to be computed on the CPU and
// uploaded every frame (five octaves of noise for 200,000 vertices, spectrum bars on every third
// one) now runs on the GPU; JavaScript only changes a few uniforms.

// 2D simplex noise, from https://github.com/stegu/webgl-noise
// Copyright (C) 2011 Ashima Arts (Ian McEwan) and Stefan Gustavson. MIT License:
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software
// and associated documentation files (the "Software"), to deal in the Software without restriction,
// including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
// BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
const NOISE = /* glsl */ `
vec3 terrainMod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 terrainMod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 terrainPermute(vec3 x) { return terrainMod289(((x * 34.0) + 10.0) * x); }

float terrainNoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = terrainMod289(i);
  vec3 p = terrainPermute(terrainPermute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}
`;

export interface TerrainGrid {
  width: number;
  length: number;
  columns: number;
  rows: number;
  bins: number;
}

export function terrainVertexChunks({ width, length, columns, rows, bins }: TerrainGrid): { declarations: string; displace: string } {
  const f = (value: number): string => value.toFixed(1);
  const height = /* glsl */ `
uniform sampler2D uSpectrum;
uniform vec2 uSeed;
uniform vec2 uRestSeed;
uniform float uRoughness;

// Five octaves, each twice as fine as the last. Roughness above 1 makes the fine ones dominate.
float terrainOctaves(vec2 p, float r) {
  return (
    terrainNoise(p / 100.0) +
    terrainNoise((p + vec2(200.0, 0.0)) / 50.0) * r +
    terrainNoise((p + vec2(400.0, 0.0)) / 25.0) * r * r +
    terrainNoise((p + vec2(600.0, 0.0)) / 12.5) * r * r * r +
    terrainNoise((p + vec2(800.0, 0.0)) / 6.25) * r * r * r * r
  ) / 2.0;
}

float terrainHeight(vec3 position) {
  // Column and row of this vertex in the grid.
  vec2 cell = floor(vec2(
    (position.x + ${f(width / 2)}) / ${f(width / columns)},
    (${f(length / 2)} - position.y) / ${f(length / rows)}
  ) + 0.5);
  // Every third vertex in both directions is a spectrum bar standing on the resting landscape:
  // frequency runs across the plane, and the same spectrum repeats along it.
  float height;
  if (mod(cell.x, 3.0) < 0.5 && mod(cell.y, 3.0) < 0.5) {
    float level = texture2D(uSpectrum, vec2((cell.x + 0.5) / ${f(bins)}, 0.5)).r * 255.0;
    height = terrainOctaves(cell + uRestSeed, 1.3) + level / 30.0;
  } else {
    height = terrainOctaves(cell + uSeed, uRoughness);
  }
  return height;
}
`;
  return {
    declarations: NOISE + height,
    displace: 'vec3 transformed = vec3(position.xy, terrainHeight(position));',
  };
}
