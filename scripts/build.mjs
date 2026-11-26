// Bundles the three entry points with esbuild and copies static files to dist/.
// esbuild instead of Vite: an MV3 extension needs a classic (IIFE) content
// script, an ES-module service worker and a popup script — three tiny bundles
// with no dev server or HMR, which esbuild does in ~20 ms without plugins.
import { build, context } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = `${root}dist`;
const watch = process.argv.includes('--watch');

const common = {
  bundle: true,
  target: 'chrome111',
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  legalComments: 'none',
  logLevel: 'info',
  charset: 'utf8',
};

const builds = [
  { ...common, entryPoints: { content: `${root}src/content/index.ts` }, format: 'iife', outdir: dist },
  { ...common, entryPoints: { background: `${root}src/background/index.ts` }, format: 'esm', outdir: dist },
  { ...common, entryPoints: { popup: `${root}src/popup/popup.ts` }, format: 'iife', outdir: dist },
];

async function copyStatic() {
  await cp(`${root}public`, dist, { recursive: true });
  await cp(`${root}src/content/content.css`, `${dist}/content.css`);
  await cp(`${root}src/popup/popup.html`, `${dist}/popup.html`);
  await cp(`${root}src/popup/popup.css`, `${dist}/popup.css`);
}

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await copyStatic();

if (watch) {
  for (const options of builds) await (await context(options)).watch();
  console.log('Watching… (static files are copied once; re-run on HTML/CSS changes)');
} else {
  await Promise.all(builds.map((o) => build(o)));
  console.log('Built extension in dist/ — load it via chrome://extensions → Load unpacked');
}
