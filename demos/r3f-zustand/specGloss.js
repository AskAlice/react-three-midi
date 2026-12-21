import { Color, LinearSRGBColorSpace, SRGBColorSpace } from 'three';

const NAME = 'KHR_materials_pbrSpecularGlossiness';

/**
 * three.js removed the specular-glossiness glTF extension in r147, and these Sketchfab exports
 * still use it. Without this the models load with no diffuse texture and fully metallic.
 * The plugin maps the extension onto MeshStandardMaterial: diffuse becomes base colour,
 * glossiness becomes inverse roughness. Pass it as the `extendLoader` argument of `useGLTF`.
 */
export function withSpecGloss(loader) {
  loader.register((parser) => ({
    name: NAME,
    extendMaterialParams(index, params) {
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
}
