// Packs dist/ into naira-price-converter-<version>.zip for the store upload.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(`${root}public/manifest.json`, 'utf8'));
const out = `${root}naira-price-converter-${version}.zip`;
execFileSync('zip', ['-r', '-X', '-q', out, '.'], { cwd: `${root}dist`, stdio: 'inherit' });
console.log(`Wrote ${out}`);
