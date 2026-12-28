import { Config } from '@stencil/core';

export const config: Config = {
  namespace: 'midi-library',
  // The Rust core is embedded in src/midi/wasm-bytes.ts by `npm run build:wasm`, which the
  // npm scripts run first, so nothing here needs to know about WebAssembly.
  outputTargets: [
    { type: 'dist', esmLoaderPath: '../loader' },
    { type: 'dist-custom-elements', customElementsExportBehavior: 'auto-define-custom-elements', externalRuntime: false },
    // Writes a readme.md next to each component from its doc comments.
    { type: 'docs-readme' },
  ],
};
