import { Config } from '@stencil/core';

export const config: Config = {
  namespace: 'midi3d',
  globalStyle: 'src/global/app.css',
  // The Rust core is embedded in src/midi/wasm-bytes.ts by `npm run build:wasm`, which the
  // npm scripts run first, so nothing here needs to know about WebAssembly.
  outputTargets: [
    { type: 'dist', esmLoaderPath: '../loader' },
    { type: 'dist-custom-elements', customElementsExportBehavior: 'auto-define-custom-elements', externalRuntime: false },
    // Writes a readme.md next to each component from its doc comments.
    { type: 'docs-readme' },
    {
      type: 'www',
      serviceWorker: null,
      copy: [
        { src: 'night-walk.html' },
        { src: 'monoliths.html' },
        { src: 'piano-roll.html' },
        { src: '../public/assets', dest: 'assets' },
        { src: '../public/media', dest: 'media' },
        { src: '../public/favicon.svg', dest: 'favicon.svg' },
        { src: '../public/manifest.json', dest: 'manifest.json' },
        { src: '../public/robots.txt', dest: 'robots.txt' },
      ],
    },
  ],
  devServer: { port: 3333, openBrowser: false },
};
