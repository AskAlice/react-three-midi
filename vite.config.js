import { fileURLToPath } from 'node:url';
import { templateCompilerOptions } from '@tresjs/core';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import react from '@vitejs/plugin-react';
import vue from '@vitejs/plugin-vue';
import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

const fromRoot = (path) => fileURLToPath(new URL(path, import.meta.url));

// `vite build --mode pages` builds for https://askalice.github.io/react-three-midi/.
const PAGES_BASE = '/react-three-midi/';

export default defineConfig(({ mode }) => ({
  base: mode === 'pages' ? PAGES_BASE : '/',
  // One config serves every demo. React and Solid both compile JSX, so each is limited to its folder.
  plugins: [
    react({ include: /demos\/r3f-zustand\/.*\.jsx$/ }),
    solid({ include: /demos\/solid\/.*\.jsx$/ }),
    vue({ ...templateCompilerOptions }),
    svelte(),
  ],
  resolve: {
    // The demos import the library the way an app would import the published package.
    alias: [
      { find: /^react-three-midi$/, replacement: fromRoot('./src/index.ts') },
      { find: /^react-three-midi\/(.+)$/, replacement: fromRoot('./src/$1.ts') },
    ],
  },
  build: {
    // `public/assets` holds the 3D models, so keep the bundler's own output out of `assets/`.
    assetsDir: 'static',
    // three.js, and the Angular demo's just-in-time compiler, are larger than Vite's default threshold.
    chunkSizeWarningLimit: 1100,
    rolldownOptions: {
      input: {
        index: fromRoot('./index.html'),
        'r3f-zustand': fromRoot('./demos/r3f-zustand/index.html'),
        'vue-pinia': fromRoot('./demos/vue-pinia/index.html'),
        svelte: fromRoot('./demos/svelte/index.html'),
        solid: fromRoot('./demos/solid/index.html'),
        angular: fromRoot('./demos/angular/index.html'),
        vanilla: fromRoot('./demos/vanilla/index.html'),
      },
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
}));
