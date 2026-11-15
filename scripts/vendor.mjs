// Copies self-hosted font and icon files from node_modules into public/vendor.
// Run after `npm install`: node scripts/vendor.mjs
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';

const nm = new URL('../node_modules/', import.meta.url);
const out = new URL('../public/vendor/', import.meta.url);
await mkdir(new URL('geist/', out), { recursive: true });
await mkdir(new URL('phosphor/', out), { recursive: true });

const geist = new URL('geist/dist/fonts/', nm);
for (const [from, to] of [
  ['geist-sans/Geist-Variable.woff2', 'Geist-Variable.woff2'],
  ['geist-mono/GeistMono-Regular.woff2', 'GeistMono-Regular.woff2'],
  ['geist-mono/GeistMono-Medium.woff2', 'GeistMono-Medium.woff2'],
]) await copyFile(new URL(from, geist), new URL(`geist/${to}`, out));
await copyFile(new URL('geist/LICENSE.txt', nm), new URL('geist/LICENSE.txt', out));

const ph = new URL('@phosphor-icons/web/', nm);
await copyFile(new URL('src/regular/Phosphor.woff2', ph), new URL('phosphor/Phosphor.woff2', out));
await copyFile(new URL('LICENSE', ph), new URL('phosphor/LICENSE', out));
const css = await readFile(new URL('src/regular/style.css', ph), 'utf8');
// Keep only the woff2 source (every current browser reads it).
const slim = css.replace(/src:[\s\S]*?;/, 'src: url("./Phosphor.woff2") format("woff2");');
await writeFile(new URL('phosphor/style.css', out), slim);
console.log('vendor files copied');
