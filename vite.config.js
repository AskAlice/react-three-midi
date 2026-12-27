import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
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

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.mid': 'audio/midi',
  '.mp3': 'audio/mpeg',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.bin': 'application/octet-stream',
  '.gltf': 'model/gltf+json',
};

/**
 * The gallery links to the Stencil examples under web-components/. A deploy copies them there
 * (`npm run build:pages`); while developing and previewing they are served straight from
 * stencil/www, once that has been built with `npm run build:stencil`.
 */
function webComponentDemos() {
  const root = fromRoot('./stencil/www');
  const serve = (request, response, next) => {
    let path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = join(root, normalize(path));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) return next();
    response.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
    createReadStream(file).pipe(response);
  };
  const mount = (server) => {
    for (const prefix of new Set(['/web-components', `${server.config.base}web-components`])) server.middlewares.use(prefix, serve);
  };
  return { name: 'web-component-demos', configureServer: mount, configurePreviewServer: mount };
}

export default defineConfig(({ mode }) => ({
  base: mode === 'pages' ? PAGES_BASE : '/',
  // One config serves every example. React and Solid both compile JSX, so each is limited to its folder.
  plugins: [
    react({ include: /examples\/r3f-zustand\/.*\.jsx$/ }),
    solid({ include: /examples\/solid\/.*\.jsx$/ }),
    vue({ ...templateCompilerOptions }),
    svelte(),
    webComponentDemos(),
  ],
  resolve: {
    // The examples import the library the way an app would import the published package.
    alias: [
      { find: /^react-three-midi$/, replacement: fromRoot('./src/index.ts') },
      { find: /^react-three-midi\/(.+)$/, replacement: fromRoot('./src/$1.ts') },
    ],
  },
  build: {
    // `public/assets` holds the 3D models, so keep the bundler's own output out of `assets/`.
    assetsDir: 'static',
    // three.js, and the Angular example's just-in-time compiler, are larger than Vite's default threshold.
    chunkSizeWarningLimit: 1100,
    rolldownOptions: {
      input: {
        index: fromRoot('./index.html'),
        'r3f-zustand': fromRoot('./examples/r3f-zustand/index.html'),
        'vue-pinia': fromRoot('./examples/vue-pinia/index.html'),
        svelte: fromRoot('./examples/svelte/index.html'),
        solid: fromRoot('./examples/solid/index.html'),
        angular: fromRoot('./examples/angular/index.html'),
        vanilla: fromRoot('./examples/vanilla/index.html'),
      },
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
}));
