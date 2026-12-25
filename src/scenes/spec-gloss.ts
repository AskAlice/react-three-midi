import { Color, LinearSRGBColorSpace, SRGBColorSpace, type MeshStandardMaterialParameters } from 'three';
import type { GLTFLoader, GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js';

const NAME = 'KHR_materials_pbrSpecularGlossiness';

/**
 * three.js removed the specular-glossiness glTF extension in r147, and these Sketchfab exports
 * still use it. Without this the models load with no diffuse texture and fully metallic.
 * The plugin maps the extension onto MeshStandardMaterial: diffuse becomes base colour,
 * glossiness becomes inverse roughness.
 */
export function withSpecGloss(loader: GLTFLoader): GLTFLoader {
  loader.register((parser: GLTFParser) => ({
    name: NAME,
    extendMaterialParams(index: number, params: MeshStandardMaterialParameters): Promise<unknown> {
      const extension = parser.json.materials[index].extensions?.[NAME];
      if (!extension) return Promise.resolve();
      const [r, g, b, a] = extension.diffuseFactor ?? [1, 1, 1, 1];
      params.color = new Color().setRGB(r, g, b, LinearSRGBColorSpace);
      params.opacity = a;
      params.metalness = 0;
      params.roughness = 1 - (extension.glossinessFactor ?? 1);
      if (!extension.diffuseTexture) return Promise.resolve();
      return parser.assignTexture(params, 'map', extension.diffuseTexture, SRGBColorSpace);
    },
  }));
  return loader;
}
