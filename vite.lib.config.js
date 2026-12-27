// Builds the library in `src/` into `lib/`, one file per entry point, for publishing.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const entries = ['index', 'react', 'r3f', 'zustand', 'vue', 'pinia', 'svelte', 'solid', 'angular'];

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'lib',
    target: 'es2022',
    minify: false,
    sourcemap: true,
    lib: {
      entry: Object.fromEntries(entries.map((name) => [name, fileURLToPath(new URL(`./src/${name}.ts`, import.meta.url))])),
      formats: ['es'],
    },
    rolldownOptions: {
      // Frameworks and stores are the host application's, never bundled.
      external: [/^react($|\/)/, /^@react-three\//, /^zustand($|\/)/, /^vue($|\/)/, /^pinia($|\/)/, /^svelte($|\/)/, /^solid-js($|\/)/, /^@angular\//],
      output: { chunkFileNames: 'shared/[name]-[hash].js' },
    },
  },
});
