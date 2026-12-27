// Adds the Stencil example pages (stencil/www) to the built gallery as dist/web-components/,
// so one deploy publishes both implementations. Run by `npm run build:pages`.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const from = fileURLToPath(new URL('../stencil/www', import.meta.url));
const to = fileURLToPath(new URL('../dist/web-components', import.meta.url));

if (!existsSync(`${from}/index.html`)) {
  console.error('stencil/www is missing. Build it first: npm --prefix stencil install && npm run build:stencil');
  process.exit(1);
}
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
console.log('Added the web component examples as dist/web-components/');
