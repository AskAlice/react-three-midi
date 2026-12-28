// Builds and serves the examples in examples/. They import `@askalice/midi-library` by name, which resolves
// through this package's own `exports` to the build in dist/, exactly as it would for an app
// that installed the package. So the package has to be built first (`npm run build`).
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

// The song and its drum part are shared with the examples at the repository root.
const MEDIA: Record<string, { file: string; type: string }> = {
  'media/drums.mid': { file: here('../examples/shared/drums.mid'), type: 'audio/midi' },
  'media/tesselated.mp3': { file: here('../examples/shared/tesselated.mp3'), type: 'audio/mpeg' },
};

/** Makes the shared media available under media/, where the pages point their <midi-player>. */
function media(): Plugin {
  return {
    name: 'shared-media',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const entry = MEDIA[(request.url ?? '').split('?')[0].replace(/^\//, '')];
        if (!entry) return next();
        const { size } = statSync(entry.file);
        response.setHeader('Content-Type', entry.type);
        // Byte ranges, as a static host gives them. Without them a browser takes the length of
        // the song for a guess, and cannot seek back in it once it has played to the end.
        response.setHeader('Accept-Ranges', 'bytes');
        const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
        if (!range || (!range[1] && !range[2])) {
          response.setHeader('Content-Length', size);
          createReadStream(entry.file).pipe(response);
          return;
        }
        // "500-" is from there to the end, "-500" the last 500 bytes.
        const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        if (start > end) {
          response.statusCode = 416;
          response.setHeader('Content-Range', `bytes */${size}`);
          response.end();
          return;
        }
        response.statusCode = 206;
        response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
        response.setHeader('Content-Length', end - start + 1);
        createReadStream(entry.file, { start, end }).pipe(response);
      });
    },
    generateBundle() {
      for (const [fileName, entry] of Object.entries(MEDIA)) this.emitFile({ type: 'asset', fileName, source: readFileSync(entry.file) });
    },
  };
}

export default defineConfig({
  root: here('./examples'),
  // Relative, so the built pages work from any folder: they are published under web-components/.
  base: './',
  // The 3D models, also shared with the root.
  publicDir: here('../public'),
  plugins: [media()],
  server: {
    port: 3333,
    // The pages import the code panel from the examples at the repository root
    // (examples/shared/livecode.js). That folder is outside this package, so the dev server
    // is told that it may serve it.
    fs: { allow: [here('.'), here('../examples/shared')] },
  },
  build: {
    outDir: here('./www'),
    emptyOutDir: true,
    // `assets/` holds the 3D models, so keep the bundler's own output out of it.
    assetsDir: 'static',
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      input: ['index', 'night-walk', 'monoliths', 'piano-roll'].map((page) => here(`./examples/${page}.html`)),
    },
  },
});
